// STU-1: every student has a profile. Students with an account are keyed by
// user id; guest-checkout students by "email:<address>" (see server/lib/student-key.ts).
export function studentProfileHref(s: { userId?: string | null; email?: string | null }): string | null {
  if (s.userId) return `/admin/students/${encodeURIComponent(s.userId)}`;
  if (s.email) return `/admin/students/${encodeURIComponent(`email:${s.email.trim().toLowerCase()}`)}`;
  return null;
}
