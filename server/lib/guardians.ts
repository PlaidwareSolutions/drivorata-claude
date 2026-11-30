// MOD-2: parents and guardians as records of their own, linked to students.
//
// A guardian is found by the school and lower-cased email, like a student.
// Enrollments still carry the parent fields the buyer typed; each time an
// enrollment with a parent email is created or activated, its student is
// linked to that guardian.

import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../db";
import { guardians, studentGuardians, type Guardian } from "@shared/schema";
import { normalizeStudentEmail } from "./students";

type Executor = Pick<typeof db, "select" | "insert" | "update">;

export interface GuardianInput {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  userId?: string | null;
}

/** Find the school's guardian for this email, or create one. Null without an email. */
export async function ensureGuardian(tenantId: number, input: GuardianInput, exec: Executor = db): Promise<number | null> {
  const email = normalizeStudentEmail(input.email);
  if (!email) return null;
  const [existing] = await exec.select().from(guardians)
    .where(and(eq(guardians.tenantId, tenantId), eq(guardians.email, email)));
  if (existing) {
    const patch: Partial<typeof guardians.$inferInsert> = {};
    if (!existing.userId && input.userId) patch.userId = input.userId;
    if (!existing.phone && input.phone) patch.phone = input.phone;
    if (Object.keys(patch).length) await exec.update(guardians).set({ ...patch, updatedAt: new Date() }).where(eq(guardians.id, existing.id));
    return existing.id;
  }
  const [created] = await exec.insert(guardians).values({
    tenantId,
    userId: input.userId ?? null,
    name: (input.name ?? "").trim() || email,
    email,
    phone: input.phone ?? null,
  }).onConflictDoNothing({ target: [guardians.tenantId, guardians.email] }).returning({ id: guardians.id });
  if (created) return created.id;
  const [winner] = await exec.select({ id: guardians.id }).from(guardians)
    .where(and(eq(guardians.tenantId, tenantId), eq(guardians.email, email)));
  return winner.id;
}

export async function linkGuardian(studentId: number, guardianId: number, relationship = "parent", exec: Executor = db): Promise<void> {
  await exec.insert(studentGuardians).values({ studentId, guardianId, relationship })
    .onConflictDoNothing({ target: [studentGuardians.studentId, studentGuardians.guardianId] });
}

/** Link an enrollment's student to the parent the buyer typed, if any. */
export async function syncGuardianFromEnrollment(
  e: { tenantId: number; studentId: number | null; parentName?: string | null; parentEmail?: string | null; parentPhone?: string | null },
  opts: { userId?: string | null } = {},
  exec: Executor = db,
): Promise<number | null> {
  if (!e.studentId || !e.parentEmail) return null;
  const guardianId = await ensureGuardian(e.tenantId, { name: e.parentName, email: e.parentEmail, phone: e.parentPhone, userId: opts.userId }, exec);
  if (guardianId) await linkGuardian(e.studentId, guardianId, "parent", exec);
  return guardianId;
}

export async function guardiansForStudent(studentId: number): Promise<Array<Guardian & { relationship: string }>> {
  const rows = await db.select({ g: guardians, relationship: studentGuardians.relationship })
    .from(studentGuardians).innerJoin(guardians, eq(guardians.id, studentGuardians.guardianId))
    .where(eq(studentGuardians.studentId, studentId));
  return rows.map((r) => ({ ...r.g, relationship: r.relationship }));
}

/** Student ids a signed-in guardian looks after at this school. */
export async function studentIdsForGuardianUser(tenantId: number, userId: string): Promise<number[]> {
  const gs = await db.select({ id: guardians.id }).from(guardians)
    .where(and(eq(guardians.tenantId, tenantId), eq(guardians.userId, userId)));
  if (!gs.length) return [];
  const links = await db.select({ studentId: studentGuardians.studentId }).from(studentGuardians)
    .where(inArray(studentGuardians.guardianId, gs.map((g) => g.id)));
  return Array.from(new Set(links.map((l) => l.studentId)));
}

/** Link an account to a guardian that has none yet. */
export async function linkGuardianUser(guardianId: number, userId: string, exec: Executor = db): Promise<void> {
  await exec.update(guardians).set({ userId, updatedAt: new Date() })
    .where(and(eq(guardians.id, guardianId), isNull(guardians.userId)));
}
