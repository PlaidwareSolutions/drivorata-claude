// STU-1: every student has a profile, with or without a login.
//
// A student with an account is keyed by their user id. A guest-checkout
// student (enrollment.userId is null) is keyed by "email:<address>", so the
// office can open their profile before they ever sign up.

import type { Enrollment } from "@shared/schema";

const EMAIL_PREFIX = "email:";
// MOD-1: a student record, "student:<id>".
const STUDENT_PREFIX = "student:";

export function studentKeyOf(e: Pick<Enrollment, "userId" | "email">): string {
  return e.userId ? e.userId : `${EMAIL_PREFIX}${e.email.trim().toLowerCase()}`;
}

export interface ParsedStudentKey { userId: string | null; email: string | null; studentId?: number | null }

export function parseStudentKey(key: string): ParsedStudentKey {
  if (key.startsWith(EMAIL_PREFIX)) {
    const email = key.slice(EMAIL_PREFIX.length).trim().toLowerCase();
    return { userId: null, email: email || null };
  }
  if (key.startsWith(STUDENT_PREFIX)) {
    const id = Number(key.slice(STUDENT_PREFIX.length));
    return { userId: null, email: null, studentId: Number.isInteger(id) && id > 0 ? id : null };
  }
  return { userId: key, email: null };
}

export function studentRecordKey(studentId: number): string {
  return `${STUDENT_PREFIX}${studentId}`;
}

export interface StudentSearchResult {
  key: string;
  /** MOD-1: the student record, when the enrollment has one. */
  studentId: number | null;
  name: string;
  email: string;
  phone: string | null;
  parentName: string | null;
  hasAccount: boolean;
  locationIds: number[];
  enrollmentCount: number;
  latestStatus: string;
  latestEnrolledAt: string | null;
}

/** Group matching enrollments (newest first) into one row per student. */
export function groupStudents(rows: Enrollment[], limit: number): StudentSearchResult[] {
  // A guest enrollment whose email matches an account's enrollment belongs to
  // that account (the profile merges them the same way).
  const accountByEmail = new Map<string, string>();
  for (const e of rows) if (e.userId) accountByEmail.set(e.email.trim().toLowerCase(), e.userId);
  const byKey = new Map<string, StudentSearchResult>();
  for (const e of rows) {
    const key = e.userId ?? accountByEmail.get(e.email.trim().toLowerCase()) ?? studentKeyOf(e);
    const hit = byKey.get(key);
    if (hit) {
      hit.enrollmentCount++;
      if (e.locationId != null && !hit.locationIds.includes(e.locationId)) hit.locationIds.push(e.locationId);
      if (e.userId && !hit.hasAccount) hit.hasAccount = true;
      hit.phone ??= e.phone ?? null;
      hit.parentName ??= e.parentName ?? null;
      hit.studentId ??= e.studentId ?? null;
      continue;
    }
    if (byKey.size >= limit) continue;
    byKey.set(key, {
      key,
      studentId: e.studentId ?? null,
      name: `${e.firstName} ${e.lastName}`.trim(),
      email: e.email,
      phone: e.phone ?? null,
      parentName: e.parentName ?? null,
      hasAccount: !!e.userId || key === accountByEmail.get(e.email.trim().toLowerCase()),
      locationIds: e.locationId != null ? [e.locationId] : [],
      enrollmentCount: 1,
      latestStatus: e.status,
      latestEnrolledAt: e.createdAt ? new Date(e.createdAt).toISOString() : null,
    });
  }
  return Array.from(byKey.values());
}

/**
 * MOD-1: turn a "student:<id>" key into the account and email the older
 * lookups use; other keys pass through. Null when the student doesn't exist.
 */
export async function resolveStudentKey(
  key: ParsedStudentKey,
  getStudent: (id: number) => Promise<{ id: number; userId: string | null; email: string | null } | undefined>,
): Promise<ParsedStudentKey | null> {
  if (key.studentId === undefined) return key;
  if (key.studentId === null) return null;
  const s = await getStudent(key.studentId);
  if (!s) return null;
  return { userId: s.userId, email: s.email, studentId: s.id };
}
