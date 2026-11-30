// LOCK-1: a suspended school is locked out of Drivorata.
//
// When Platform > Tenants marks a school "suspended", its office, instructor
// app and storefront API stop working with a clear message. A practice
// school follows its real school: suspend the school and its practice copy
// is locked too. Platform staff (active platform_members) still get in, so
// they can look around and set the status back.
//
// Not locked on purpose: payment webhooks and provider return URLs, so a
// payment already in flight still completes (see complete-payment.ts), and
// the platform routes used to reactivate the school.

import type { NextFunction, Request, Response } from "express";
import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db";
import { platformMembers, tenantMembers, tenants } from "@shared/schema";

export const SCHOOL_SUSPENDED_CODE = "SCHOOL_SUSPENDED";

export const OFFICE_LOCK_MESSAGE =
  "This school's Drivorata account is suspended, so the office and instructor app are locked. Please contact Drivorata support to reactivate it.";

export const STOREFRONT_LOCK_MESSAGE =
  "This school isn't taking online enrollments right now. Please contact the school directly.";

type StatusRow = { subscriptionStatus: string | null } | null | undefined;

/** True when a school (or, for a practice school, its real school) is suspended. */
export function isSchoolLocked(own: StatusRow, parent?: StatusRow): boolean {
  return own?.subscriptionStatus === "suspended" || parent?.subscriptionStatus === "suspended";
}

const parentTenants = alias(tenants, "lock_parent_tenant");

/** Lock state for one school, following a practice school to its real school. */
export async function getSchoolLock(tenantId: number): Promise<{ exists: boolean; locked: boolean }> {
  if (!Number.isInteger(tenantId) || tenantId <= 0) return { exists: false, locked: false };
  const [row] = await db
    .select({ own: tenants.subscriptionStatus, parent: parentTenants.subscriptionStatus })
    .from(tenants)
    .leftJoin(parentTenants, eq(parentTenants.id, tenants.practiceOfTenantId))
    .where(eq(tenants.id, tenantId));
  if (!row) return { exists: false, locked: false };
  return { exists: true, locked: isSchoolLocked({ subscriptionStatus: row.own }, { subscriptionStatus: row.parent }) };
}

/** Lock state for many schools at once (school lists). */
export async function getSchoolLocks(tenantIds: number[]): Promise<Map<number, boolean>> {
  const out = new Map<number, boolean>();
  const ids = Array.from(new Set(tenantIds.filter((id) => Number.isInteger(id) && id > 0)));
  for (const id of ids) out.set(id, (await getSchoolLock(id)).locked);
  return out;
}

/**
 * Platform staff may still open a locked school: an active platform member,
 * or someone holding the school's own platform_admin membership.
 */
export async function canBypassSchoolLock(userId: string | undefined, tenantId: number): Promise<boolean> {
  if (!userId) return false;
  const [pm] = await db
    .select({ id: platformMembers.id })
    .from(platformMembers)
    .where(and(eq(platformMembers.userId, userId), eq(platformMembers.active, true)));
  if (pm) return true;
  const [tm] = await db
    .select({ id: tenantMembers.id })
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId), eq(tenantMembers.role, "platform_admin")));
  return !!tm;
}

export function sendOfficeLocked(res: Response) {
  return res.status(403).json({ code: SCHOOL_SUSPENDED_CODE, message: OFFICE_LOCK_MESSAGE });
}

export function sendStorefrontLocked(res: Response) {
  return res.status(403).json({ code: SCHOOL_SUSPENDED_CODE, message: STOREFRONT_LOCK_MESSAGE });
}

/**
 * Mounted on /api/tenants/:tenantId. Blocks every school route for a locked
 * school except a plain GET of the school record itself, which the office
 * needs to draw the "suspended" screen.
 */
export async function schoolLockGuard(req: Request, res: Response, next: NextFunction) {
  try {
    const tenantId = Number(req.params.tenantId);
    if (!Number.isInteger(tenantId) || tenantId <= 0) return next();
    if (req.method === "GET" && (req.path === "/" || req.path === "")) return next();
    const lock = await getSchoolLock(tenantId);
    if (!lock.locked) return next();
    if (await canBypassSchoolLock((req as any).user?.claims?.sub, tenantId)) return next();
    return sendOfficeLocked(res);
  } catch (err) {
    next(err);
  }
}

/** Mounted on /api/public/tenant/:slug. */
export async function publicSchoolLockGuard(req: Request, res: Response, next: NextFunction) {
  try {
    const slug = String(req.params.slug || "");
    if (!slug) return next();
    const [t] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug));
    if (!t) return next();
    if ((await getSchoolLock(t.id)).locked) return sendStorefrontLocked(res);
    next();
  } catch (err) {
    next(err);
  }
}
