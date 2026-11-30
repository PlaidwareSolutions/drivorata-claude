// PERMIT-1: families send a photo of the learner permit and its issue date
// from the storefront account. It waits as PENDING until the office looks at
// the photo; only confirming it sets permitIssuedAt, which starts the holding
// period for road test eligibility. Photos are kept under a private bucket
// prefix and served only to signed-in office staff.

import type { Response } from "express";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import { permitSubmissions, type Enrollment, type PermitSubmission } from "@shared/schema";
import { objectStorage } from "./object-storage/service";
import { isObjectStorageConfigured } from "./object-storage/client";
import { toYmd } from "./lib/road-test";
import { syncJourneySoon } from "./lib/journey";

export const MAX_PERMIT_BYTES = 6 * 1024 * 1024;
const PER_DAY_LIMIT = 10;

export class PermitError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

/** Where photos go. Tests swap this for an in-memory store. */
export const permitFiles = {
  configured: () => isObjectStorageConfigured(),
  put: (body: Buffer, contentType: string) => objectStorage.putPrivate("permits", body, contentType),
  stream: (key: string, res: Response) => objectStorage.streamPrivate(key, res),
};

/** The image type from the file's first bytes, or null. The declared type is not trusted. */
export function sniffImage(b: Buffer): "image/jpeg" | "image/png" | "image/webp" | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 12 && b.subarray(0, 4).toString("ascii") === "RIFF" && b.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

/** A YYYY-MM-DD issue date that isn't in the future, else a PermitError. */
export function parseIssueDate(raw: unknown, today = new Date().toISOString().slice(0, 10)): string {
  const ymd = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? toYmd(raw) : null;
  if (!ymd) throw new PermitError(400, "Enter the issue date printed on the permit.", "INVALID_DATE");
  if (ymd > today) throw new PermitError(400, "The issue date can't be in the future.", "INVALID_DATE");
  if (ymd < "2000-01-01") throw new PermitError(400, "Check the issue date.", "INVALID_DATE");
  return ymd;
}

/**
 * Save the permit issue date for the student these enrollments belong to: on
 * their student membership when they have an account, else on the enrollments.
 */
export async function savePermitIssuedAt(tenantId: number, rows: Enrollment[], permitIssuedAt: string | null, accountUserId?: string | null): Promise<"membership" | "enrollments"> {
  const userId = accountUserId ?? rows.find((e) => e.userId)?.userId ?? null;
  const member = userId ? (await storage.getTenantMemberRoles(tenantId, userId)).find((m) => m.role === "student") : undefined;
  if (member) {
    await storage.updateTenantMember(member.id, tenantId, { permitIssuedAt } as any);
  } else {
    for (const e of rows) await storage.updateEnrollment(e.id, tenantId, { permitIssuedAt } as any);
  }
  for (const e of rows) syncJourneySoon(tenantId, e.id);
  return member ? "membership" : "enrollments";
}

/** Every enrollment of the student this enrollment belongs to. */
async function studentRows(tenantId: number, e: Enrollment): Promise<Enrollment[]> {
  const rows = await storage.getStudentEnrollments(tenantId, { userId: e.userId ?? null, email: e.email ?? null, studentId: e.studentId ?? null });
  return rows.some((r) => r.id === e.id) ? rows : [e, ...rows];
}

export async function submitPermit(tenantId: number, sentByEmail: string, enrollment: Enrollment, issuedAtRaw: unknown, body: Buffer): Promise<PermitSubmission> {
  const issuedAt = parseIssueDate(issuedAtRaw);
  if (!body?.length) throw new PermitError(400, "Add a photo of the permit.", "PHOTO_REQUIRED");
  if (body.length > MAX_PERMIT_BYTES) throw new PermitError(413, "The photo is too large. Try a smaller one.", "PHOTO_TOO_LARGE");
  const contentType = sniffImage(body);
  if (!contentType) throw new PermitError(415, "Send the photo as a JPEG, PNG or WebP image.", "PHOTO_TYPE");
  if (!permitFiles.configured()) throw new PermitError(503, "Photo uploads aren't available right now. Bring your permit to the office.", "UPLOADS_NOT_CONFIGURED");

  const since = new Date(Date.now() - 24 * 3600 * 1000);
  const recent = await db.select({ id: permitSubmissions.id }).from(permitSubmissions)
    .where(and(eq(permitSubmissions.tenantId, tenantId), eq(permitSubmissions.enrollmentId, enrollment.id), gte(permitSubmissions.createdAt, since)));
  if (recent.length >= PER_DAY_LIMIT) throw new PermitError(429, "Too many photos today. Try again tomorrow.", "RATE_LIMITED");

  const fileKey = await permitFiles.put(body, contentType);
  // A new photo replaces any still waiting for this student.
  const ids = (await studentRows(tenantId, enrollment)).map((e) => e.id);
  await db.update(permitSubmissions).set({ status: "REPLACED" })
    .where(and(eq(permitSubmissions.tenantId, tenantId), inArray(permitSubmissions.enrollmentId, ids), eq(permitSubmissions.status, "PENDING")));
  const [row] = await db.insert(permitSubmissions).values({
    tenantId, enrollmentId: enrollment.id, sentByEmail: sentByEmail.trim().toLowerCase(), issuedAt, fileKey, contentType, status: "PENDING",
  }).returning();
  syncJourneySoon(tenantId, enrollment.id);
  return row;
}

/** The newest submission per enrollment (REPLACED ones skipped). */
export async function latestPermitSubmissions(tenantId: number, enrollmentIds: number[]): Promise<Map<number, PermitSubmission>> {
  const out = new Map<number, PermitSubmission>();
  if (!enrollmentIds.length) return out;
  const rows = await db.select().from(permitSubmissions)
    .where(and(eq(permitSubmissions.tenantId, tenantId), inArray(permitSubmissions.enrollmentId, enrollmentIds)))
    .orderBy(desc(permitSubmissions.createdAt), desc(permitSubmissions.id));
  for (const r of rows) if (r.status !== "REPLACED" && !out.has(r.enrollmentId)) out.set(r.enrollmentId, r);
  return out;
}

/** The newest across a student's enrollments. */
export async function latestForStudent(tenantId: number, enrollmentIds: number[]): Promise<PermitSubmission | null> {
  const all = Array.from((await latestPermitSubmissions(tenantId, enrollmentIds)).values());
  all.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt) || b.id - a.id);
  return all[0] ?? null;
}

/** What a family sees about their latest permit photo. */
export const publicPermit = (s: PermitSubmission | null | undefined) => s ? {
  status: s.status as "PENDING" | "CONFIRMED" | "REJECTED",
  issuedAt: s.issuedAt,
  sentAt: new Date(s.createdAt).toISOString(),
  note: s.status === "REJECTED" ? s.reviewNote ?? null : null,
} : null;

/** What the office sees. */
export const officePermit = (s: PermitSubmission) => ({
  id: s.id, enrollmentId: s.enrollmentId, sentByEmail: s.sentByEmail, issuedAt: s.issuedAt, status: s.status,
  reviewNote: s.reviewNote, reviewedAt: s.reviewedAt, createdAt: s.createdAt,
});

export async function reviewPermit(
  tenantId: number, id: number, actorUserId: string,
  input: { decision: "confirm" | "reject"; issuedAt?: unknown; note?: unknown },
): Promise<PermitSubmission> {
  const [row] = await db.select().from(permitSubmissions).where(and(eq(permitSubmissions.tenantId, tenantId), eq(permitSubmissions.id, id)));
  if (!row) throw new PermitError(404, "Not found");
  if (row.status !== "PENDING") throw new PermitError(409, "This photo was already checked.", "ALREADY_REVIEWED");
  const enrollment = await storage.getEnrollmentById(row.enrollmentId, tenantId);
  if (!enrollment || enrollment.tenantId !== tenantId) throw new PermitError(404, "Not found");
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 300) || null : null;
  let issuedAt = row.issuedAt;
  if (input.decision === "confirm") {
    // The office may correct the date if the family typed it wrong.
    if (input.issuedAt !== undefined && input.issuedAt !== null && input.issuedAt !== "") issuedAt = parseIssueDate(input.issuedAt);
    await savePermitIssuedAt(tenantId, await studentRows(tenantId, enrollment), issuedAt);
  } else if (input.decision !== "reject") {
    throw new PermitError(400, "Choose confirm or reject");
  }
  const [updated] = await db.update(permitSubmissions).set({
    status: input.decision === "confirm" ? "CONFIRMED" : "REJECTED",
    issuedAt, reviewNote: note, reviewedBy: actorUserId, reviewedAt: new Date(),
  }).where(eq(permitSubmissions.id, id)).returning();
  await storage.createAuditEvent({
    tenantId, actorUserId, action: input.decision === "confirm" ? "permit_confirmed" : "permit_rejected",
    targetType: "enrollment", targetId: enrollment.id, details: { submissionId: id, issuedAt, note },
  } as any);
  syncJourneySoon(tenantId, enrollment.id);
  return updated;
}
