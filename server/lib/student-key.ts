// STU-1: every student has a profile, with or without a login.
//
// A student with an account is keyed by their user id. A guest-checkout
// student (enrollment.userId is null) is keyed by "email:<address>", so the
// office can open their profile before they ever sign up.

import type { Enrollment } from "@shared/schema";

const EMAIL_PREFIX = "email:";

export function studentKeyOf(e: Pick<Enrollment, "userId" | "email">): string {
  return e.userId ? e.userId : `${EMAIL_PREFIX}${e.email.trim().toLowerCase()}`;
}

export function parseStudentKey(key: string): { userId: string | null; email: string | null } {
  if (key.startsWith(EMAIL_PREFIX)) {
    const email = key.slice(EMAIL_PREFIX.length).trim().toLowerCase();
    return { userId: null, email: email || null };
  }
  return { userId: key, email: null };
}

export interface StudentSearchResult {
  key: string;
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
      continue;
    }
    if (byKey.size >= limit) continue;
    byKey.set(key, {
      key,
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
