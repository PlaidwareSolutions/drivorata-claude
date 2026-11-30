// FAM-3 (Nawaz, 2026-11-30: notify only). A student books, moves or cancels a
// lesson without a parent's OK; each parent we know of (guardians linked to
// the student since MOD-2, plus the enrollment's parent email) gets an email.
// The person who made the change is not emailed about their own change.

import { storage } from "../storage";
import { sendEmail } from "../email-service";
import { formatSessionTime } from "./availability";
import { guardiansForStudent } from "./guardians";
import type { Enrollment } from "@shared/schema";

export type ParentNotice = "booked" | "moved" | "cancelled";

/** Parent emails for this enrollment, lowercased, without the student's own. */
export async function parentEmailsFor(e: Pick<Enrollment, "studentId" | "email" | "parentEmail">): Promise<string[]> {
  const out = new Set<string>();
  if (e.parentEmail?.trim()) out.add(e.parentEmail.trim().toLowerCase());
  if (e.studentId) for (const g of await guardiansForStudent(e.studentId)) if (g.email) out.add(g.email.trim().toLowerCase());
  out.delete((e.email ?? "").trim().toLowerCase());
  return Array.from(out);
}

export async function notifyParents(o: {
  tenantId: number;
  enrollment: Enrollment;
  kind: ParentNotice;
  startAt: Date | string;
  locationId: number | null;
  /** Email of whoever made the change, so they aren't told about it. */
  actorEmail?: string | null;
  sessionId?: number | null;
  bookingId?: number | null;
}): Promise<string[]> {
  const to = (await parentEmailsFor(o.enrollment)).filter((x) => x !== (o.actorEmail ?? "").trim().toLowerCase());
  if (!to.length) return [];
  const tenant = await storage.getTenant(o.tenantId);
  if (!tenant) return [];
  const when = formatSessionTime(new Date(o.startAt), (await storage.getTimeZoneResolver(o.tenantId))(o.locationId));
  const name = o.enrollment.firstName;
  const verb = o.kind === "booked" ? "booked a driving lesson" : o.kind === "moved" ? "moved a driving lesson" : "cancelled a driving lesson";
  const subject = `${tenant.name}: ${name} ${verb}`;
  const line = o.kind === "cancelled" ? `${name} cancelled the driving lesson on ${when}.` : `${name}'s driving lesson is now on ${when}.`;
  const body = `${line}\n\nYou're getting this because you're listed as ${name}'s parent or guardian at ${tenant.name}. Nothing for you to do. If something looks wrong, reply to this email to reach the school.`;
  for (const email of to) {
    await sendEmail({ tenantId: o.tenantId, to: email, subject, body, sessionId: o.sessionId ?? undefined, bookingId: o.bookingId ?? undefined, replyTo: tenant.email || null });
  }
  return to;
}
