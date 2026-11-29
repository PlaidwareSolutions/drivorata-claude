// Role-based access for /api/tenants/:tenantId/* routes (SEC-1).
//
// One place decides who may call a tenant route. A user can hold several
// roles in one school (e.g. instructor + tenant_admin); access is granted if
// ANY active role is in the allowed group, so row order never matters.
// DISABLED memberships grant nothing.

import type { Response } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { tenantMembers, users, type Enrollment, type TenantMember } from "@shared/schema";

export type TenantRole =
  | "platform_admin"
  | "tenant_admin"
  | "office_manager"
  | "instructor"
  | "student"
  | "parent";

const ADMIN = ["platform_admin", "tenant_admin", "office_manager"] as const;
const STAFF = [...ADMIN, "instructor"] as const;
const SELF = ["student", "parent"] as const;
const ANY = [...STAFF, ...SELF] as const;

export const ROLE_GROUPS = { ADMIN, STAFF, SELF, ANY } as const;

export interface TenantAccess {
  tenantId: number;
  userId: string;
  /** The caller's lower-cased account email, if known (used for parent links). */
  email: string | null;
  roles: TenantRole[];
  memberships: TenantMember[];
  isAdmin: boolean;
  /** Instructor without any admin role: restricted to their own sessions, no money fields. */
  isInstructorOnly: boolean;
  isStaff: boolean;
  isParent: boolean;
}

export async function getTenantAccess(tenantId: number, userId: string): Promise<TenantAccess | null> {
  if (!Number.isFinite(tenantId) || !userId) return null;
  const rows = await db
    .select()
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)));
  const active = rows.filter((m) => m.status !== "DISABLED");
  if (active.length === 0) return null;

  const roles = Array.from(new Set(active.map((m) => m.role as TenantRole)));
  const has = (group: readonly string[]) => roles.some((r) => group.includes(r));
  const isAdmin = has(ADMIN);
  const isStaff = has(STAFF);

  const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  return {
    tenantId,
    userId,
    email: user?.email ? user.email.toLowerCase() : null,
    roles,
    memberships: active,
    isAdmin,
    isInstructorOnly: !isAdmin && roles.includes("instructor"),
    isStaff,
    isParent: roles.includes("parent"),
  };
}

/**
 * Resolve the caller's access to `tenantId` and require at least one role in
 * `allowed`. On failure sends 403 and returns null; callers `return` on null.
 */
export async function requireTenantRole(
  req: any,
  res: Response,
  tenantId: number,
  allowed: readonly string[],
): Promise<TenantAccess | null> {
  const userId: string | undefined = req.user?.claims?.sub;
  const access = userId ? await getTenantAccess(tenantId, userId) : null;
  if (!access || !access.roles.some((r) => allowed.includes(r))) {
    res.status(403).json({ message: "Forbidden" });
    return null;
  }
  return access;
}

/**
 * True when the caller owns this enrollment: they are its student, or they
 * hold the parent role and their account email is the enrollment's parent
 * email. Admins are not "owners"; check `isAdmin` separately.
 */
export function ownsEnrollment(access: TenantAccess, enrollment: Pick<Enrollment, "userId" | "parentEmail" | "tenantId">): boolean {
  if (enrollment.tenantId !== access.tenantId) return false;
  if (enrollment.userId && enrollment.userId === access.userId) return true;
  if (access.isParent && access.email && enrollment.parentEmail) {
    return enrollment.parentEmail.trim().toLowerCase() === access.email;
  }
  return false;
}

/** Admin, or a student/parent who owns the enrollment. */
export function canActOnEnrollment(access: TenantAccess, enrollment: Pick<Enrollment, "userId" | "parentEmail" | "tenantId">): boolean {
  return access.isAdmin || ownsEnrollment(access, enrollment);
}

// Fields instructors must never see (SEC-1 rule 4).
const ENROLLMENT_MONEY_FIELDS = ["amountPaid", "priceSnapshotCents", "amountPaidCents", "balanceDueCents", "totalCents"] as const;
const PACKAGE_MONEY_FIELDS = ["price", "priceCents", "depositCents", "compareAtPriceCents", "salePriceCents"] as const;

function omit<T extends Record<string, any>>(obj: T, keys: readonly string[]): T {
  if (!obj || typeof obj !== "object") return obj;
  const copy: Record<string, any> = { ...obj };
  for (const k of keys) delete copy[k];
  return copy as T;
}

export function stripEnrollmentMoney<T extends Record<string, any>>(enrollment: T): T {
  const e = omit(enrollment, ENROLLMENT_MONEY_FIELDS);
  if (e && (e as any).package) (e as any).package = stripPackageMoney((e as any).package);
  return e;
}

export function stripPackageMoney<T extends Record<string, any>>(pkg: T): T {
  return omit(pkg, PACKAGE_MONEY_FIELDS);
}
