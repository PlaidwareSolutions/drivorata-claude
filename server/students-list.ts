// STU-4: the Students list. One row per student record (MOD-1), with what the
// office filters on: location, program, journey step, balance owed, road test
// ready, next lesson, and whether the student has an account.

import { and, eq, gte, inArray, ne } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import { journeyFor } from "./lib/journey";
import { bookings, payments, scheduleSessions, studentCharges, students, type Enrollment } from "@shared/schema";

/** Journeys are computed for at most this many in-progress students per request. */
const JOURNEY_LIMIT = 400;

export interface StudentListRow {
  key: string;
  studentId: number | null;
  name: string;
  email: string | null;
  phone: string | null;
  hasAccount: boolean;
  locationIds: number[];
  programs: Array<{ id: number; name: string }>;
  /** Stage of the newest enrollment that isn't cancelled (or the newest). */
  stage: string;
  step: { key: string; label: string; current: number; total: number; complete: boolean } | null;
  balanceCents: number;
  roadTestReady: boolean;
  nextLessonAt: string | null;
  lastEnrolledAt: string | null;
}

export async function listStudents(tenantId: number, allowed: Set<number> | null, now = new Date()): Promise<{ students: StudentListRow[]; journeysChecked: number }> {
  const inLoc = (id: number | null | undefined) => allowed === null || id == null || allowed.has(id);
  const all = (await storage.getEnrollments(tenantId)).filter((e) => inLoc(e.locationId));
  const pkgs = new Map((await storage.getPackages(tenantId)).map((p) => [p.id, p]));

  // Group by student record; rows from before MOD-1 fall back to account or email.
  const groups = new Map<string, Enrollment[]>();
  for (const e of all) {
    const key = e.studentId ? `student:${e.studentId}` : e.userId ?? `email:${e.email.trim().toLowerCase()}`;
    const g = groups.get(key);
    if (g) g.push(e); else groups.set(key, [e]);
  }
  const studentIds = Array.from(new Set(all.map((e) => e.studentId).filter((x): x is number => !!x)));
  const records = studentIds.length
    ? new Map((await db.select().from(students).where(and(eq(students.tenantId, tenantId), inArray(students.id, studentIds)))).map((s) => [s.id, s]))
    : new Map();

  // Money: what live enrollments cost, less completed payments (by enrollment or cart), plus fees owed.
  const enrollmentIds = all.map((e) => e.id);
  const cartIds = Array.from(new Set(all.map((e) => e.cartId).filter((x): x is string => !!x)));
  const paid = await db.select({ id: payments.id, enrollmentId: payments.enrollmentId, cartId: payments.cartId, amountCents: payments.amountCents })
    .from(payments).where(and(eq(payments.tenantId, tenantId), eq(payments.status, "COMPLETED")));
  const fees = enrollmentIds.length
    ? await db.select({ enrollmentId: studentCharges.enrollmentId, amountCents: studentCharges.amountCents }).from(studentCharges)
      .where(and(eq(studentCharges.tenantId, tenantId), eq(studentCharges.status, "OWED"), inArray(studentCharges.enrollmentId, enrollmentIds)))
    : [];
  const cartSet = new Set(cartIds);

  // Next booked lesson or class per enrollment.
  const upcoming = enrollmentIds.length
    ? await db.select({ enrollmentId: bookings.enrollmentId, startAt: scheduleSessions.startAt })
      .from(bookings).innerJoin(scheduleSessions, eq(scheduleSessions.id, bookings.sessionId))
      .where(and(eq(bookings.tenantId, tenantId), inArray(bookings.enrollmentId, enrollmentIds), eq(bookings.status, "BOOKED"),
        gte(scheduleSessions.startAt, now), ne(scheduleSessions.status, "CANCELLED")))
    : [];
  const nextByEnrollment = new Map<number, Date>();
  for (const u of upcoming) {
    const cur = nextByEnrollment.get(u.enrollmentId);
    if (!cur || u.startAt < cur) nextByEnrollment.set(u.enrollmentId, u.startAt);
  }

  const rows: StudentListRow[] = [];
  const journeyWork: Array<{ row: StudentListRow; enrollmentId: number }> = [];
  for (const [key, list] of Array.from(groups.entries())) {
    list.sort((a, b) => +new Date(b.createdAt ?? 0) - +new Date(a.createdAt ?? 0));
    const main = list.find((e) => e.stage !== "cancelled") ?? list[0];
    const rec = main.studentId ? records.get(main.studentId) : undefined;
    const ids = new Set(list.map((e) => e.id));
    const carts = new Set(list.map((e) => e.cartId).filter(Boolean));
    const charged = list.filter((e) => e.stage !== "cancelled").reduce((n, e) => n + (e.priceSnapshotCents ?? 0), 0);
    const paidCents = paid
      .filter((p) => (p.enrollmentId != null && ids.has(p.enrollmentId)) || (p.cartId != null && cartSet.has(p.cartId) && carts.has(p.cartId)))
      .reduce((n, p) => n + (p.amountCents ?? 0), 0);
    const feeCents = fees.filter((f) => ids.has(f.enrollmentId)).reduce((n, f) => n + f.amountCents, 0);
    const next = list.map((e) => nextByEnrollment.get(e.id)).filter((d): d is Date => !!d).sort((a, b) => +a - +b)[0];
    const programs = Array.from(new Map(list.filter((e) => e.packageId && pkgs.has(e.packageId))
      .map((e) => [e.packageId!, { id: e.packageId!, name: pkgs.get(e.packageId!)!.name }])).values());
    const row: StudentListRow = {
      key,
      studentId: main.studentId ?? null,
      name: rec ? `${rec.firstName} ${rec.lastName}`.trim() : `${main.firstName} ${main.lastName}`.trim(),
      email: rec?.email ?? main.email ?? null,
      phone: rec?.phone ?? main.phone ?? null,
      hasAccount: !!(rec?.userId ?? list.find((e) => e.userId)?.userId),
      locationIds: Array.from(new Set(list.map((e) => e.locationId).filter((x): x is number => x != null))),
      programs,
      stage: main.stage,
      step: null,
      balanceCents: Math.max(0, charged - paidCents) + feeCents,
      roadTestReady: false,
      nextLessonAt: next ? next.toISOString() : null,
      lastEnrolledAt: main.createdAt ? new Date(main.createdAt).toISOString() : null,
    };
    rows.push(row);
    if (main.stage !== "cancelled" && main.stage !== "completed") journeyWork.push({ row, enrollmentId: main.id });
  }

  // Journey step (and road test readiness) for students still in progress, newest first.
  journeyWork.sort((a, b) => (b.row.lastEnrolledAt ?? "").localeCompare(a.row.lastEnrolledAt ?? ""));
  const work = journeyWork.slice(0, JOURNEY_LIMIT);
  for (let i = 0; i < work.length; i += 10) {
    await Promise.all(work.slice(i, i + 10).map(async ({ row, enrollmentId }) => {
      const j = await journeyFor(tenantId, enrollmentId);
      if (!j) return;
      const now = j.steps.find((s) => s.status === "now");
      row.step = { key: now?.key ?? "DONE", label: now?.label ?? "Done", current: j.current, total: j.total, complete: j.complete };
      row.roadTestReady = now?.key === "ROAD_TEST";
    }));
  }
  for (const r of rows) {
    if (!r.step && r.stage === "completed") r.step = { key: "DONE", label: "Done", current: 1, total: 1, complete: true };
  }

  rows.sort((a, b) => a.name.localeCompare(b.name));
  return { students: rows, journeysChecked: work.length };
}
