// MOD-1: one student record per person per school.
//
// Every enrollment points to a student. A student is found by the school and
// lower-cased email; an enrollment without an email gets a student of its own.
// The first account that shows up for a student is linked to it.

import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { students, type Student } from "@shared/schema";

type Executor = Pick<typeof db, "select" | "insert" | "update">;

export interface StudentInput {
  firstName: string;
  lastName: string;
  email?: string | null;
  phone?: string | null;
  dateOfBirth?: string | null;
  permitIssuedAt?: string | null;
  userId?: string | null;
}

export function normalizeStudentEmail(email: string | null | undefined): string | null {
  const e = (email ?? "").trim().toLowerCase();
  return e || null;
}

/** Find the school's student for this email, or create one. Returns its id. */
export async function ensureStudent(tenantId: number, input: StudentInput, exec: Executor = db): Promise<number> {
  const email = normalizeStudentEmail(input.email);
  if (email) {
    const [existing] = await exec.select().from(students)
      .where(and(eq(students.tenantId, tenantId), eq(students.email, email)));
    if (existing) {
      await fillGaps(existing, input, exec);
      return existing.id;
    }
  }
  const values = {
    tenantId,
    userId: input.userId ?? null,
    firstName: input.firstName.trim() || "Student",
    lastName: input.lastName.trim(),
    email,
    phone: input.phone ?? null,
    dateOfBirth: input.dateOfBirth ?? null,
    permitIssuedAt: input.permitIssuedAt ?? null,
  };
  if (!email) {
    const [created] = await exec.insert(students).values(values).returning({ id: students.id });
    return created.id;
  }
  // Two checkouts with the same email can race: the unique index decides.
  const [created] = await exec.insert(students).values(values)
    .onConflictDoNothing({ target: [students.tenantId, students.email] })
    .returning({ id: students.id });
  if (created) return created.id;
  const [winner] = await exec.select({ id: students.id }).from(students)
    .where(and(eq(students.tenantId, tenantId), eq(students.email, email)));
  return winner.id;
}

/** Link an account to a student that has none yet. */
export async function linkStudentUser(studentId: number, userId: string, exec: Executor = db): Promise<void> {
  await exec.update(students)
    .set({ userId, updatedAt: new Date() })
    .where(and(eq(students.id, studentId), isNull(students.userId)));
}

async function fillGaps(s: Student, input: StudentInput, exec: Executor): Promise<void> {
  const patch: Partial<typeof students.$inferInsert> = {};
  if (!s.userId && input.userId) patch.userId = input.userId;
  if (!s.phone && input.phone) patch.phone = input.phone;
  if (!s.dateOfBirth && input.dateOfBirth) patch.dateOfBirth = input.dateOfBirth;
  if (!s.permitIssuedAt && input.permitIssuedAt) patch.permitIssuedAt = input.permitIssuedAt;
  if (Object.keys(patch).length === 0) return;
  await exec.update(students).set({ ...patch, updatedAt: new Date() }).where(eq(students.id, s.id));
}
