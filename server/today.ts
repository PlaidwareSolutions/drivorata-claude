// TODAY-1 and SETUP-1: the office's work queue. Each list is oldest first and
// carries what its one main action needs; the screen is client/src/pages/admin/today.tsx.

import { and, asc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { db } from "./db";
import { storage } from "./storage";
import { eligibilityFor } from "./lib/road-test";
import {
  bookings, enrollments, instructorAvailability, locations, packages, scheduleOfferings,
  permitSubmissions, publishedSlots, scheduleSessions, tenants, studentCharges, tenantPaymentSettings, users, vehicles, type Enrollment,
} from "@shared/schema";

/** How many active enrollments are checked for road test and lesson needs. */
const ACTIVE_CHECK_LIMIT = 150;
const LIST_LIMIT = 25;

export interface TodayStudentRef {
  enrollmentId: number;
  studentKey: string;
  name: string;
  locationId: number | null;
}

export interface SetupStep {
  key: "locations" | "instructors" | "vehicles" | "programs" | "classGroups" | "payments";
  label: string;
  done: boolean;
  href: string;
}

export interface TodayQueue {
  approvals: Array<TodayStudentRef & { programName: string | null; since: string }>;
  cash: Array<{ paymentId: number; name: string; amountCents: number; since: string }>;
  unconfirmedCards: number;
  noShowFees: Array<TodayStudentRef & { chargeId: number; amountCents: number; since: string }>;
  /** PERMIT-1: permit photos families sent, waiting for the office. */
  permitsToCheck: Array<TodayStudentRef & { submissionId: number; issuedAt: string; since: string }>;
  roadTestReady: TodayStudentRef[];
  needsLesson: Array<TodayStudentRef & { hoursLeft: number }>;
  sessions: Array<{
    id: number; type: string; startAt: string; endAt: string; locationId: number | null;
    instructorName: string | null; students: string[]; bookedCount: number; capacity: number;
  }>;
  setup: SetupStep[];
  checkedActive: number;
}

export function studentKeyFor(e: Pick<Enrollment, "studentId" | "userId" | "email">): string {
  if (e.studentId) return `student:${e.studentId}`;
  return e.userId ?? `email:${e.email.trim().toLowerCase()}`;
}

const ref = (e: Enrollment): TodayStudentRef => ({
  enrollmentId: e.id, studentKey: studentKeyFor(e), name: `${e.firstName} ${e.lastName}`.trim(), locationId: e.locationId,
});

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : new Date(0).toISOString());

/**
 * `allowed` is the set of locations to show: the caller's scope narrowed by
 * the header location filter (null = every location).
 */
export async function buildToday(tenantId: number, allowed: Set<number> | null, now = new Date()): Promise<TodayQueue> {
  const inLoc = (locationId: number | null | undefined) => allowed === null || locationId == null || allowed.has(locationId);

  const all = (await storage.getEnrollments(tenantId)).filter((e) => inLoc(e.locationId));
  const byId = new Map(all.map((e) => [e.id, e]));
  const pkgs = new Map((await storage.getPackages(tenantId)).map((p) => [p.id, p]));

  // Paid and waiting for the office.
  const approvals = all
    .filter((e) => e.stage === "applied" && e.paymentState === "paid")
    .sort((a, b) => +new Date(a.createdAt ?? 0) - +new Date(b.createdAt ?? 0))
    .slice(0, LIST_LIMIT)
    .map((e) => ({ ...ref(e), programName: e.packageId ? pkgs.get(e.packageId)?.name ?? null : null, since: iso(e.createdAt) }));

  // Cash to confirm and card payments the provider may have taken.
  const cashRows = await storage.listPendingCashPayments(tenantId);
  const cash = cashRows
    .filter((p) => inLoc(p.enrollment?.locationId ?? null))
    .sort((a, b) => +new Date(a.createdAt ?? 0) - +new Date(b.createdAt ?? 0))
    .slice(0, LIST_LIMIT)
    .map((p) => {
      const c: any = p.enrollment ?? p.cartCustomer ?? {};
      return { paymentId: p.id, name: `${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || c.email || "Customer", amountCents: p.amountCents, since: iso(p.createdAt) };
    });
  const unconfirmedCards = (await storage.listUnconfirmedCardPayments(tenantId))
    .filter((p) => inLoc(p.enrollment?.locationId ?? null)).length;

  // No-show fees nobody has taken or waived yet.
  const charges = await db.select().from(studentCharges)
    .where(and(eq(studentCharges.tenantId, tenantId), eq(studentCharges.type, "NO_SHOW"), eq(studentCharges.status, "OWED")))
    .orderBy(asc(studentCharges.createdAt));
  const noShowFees = charges
    .filter((c) => byId.has(c.enrollmentId))
    .slice(0, LIST_LIMIT)
    .map((c) => ({ ...ref(byId.get(c.enrollmentId)!), chargeId: c.id, amountCents: c.amountCents, since: iso(c.createdAt) }));

  // Permit photos sent from the storefront account.
  const permits = await db.select().from(permitSubmissions)
    .where(and(eq(permitSubmissions.tenantId, tenantId), eq(permitSubmissions.status, "PENDING")))
    .orderBy(asc(permitSubmissions.createdAt));
  const permitsToCheck = permits
    .filter((p) => byId.has(p.enrollmentId))
    .slice(0, LIST_LIMIT)
    .map((p) => ({ ...ref(byId.get(p.enrollmentId)!), submissionId: p.id, issuedAt: p.issuedAt, since: iso(p.createdAt) }));

  // Active students: ready for a road test, or with hours left and nothing booked.
  const active = all
    .filter((e) => (e.stage === "approved" || e.stage === "in_progress") && e.packageId)
    .sort((a, b) => +new Date(a.createdAt ?? 0) - +new Date(b.createdAt ?? 0))
    .slice(0, ACTIVE_CHECK_LIMIT);
  const activeIds = active.map((e) => e.id);
  const upcoming = activeIds.length
    ? await db.select({ enrollmentId: bookings.enrollmentId, type: scheduleSessions.type })
      .from(bookings)
      .innerJoin(scheduleSessions, eq(scheduleSessions.id, bookings.sessionId))
      .where(and(eq(bookings.tenantId, tenantId), inArray(bookings.enrollmentId, activeIds), eq(bookings.status, "BOOKED"),
        gte(scheduleSessions.startAt, now), ne(scheduleSessions.status, "CANCELLED")))
    : [];
  const roadTests = activeIds.length
    ? await db.select({ enrollmentId: bookings.enrollmentId })
      .from(bookings)
      .innerJoin(scheduleSessions, eq(scheduleSessions.id, bookings.sessionId))
      .where(and(eq(bookings.tenantId, tenantId), inArray(bookings.enrollmentId, activeIds),
        inArray(bookings.status, ["BOOKED", "ATTENDED"]), eq(scheduleSessions.type, "ROAD_TEST")))
    : [];
  const hasUpcoming = new Set(upcoming.map((b) => b.enrollmentId));
  const hasRoadTest = new Set(roadTests.map((b) => b.enrollmentId));

  const roadTestReady: TodayStudentRef[] = [];
  const needsLesson: Array<TodayStudentRef & { hoursLeft: number }> = [];
  for (let i = 0; i < active.length; i += 10) {
    const chunk = active.slice(i, i + 10);
    const results = await Promise.all(chunk.map(async (e) => {
      const o = await storage.getOutstandingComponents(e.id, tenantId);
      const hoursLeft = o.components
        .filter((c) => c.type === "BTW_PRACTICE" || c.type === "BTW_OBSERVATION")
        .reduce((n, c) => n + Math.max(0, c.remainingHours), 0);
      const ready = !hasRoadTest.has(e.id) && hoursLeft === 0 ? (await eligibilityFor(tenantId, e.id))?.eligible === true : false;
      return { e, hoursLeft, ready };
    }));
    for (const r of results) {
      if (r.ready) roadTestReady.push(ref(r.e));
      else if (r.hoursLeft > 0 && !hasUpcoming.has(r.e.id)) needsLesson.push({ ...ref(r.e), hoursLeft: r.hoursLeft });
    }
  }

  // Today's lessons and classes, in the school's time zone.
  const locs = await db.select().from(locations).where(eq(locations.tenantId, tenantId));
  const tz = locs.find((l) => inLoc(l.id))?.timezone || locs[0]?.timezone || "America/Chicago";
  const ymd = formatInTimeZone(now, tz, "yyyy-MM-dd");
  const dayStart = fromZonedTime(`${ymd}T00:00:00`, tz);
  const dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000);
  const todays = (await db.select().from(scheduleSessions)
    .where(and(eq(scheduleSessions.tenantId, tenantId), gte(scheduleSessions.startAt, dayStart), lt(scheduleSessions.startAt, dayEnd),
      ne(scheduleSessions.status, "CANCELLED")))
    .orderBy(asc(scheduleSessions.startAt)))
    .filter((s) => inLoc(s.locationId));
  const sessionIds = todays.map((s) => s.id);
  const seats = sessionIds.length
    ? await db.select({ sessionId: bookings.sessionId, enrollmentId: bookings.enrollmentId })
      .from(bookings).where(and(inArray(bookings.sessionId, sessionIds), ne(bookings.status, "CANCELLED")))
    : [];
  const instructorIds = Array.from(new Set(todays.map((s) => s.instructorId).filter((x): x is string => !!x)));
  const instructors = instructorIds.length
    ? new Map((await db.select().from(users).where(inArray(users.id, instructorIds))).map((u) => [u.id, `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email]))
    : new Map<string, string | null>();
  const sessions = todays.map((s) => ({
    id: s.id, type: s.type, startAt: iso(s.startAt), endAt: iso(s.endAt), locationId: s.locationId,
    instructorName: s.instructorId ? instructors.get(s.instructorId) ?? null : null,
    students: seats.filter((b) => b.sessionId === s.id).map((b) => byId.get(b.enrollmentId)).filter(Boolean).map((e) => `${e!.firstName} ${e!.lastName}`.trim()),
    bookedCount: s.bookedCount, capacity: s.capacity,
  }));

  return {
    approvals, cash, unconfirmedCards, noShowFees, permitsToCheck,
    roadTestReady: roadTestReady.slice(0, LIST_LIMIT),
    needsLesson: needsLesson.slice(0, LIST_LIMIT),
    sessions,
    setup: await setupSteps(tenantId),
    checkedActive: active.length,
  };
}

/** SETUP-1: what a new school still has to set up before it can run. */
export async function setupSteps(tenantId: number): Promise<SetupStep[]> {
  const count = async (q: Promise<Array<{ n: number }>>) => Number((await q)[0]?.n ?? 0);
  const n = sql<number>`count(*)::int`;
  const [locs, hours, cars, programs, classPrograms, groups, pay] = await Promise.all([
    count(db.select({ n }).from(locations).where(eq(locations.tenantId, tenantId))),
    count(db.select({ n }).from(instructorAvailability).where(and(eq(instructorAvailability.tenantId, tenantId), eq(instructorAvailability.status, "ACTIVE")))),
    count(db.select({ n }).from(vehicles).where(eq(vehicles.tenantId, tenantId))),
    count(db.select({ n }).from(packages).where(and(eq(packages.tenantId, tenantId), eq(packages.active, true), eq(packages.isAddOn, false)))),
    count(db.select({ n }).from(packages).where(and(eq(packages.tenantId, tenantId), eq(packages.active, true), sql`coalesce(${packages.classroomHoursRequired}, 0) > 0`))),
    count(db.select({ n }).from(scheduleOfferings).where(and(eq(scheduleOfferings.tenantId, tenantId), ne(scheduleOfferings.status, "CANCELLED")))),
    db.select().from(tenantPaymentSettings).where(eq(tenantPaymentSettings.tenantId, tenantId)),
  ]);
  const p = (pay as any[])[0];
  return [
    { key: "locations", label: "Add a location", done: locs > 0, href: "/admin/locations" },
    { key: "instructors", label: "Give an instructor weekly hours", done: hours > 0, href: "/admin/instructor-availability" },
    { key: "vehicles", label: "Add a vehicle", done: cars > 0, href: "/admin/vehicles" },
    { key: "programs", label: "Create a program", done: programs > 0, href: "/admin/packages" },
    { key: "classGroups", label: "Create a class group for classroom programs", done: classPrograms === 0 || groups > 0, href: "/admin/packages" },
    { key: "payments", label: "Turn on a way to pay", done: !!(p && (p.stripeEnabled || p.paypalEnabled || p.cashEnabled)), href: "/admin/payment-settings" },
  ];
}

/** A1: the guided setup's seven steps, in the order the wizard walks them. */
export interface WizardStep { key: "school" | "location" | "program" | "instructor" | "vehicle" | "payments" | "publish"; done: boolean }

export async function setupWizard(tenantId: number): Promise<{ steps: WizardStep[]; needsClassGroup: boolean; slug: string | null }> {
  const base = await setupSteps(tenantId);
  const done = (k: SetupStep["key"]) => !!base.find((s) => s.key === k)?.done;
  const [t] = await db.select({ phone: tenants.phone, email: tenants.email, slug: tenants.slug }).from(tenants).where(eq(tenants.id, tenantId));
  const [{ n: slots }] = await db.select({ n: sql<number>`count(*)::int` }).from(publishedSlots).where(eq(publishedSlots.tenantId, tenantId));
  return {
    steps: [
      { key: "school", done: !!(t?.phone && t?.email) },
      { key: "location", done: done("locations") },
      { key: "program", done: done("programs") },
      { key: "instructor", done: done("instructors") },
      { key: "vehicle", done: done("vehicles") },
      { key: "payments", done: done("payments") },
      { key: "publish", done: Number(slots) > 0 },
    ],
    needsClassGroup: !done("classGroups"),
    slug: t?.slug ?? null,
  };
}
