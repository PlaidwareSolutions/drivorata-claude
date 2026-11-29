// TEST-1: the scheduling stack — conflicts, office BTW scheduling,
// cancel-and-reschedule, booking cancellation window, attendance.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-test1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import {
  bookings,
  enrollments,
  creditLedger,
  instructorAvailability,
  packageComponents,
  packages,
  scheduleSessions,
  tenants,
} from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let other: School;

const H = 3600000;
// A Wednesday far from the fixture's own sessions (which start in 14 days).
const BASE = new Date("2031-03-05T15:00:00Z");
const at = (hoursFromBase: number) => new Date(BASE.getTime() + hoursFromBase * H);

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("test1");
  other = await seedSchool("test1-other");
  // The fixture's package gets BTW components so office scheduling has hours to use.
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_PRACTICE", hours: 6 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "ROAD_TEST", hours: 1 },
  ] as any);
});

after(async () => {
  try { await s.cleanup(); await other.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}

async function session(values: Record<string, unknown>) {
  const [row] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, type: "BTW_PRACTICE", capacity: 1, status: "SCHEDULED", ...values,
  } as any).returning();
  return row;
}

const drive = (enrollmentId: number) => storage.getCreditBalance(enrollmentId, "DRIVE");

// ---------------------------------------------------------------- conflicts

test("checkSessionConflict: overlapping instructor time conflicts; touching, cancelled and other-school sessions don't", async () => {
  const busy = await session({ instructorId: s.user.instructor, startAt: at(0), endAt: at(2) });
  try {
    assert.equal(await storage.checkSessionConflict(s.user.instructor, null, at(1), at(3), undefined, s.tenantId), true);
    assert.equal(await storage.checkSessionConflict(s.user.instructor, null, at(2), at(3), undefined, s.tenantId), false, "back-to-back is fine");
    assert.equal(await storage.checkSessionConflict(s.user.instructor, null, at(1), at(3), busy.id, s.tenantId), false, "a session doesn't conflict with itself");
    assert.equal(await storage.checkSessionConflict(s.user.instructor2, null, at(1), at(3), undefined, s.tenantId), false, "another instructor is free");
    assert.equal(await storage.checkSessionConflict(s.user.instructor, null, at(1), at(3), undefined, other.tenantId), false, "other schools don't count");

    await db.update(scheduleSessions).set({ status: "CANCELLED" }).where(eq(scheduleSessions.id, busy.id));
    assert.equal(await storage.checkSessionConflict(s.user.instructor, null, at(1), at(3), undefined, s.tenantId), false, "cancelled sessions are free");
  } finally {
    await db.delete(scheduleSessions).where(eq(scheduleSessions.id, busy.id));
  }
});

test("checkSessionConflict: the same vehicle can't be in two sessions at once", async () => {
  const busy = await session({ instructorId: s.user.instructor2, vehicleId: s.vehicleLoc1, startAt: at(0), endAt: at(2) });
  try {
    assert.equal(await storage.checkSessionConflict(s.user.instructor, s.vehicleLoc1, at(1), at(3), undefined, s.tenantId), true);
    assert.equal(await storage.checkSessionConflict(s.user.instructor, s.vehicleLoc2, at(1), at(3), undefined, s.tenantId), false);
    assert.equal(await storage.checkSessionConflict(s.user.instructor, null, at(1), at(3), undefined, s.tenantId), false);
  } finally {
    await db.delete(scheduleSessions).where(eq(scheduleSessions.id, busy.id));
  }
});

// ------------------------------------------------------- office BTW scheduling

const btw = (over: Record<string, unknown> = {}) => storage.createBtwSessionAtomic({
  tenantId: s.tenantId, enrollmentId: s.enrollmentA, componentType: "BTW_PRACTICE",
  instructorId: s.user.instructor, locationId: s.loc1, vehicleId: s.vehicleLoc1,
  startAt: at(24), endAt: at(26), notes: null, actorUserId: s.user.admin, ...over,
} as any);

test("createBtwSessionAtomic: creates the session and booking and debits the hours", async () => {
  const before = await drive(s.enrollmentA);
  const r = await btw();
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.session!.enrollmentId, s.enrollmentA);
  assert.equal(r.session!.bookedCount, 0, "returned row is pre-increment");
  const [row] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, r.session!.id));
  assert.equal(row.bookedCount, 1);
  assert.equal(r.booking!.creditAmount, 2);
  assert.equal(r.booking!.componentType, "BTW_PRACTICE");
  assert.equal(await drive(s.enrollmentA), before - 2);

  const comps = await storage.getOutstandingComponents(s.enrollmentA, s.tenantId);
  assert.equal(comps.components.find((c) => c.type === "BTW_PRACTICE")!.remainingHours, 4);
});

test("createBtwSessionAtomic: refuses more hours than remain, missing credits, conflicts and time outside availability", async () => {
  const tooLong = await btw({ startAt: at(48), endAt: at(53) });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.reason!, /exceeds remaining/);

  const noComponent = await btw({ componentType: "BTW_OBSERVATION", startAt: at(48), endAt: at(49) });
  assert.equal(noComponent.ok, false);
  assert.match(noComponent.reason!, /No remaining/);

  const clash = await btw({ startAt: at(25), endAt: at(26), vehicleId: null });
  assert.equal(clash.ok, false, "the instructor is booked from the previous test");
  assert.match(clash.reason!, /not available/);

  const vehicleClash = await btw({ instructorId: s.user.instructor2, startAt: at(25), endAt: at(26) });
  assert.equal(vehicleClash.ok, false, "the vehicle is booked too");

  // Credits: drain the drive balance, then ask for an hour.
  const balance = await drive(s.enrollmentA);
  await db.insert(creditLedger).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "DRIVE", delta: -balance, reason: "ADJUSTMENT", refId: "test1-drain" } as any);
  try {
    const broke = await btw({ componentType: "ROAD_TEST", startAt: at(48), endAt: at(49) });
    assert.equal(broke.ok, false);
    assert.match(broke.reason!, /Insufficient drive credits/);
  } finally {
    await db.delete(creditLedger).where(eq(creditLedger.refId, "test1-drain"));
  }

  // Availability: only Mondays 09:00-10:00 at Plano; BASE is a Wednesday.
  const [block] = await db.insert(instructorAvailability).values({
    tenantId: s.tenantId, instructorId: s.user.instructor, locationId: s.loc1, dayOfWeek: 1, startTime: "09:00", endTime: "10:00",
  } as any).returning();
  try {
    const outside = await btw({ componentType: "ROAD_TEST", startAt: at(48), endAt: at(49), vehicleId: null });
    assert.equal(outside.ok, false);
    assert.match(outside.reason!, /availability/);
  } finally {
    await db.delete(instructorAvailability).where(eq(instructorAvailability.id, block.id));
  }
});

test("createBtwSessionAtomic: an unfinished in-class component gates BTW", async () => {
  const [pkg] = await db.insert(packages).values({
    tenantId: s.tenantId, name: "Teen Full", price: 50000, classroomHoursRequired: 0, driveHoursRequired: 0, active: true, locationScopeMode: "ALL_LOCATIONS",
  } as any).returning();
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: pkg.id, type: "IN_CLASS", hours: 32 },
    { tenantId: s.tenantId, packageId: pkg.id, type: "BTW_PRACTICE", hours: 7 },
  ] as any);
  const [enr] = await db.insert(enrollments).values({
    tenantId: s.tenantId, packageId: pkg.id, locationId: s.loc1, status: "confirmed", firstName: "Gia", lastName: "G",
    email: "gia@test1.local",
  }).returning();
  await db.insert(creditLedger).values({ tenantId: s.tenantId, enrollmentId: enr.id, type: "DRIVE", delta: 7, reason: "PACKAGE_GRANT", refId: `grant-${enr.id}` } as any);

  const r = await btw({ enrollmentId: enr.id, startAt: at(72), endAt: at(73) });
  assert.equal(r.ok, false);
  assert.equal(r.gate, true);
});

// ---------------------------------------------------- cancel and reschedule

test("cancelAndRescheduleSession: moves the booking, cancels the old session and adjusts credits for the new length", async () => {
  const created = await btw({ startAt: at(96), endAt: at(97) });
  assert.equal(created.ok, true, created.reason);
  const before = await drive(s.enrollmentA);

  const r = await storage.cancelAndRescheduleSession({
    tenantId: s.tenantId, sessionId: created.session!.id, newStartAt: at(120), newEndAt: at(122), actorUserId: s.user.admin,
  });
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.newSession!.rescheduledFromSessionId, created.session!.id);
  assert.equal(r.newSession!.bookedCount, 1);
  assert.equal(r.newSession!.vehicleId, s.vehicleLoc1, "keeps the vehicle");

  const [old] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, created.session!.id));
  assert.equal(old.status, "CANCELLED");
  assert.equal(old.bookedCount, 0);

  const [moved] = await db.select().from(bookings).where(eq(bookings.id, created.booking!.id));
  assert.equal(moved.sessionId, r.newSession!.id);
  assert.equal(moved.creditAmount, 2, "1h became 2h");
  assert.equal(await drive(s.enrollmentA), before - 1, "one more hour debited");

  // Shorter again: the hour comes back.
  const back = await storage.cancelAndRescheduleSession({
    tenantId: s.tenantId, sessionId: r.newSession!.id, newStartAt: at(144), newEndAt: at(145), actorUserId: s.user.admin,
  });
  assert.equal(back.ok, true, back.reason);
  assert.equal(await drive(s.enrollmentA), before);

  const again = await storage.cancelAndRescheduleSession({
    tenantId: s.tenantId, sessionId: created.session!.id, newStartAt: at(150), newEndAt: at(151), actorUserId: s.user.admin,
  });
  assert.equal(again.ok, false);
  assert.match(again.reason!, /already cancelled/);
});

test("cancelAndRescheduleSession: refuses an instructor or vehicle clash at the new time, and other schools' sessions", async () => {
  const mine = await session({ instructorId: s.user.instructor, vehicleId: s.vehicleLoc1, startAt: at(200), endAt: at(201) });
  const blockerInstructor = await session({ instructorId: s.user.instructor, startAt: at(210), endAt: at(212) });
  const blockerVehicle = await session({ instructorId: s.user.instructor2, vehicleId: s.vehicleLoc1, startAt: at(220), endAt: at(222) });
  try {
    const i = await storage.cancelAndRescheduleSession({
      tenantId: s.tenantId, sessionId: mine.id, newStartAt: at(211), newEndAt: at(212), actorUserId: s.user.admin,
    });
    assert.equal(i.ok, false);
    assert.match(i.reason!, /Instructor/);

    const v = await storage.cancelAndRescheduleSession({
      tenantId: s.tenantId, sessionId: mine.id, newStartAt: at(221), newEndAt: at(222), actorUserId: s.user.admin,
    });
    assert.equal(v.ok, false);
    assert.match(v.reason!, /Vehicle/);

    const foreign = await storage.cancelAndRescheduleSession({
      tenantId: other.tenantId, sessionId: mine.id, newStartAt: at(230), newEndAt: at(231), actorUserId: other.user.admin,
    });
    assert.equal(foreign.ok, false);
    assert.match(foreign.reason!, /not found/);

    const [still] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, mine.id));
    assert.equal(still.status, "SCHEDULED", "a refused reschedule leaves the session alone");
  } finally {
    for (const id of [mine.id, blockerInstructor.id, blockerVehicle.id]) {
      await db.delete(scheduleSessions).where(eq(scheduleSessions.id, id));
    }
  }
});

// ----------------------------------------- booking cancel window and attendance

async function bookedSession(startsInHours: number) {
  const start = new Date(Date.now() + startsInHours * H);
  const row = await session({ type: "CLASSROOM", capacity: 3, instructorId: s.user.instructor, startAt: start, endAt: new Date(start.getTime() + H) });
  const r = await call("studentB", "POST", "/bookings", { sessionId: row.id, enrollmentId: s.enrollmentB });
  assert.ok(r.status < 300, JSON.stringify(r.body));
  return { sessionId: row.id, bookingId: r.body.id as number };
}

test("cancelling outside the window restores the credit and the seat", async () => {
  await db.update(tenants).set({ cancellationWindowHours: 24 }).where(eq(tenants.id, s.tenantId));
  const { sessionId, bookingId } = await bookedSession(72);
  const before = await storage.getCreditBalance(s.enrollmentB, "CLASSROOM");
  const r = await call("studentB", "POST", `/bookings/${bookingId}/cancel`, { reason: "can't make it" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.creditRestored, true);
  assert.equal(await storage.getCreditBalance(s.enrollmentB, "CLASSROOM"), before + 1);
  const [row] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, sessionId));
  assert.equal(row.bookedCount, 0);
});

test("cancelling inside the window frees the seat but keeps the credit", async () => {
  await db.update(tenants).set({ cancellationWindowHours: 24 }).where(eq(tenants.id, s.tenantId));
  const { sessionId, bookingId } = await bookedSession(2);
  const before = await storage.getCreditBalance(s.enrollmentB, "CLASSROOM");
  const r = await call("studentB", "POST", `/bookings/${bookingId}/cancel`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.creditRestored, false);
  assert.equal(await storage.getCreditBalance(s.enrollmentB, "CLASSROOM"), before);
  const [row] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, sessionId));
  assert.equal(row.bookedCount, 0);
  const [b] = await db.select().from(bookings).where(and(eq(bookings.id, bookingId), eq(bookings.tenantId, s.tenantId)));
  assert.equal(b.status, "CANCELLED");
});

test("attendance: staff mark ATTENDED or NO_SHOW; anything else is refused; students can't", async () => {
  const { bookingId } = await bookedSession(96);
  const bad = await call("admin", "PATCH", `/bookings/${bookingId}/attendance`, { status: "MAYBE" });
  assert.equal(bad.status, 400);
  const student = await call("studentB", "PATCH", `/bookings/${bookingId}/attendance`, { status: "ATTENDED" });
  assert.equal(student.status, 403);
  const ok = await call("admin", "PATCH", `/bookings/${bookingId}/attendance`, { status: "ATTENDED" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, "ATTENDED");
  const noShow = await call("instructor", "PATCH", `/bookings/${bookingId}/attendance`, { status: "NO_SHOW" });
  assert.equal(noShow.status, 200, JSON.stringify(noShow.body));
  assert.equal(noShow.body.status, "NO_SHOW");
});
