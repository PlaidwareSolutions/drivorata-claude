// FAM-1 / FAM-2: what a signed-in storefront family sees. One email may be a
// student's own or a parent's (the enrollment parent email, or a guardian
// linked to the student since MOD-2). Each child shows the journey step, the
// next lesson, the instructor's last note and hours left; the family shows
// one balance and a short "needs you" list. Families use the school's
// storefront only (FAM-1); this feeds GET /api/public/tenant/:slug/student/family.

import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import { journeyFor } from "./lib/journey";
import { eligibilityFor, type Eligibility } from "./lib/road-test";
import { normalizeStudentEmail } from "./lib/students";
import { latestPermitSubmissions, publicPermit } from "./permits";
import { bookings, guardians, payments, scheduleSessions, studentCharges, studentGuardians, type Enrollment } from "@shared/schema";

const CLOSED = new Set(["cancelled", "refunded"]);

/** Enrollments this email may see: the student's own, as typed parent, or as a linked guardian. */
export async function familyEnrollments(tenantId: number, email: string): Promise<Enrollment[]> {
  const e = normalizeStudentEmail(email);
  if (!e) return [];
  const all = await storage.getEnrollments(tenantId, {});
  const guardianOf = new Set(
    (await db.select({ studentId: studentGuardians.studentId }).from(studentGuardians)
      .innerJoin(guardians, eq(guardians.id, studentGuardians.guardianId))
      .where(and(eq(guardians.tenantId, tenantId), eq(guardians.email, e))))
      .map((r) => r.studentId),
  );
  return all.filter((x) =>
    (x.email ?? "").trim().toLowerCase() === e
    || (x.parentEmail ?? "").trim().toLowerCase() === e
    || (x.studentId != null && guardianOf.has(x.studentId)));
}

export interface FamilyChild {
  key: string;
  firstName: string;
  lastName: string;
  isYou: boolean;
  enrollments: Array<{
    id: number;
    packageName: string | null;
    step: { label: string; current: number; total: number; complete: boolean; action: string | null } | null;
    hoursLeft: { classroom: number; drive: number };
    nextLesson: { startAt: string; type: string; instructorName: string | null } | null;
    lastNote: { text: string; at: string } | null;
    /** DFW-5: every step of the journey, in order. */
    steps: Array<{ key: string; label: string; status: "done" | "now" | "next"; detail: string | null; action: string | null }>;
    /** DFW-6: road test eligibility, for programs that include a road test. */
    roadTest: Eligibility | null;
    /** PERMIT-1: the newest permit photo sent for this child, if any. */
    permit: ReturnType<typeof publicPermit>;
  }>;
  owedCents: number;
  /** Program prices not yet paid (owedCents less fees). */
  tuitionCents: number;
}

export interface Family {
  email: string;
  isGuardian: boolean;
  children: FamilyChild[];
  balanceCents: number;
  needsYou: Array<{ childKey: string; enrollmentId: number | null; text: string; kind: "pay" | "step" }>;
}

export async function familyFor(tenantId: number, email: string, now = new Date()): Promise<Family> {
  const me = normalizeStudentEmail(email)!;
  const list = (await familyEnrollments(tenantId, me)).filter((e) => !CLOSED.has(e.status ?? ""));
  const ids = list.map((e) => e.id);
  const pkgs = new Map((await storage.getPackages(tenantId)).map((p) => [p.id, p.name]));
  const balances = await storage.getCreditBalances(ids);

  const seats = ids.length
    ? await db.select({ b: bookings, s: scheduleSessions }).from(bookings)
      .innerJoin(scheduleSessions, eq(scheduleSessions.id, bookings.sessionId))
      .where(and(eq(bookings.tenantId, tenantId), inArray(bookings.enrollmentId, ids), ne(bookings.status, "CANCELLED"), ne(scheduleSessions.status, "CANCELLED")))
      .orderBy(desc(scheduleSessions.startAt))
    : [];
  const instructorIds = Array.from(new Set(seats.map((r) => r.s.instructorId).filter((x): x is string => !!x)));
  const names = new Map<string, string>();
  for (const id of instructorIds) {
    const u = await storage.getUser(id);
    if (u) names.set(id, (u.firstName ?? "").trim() || "Your instructor");
  }

  const cartIds = Array.from(new Set(list.map((e) => e.cartId).filter((x): x is string => !!x)));
  const paid = ids.length
    ? await db.select({ enrollmentId: payments.enrollmentId, cartId: payments.cartId, amountCents: payments.amountCents }).from(payments)
      .where(and(eq(payments.tenantId, tenantId), eq(payments.status, "COMPLETED")))
    : [];
  const fees = ids.length
    ? await db.select({ enrollmentId: studentCharges.enrollmentId, amountCents: studentCharges.amountCents }).from(studentCharges)
      .where(and(eq(studentCharges.tenantId, tenantId), eq(studentCharges.status, "OWED"), inArray(studentCharges.enrollmentId, ids)))
    : [];

  // One child per student record (or per student email for rows from before MOD-1).
  // Rows without a student record join the record that has their email.
  const recordByEmail = new Map<string, number>();
  for (const e of list) if (e.studentId) recordByEmail.set((e.email ?? "").trim().toLowerCase(), e.studentId);
  const groups = new Map<string, Enrollment[]>();
  for (const e of list) {
    const em = (e.email ?? "").trim().toLowerCase();
    const sid = e.studentId ?? recordByEmail.get(em);
    const key = sid ? `student:${sid}` : `email:${em}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }

  const permitRows = await latestPermitSubmissions(tenantId, ids);
  const children: FamilyChild[] = [];
  const needsYou: Family["needsYou"] = [];
  let isGuardian = false;
  for (const [key, es] of Array.from(groups.entries())) {
    es.sort((a, b) => +new Date(b.createdAt ?? 0) - +new Date(a.createdAt ?? 0));
    const isYou = es.some((e) => (e.email ?? "").trim().toLowerCase() === me);
    if (!isYou) isGuardian = true;
    const eids = new Set(es.map((e) => e.id));
    const carts = new Set(es.map((e) => e.cartId).filter(Boolean));
    const charged = es.reduce((n, e) => n + (e.priceSnapshotCents ?? 0), 0);
    const paidCents = paid
      .filter((p) => (p.enrollmentId != null && eids.has(p.enrollmentId)) || (p.cartId != null && cartIds.includes(p.cartId) && carts.has(p.cartId)))
      .reduce((n, p) => n + (p.amountCents ?? 0), 0);
    const feeCents = fees.filter((f) => eids.has(f.enrollmentId)).reduce((n, f) => n + f.amountCents, 0);
    const owedCents = Math.max(0, charged - paidCents) + feeCents;

    const rows: FamilyChild["enrollments"] = [];
    // A permit is the child's, whichever program it was sent from.
    const sent = es.map((e) => permitRows.get(e.id)).filter((x) => !!x)
      .sort((a, b) => +new Date(b!.createdAt) - +new Date(a!.createdAt) || b!.id - a!.id)[0] ?? null;
    for (const e of es) {
      const j = await journeyFor(tenantId, e.id);
      const permitStep = j?.steps.find((st) => st.key === "PERMIT" && st.status !== "done");
      if (permitStep) {
        // PERMIT-1: a photo the office hasn't checked yet, or one it sent back.
        const now = permitStep.status === "now";
        if (sent?.status === "PENDING") { permitStep.detail = "Photo sent; the office is checking it"; permitStep.action = null; }
        else if (sent?.status === "REJECTED") { permitStep.detail = "The office couldn't use the photo"; if (now) permitStep.action = "Send a new photo of your learner permit"; }
      }
      const nowStep = j?.steps.find((st) => st.status === "now") ?? null;
      const mine = seats.filter((r) => r.b.enrollmentId === e.id);
      const next = mine.filter((r) => new Date(r.s.startAt) >= now && r.b.status === "BOOKED")
        .sort((a, b) => +new Date(a.s.startAt) - +new Date(b.s.startAt))[0];
      const noted = mine.find((r) => new Date(r.s.startAt) < now && r.b.instructorNote);
      rows.push({
        id: e.id,
        packageName: e.packageId ? pkgs.get(e.packageId) ?? null : null,
        step: j ? { label: nowStep?.label ?? "Done", current: j.current, total: j.total, complete: j.complete, action: nowStep?.action ?? null } : null,
        hoursLeft: balances.get(e.id) ?? { classroom: 0, drive: 0 },
        nextLesson: next ? { startAt: new Date(next.s.startAt).toISOString(), type: next.s.type, instructorName: next.s.instructorId ? names.get(next.s.instructorId) ?? null : null } : null,
        lastNote: noted ? { text: noted.b.instructorNote!, at: new Date(noted.s.startAt).toISOString() } : null,
        steps: (j?.steps ?? []).map((st) => ({ key: st.key, label: st.label, status: st.status, detail: st.detail, action: st.action })),
        roadTest: (await storage.getOutstandingComponents(e.id, tenantId)).components.some((c) => c.type === "ROAD_TEST")
          ? await eligibilityFor(tenantId, e.id)
          : null,
        permit: publicPermit(sent),
      });
      if (nowStep?.action && !j?.complete) needsYou.push({ childKey: key, enrollmentId: e.id, text: `${es[0].firstName}: ${nowStep.action}`, kind: "step" });
    }
    if (owedCents > 0) needsYou.unshift({ childKey: key, enrollmentId: null, text: `${es[0].firstName}: $${(owedCents / 100).toFixed(2)} to pay`, kind: "pay" });
    children.push({ key, firstName: es[0].firstName, lastName: es[0].lastName, isYou, enrollments: rows, owedCents, tuitionCents: Math.max(0, charged - paidCents) });
  }
  children.sort((a, b) => Number(b.isYou) - Number(a.isYou) || a.firstName.localeCompare(b.firstName));
  return { email: me, isGuardian, children, balanceCents: children.reduce((n, c) => n + c.owedCents, 0), needsYou };
}
