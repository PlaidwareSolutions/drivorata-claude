// SCH-3: paired teen lessons. Two teens, one instructor and car; each drives
// half and observes half.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sch3";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { bookings, creditLedger, enrollments, instructorAvailability, packageComponents, packages, scheduleSessions } from "@shared/schema";
import { storage, pairSplit } from "../storage";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let teenD: number; // a third teen at Plano
let adultC: number; // adult package at Plano

const local = (hhmm: string, day = "2031-04-07") => new Date(`${day}T${hhmm}:00-05:00`);

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("sch3");
  await db.update(packages).set({ audience: "TEENS" } as any).where(eq(packages.id, s.packageId));
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_PRACTICE", hours: 6 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_OBSERVATION", hours: 4 },
  ] as any);
  const [adultPkg] = await db.insert(packages).values({
    tenantId: s.tenantId, name: "Adult", price: 30000, active: true, locationScopeMode: "ALL_LOCATIONS", audience: "ADULTS",
  } as any).returning();
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: adultPkg.id, type: "BTW_PRACTICE", hours: 6 },
    { tenantId: s.tenantId, packageId: adultPkg.id, type: "BTW_OBSERVATION", hours: 4 },
  ] as any);
  const base = { tenantId: s.tenantId, locationId: s.loc1, status: "confirmed" as const };
  const [c] = await db.insert(enrollments).values({ ...base, packageId: adultPkg.id, firstName: "Cal", lastName: "Adult", email: `cal-${s.tenantId}@access-test.local` } as any).returning();
  const [d] = await db.insert(enrollments).values({ ...base, packageId: s.packageId, firstName: "Dee", lastName: "Teen", email: `dee-${s.tenantId}@access-test.local` } as any).returning();
  adultC = c.id;
  teenD = d.id;
  for (const id of [adultC, teenD]) {
    await db.insert(creditLedger).values({ tenantId: s.tenantId, enrollmentId: id, type: "DRIVE", delta: 10, reason: "PACKAGE_GRANT", refId: `grant-${id}` } as any);
  }
  await db.insert(instructorAvailability).values({
    tenantId: s.tenantId, instructorId: s.user.instructor, locationId: s.loc1, dayOfWeek: 1, startTime: "08:00", endTime: "18:00", type: "BOTH",
  } as any);
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}
const hours = async (enrollmentId: number) => {
  const o = await storage.getOutstandingComponents(enrollmentId, s.tenantId);
  const pick = (t: string) => { const c = o.components.find((x) => x.type === t)!; return { booked: c.bookedHours, attended: c.attendedHours, remaining: c.remainingHours }; };
  return { practice: pick("BTW_PRACTICE"), observation: pick("BTW_OBSERVATION") };
};
const drive = (id: number) => storage.getCreditBalance(id, "DRIVE");
const createPair = (enrollmentId: number, at: string, who: FixtureUser = "admin") =>
  call(who, "POST", `/enrollments/${enrollmentId}/pair-sessions`, { instructorId: s.user.instructor, locationId: s.loc1, vehicleId: s.vehicleLoc1, startAt: local(at) });
const join = (sessionId: number, enrollmentId: number, who: FixtureUser = "admin") =>
  call(who, "POST", `/sessions/${sessionId}/pair-join`, { enrollmentId });
const check = (body: Record<string, unknown>) => call("admin", "POST", "/scheduling/check", { locationId: s.loc1, ...body });

test("pairSplit halves the lesson", () => {
  assert.deepEqual(pairSplit(120), { practiceMinutes: 60, observationMinutes: 60 });
  assert.deepEqual(pairSplit(90), { practiceMinutes: 45, observationMinutes: 45 });
});

test("two teens share a pair lesson: each gets 1h practice and 1h observation, debited then credited as attended", async () => {
  const aBefore = await drive(s.enrollmentA);
  const made = await createPair(s.enrollmentA, "09:00");
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const sessionId = made.body.session.id;
  assert.equal(made.body.session.type, "BTW_PAIR");
  assert.equal(made.body.session.capacity, 2);
  assert.equal(new Date(made.body.session.endAt).getTime() - new Date(made.body.session.startAt).getTime(), 2 * 3600000, "default 2h");
  assert.equal(made.body.booking.practiceMinutes, 60);
  assert.equal(made.body.booking.observationMinutes, 60);
  assert.equal(await drive(s.enrollmentA), aBefore - 2);

  // Drop a second teen onto the free seat.
  const ok = await check({ joinSessionId: sessionId, enrollmentId: s.enrollmentB });
  assert.equal(ok.body.ok, true, JSON.stringify(ok.body));
  const adult = await check({ joinSessionId: sessionId, enrollmentId: adultC });
  assert.deepEqual(adult.body.problems.map((p: any) => p.code), ["NOT_ELIGIBLE"]);
  assert.equal((await join(sessionId, adultC)).status, 400);

  const joined = await join(sessionId, s.enrollmentB);
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  assert.equal((await join(sessionId, s.enrollmentB)).status, 409, "already in");
  const full = await check({ joinSessionId: sessionId, enrollmentId: teenD });
  assert.deepEqual(full.body.problems.map((p: any) => p.code), ["FULL"]);
  assert.equal((await join(sessionId, teenD)).status, 409);

  // The board shows both names.
  const board = await call("admin", "GET", `/scheduling/driving-board?locationId=${s.loc1}&from=${local("00:00").toISOString()}&to=${local("23:59").toISOString()}`);
  const lesson = board.body.lessons.find((l: any) => l.id === sessionId);
  assert.deepEqual(lesson.students.map((x: any) => x.name).sort(), ["Ann A", "Bob B"]);
  assert.equal(lesson.type, "BTW_PAIR");

  for (const id of [s.enrollmentA, s.enrollmentB]) {
    assert.deepEqual(await hours(id), {
      practice: { booked: 1, attended: 0, remaining: 5 },
      observation: { booked: 1, attended: 0, remaining: 3 },
    });
  }

  // Ann attends, Bob doesn't show: Ann's hours count, Bob's don't.
  const rows = await db.select().from(bookings).where(eq(bookings.sessionId, sessionId));
  const annBooking = rows.find((b) => b.enrollmentId === s.enrollmentA)!;
  const bobBooking = rows.find((b) => b.enrollmentId === s.enrollmentB)!;
  assert.equal((await call("instructor", "PATCH", `/bookings/${annBooking.id}/attendance`, { status: "ATTENDED" })).status, 200);
  assert.equal((await call("instructor", "PATCH", `/bookings/${bobBooking.id}/attendance`, { status: "NO_SHOW" })).status, 200);
  assert.deepEqual(await hours(s.enrollmentA), {
    practice: { booked: 0, attended: 1, remaining: 5 },
    observation: { booked: 0, attended: 1, remaining: 3 },
  });
  assert.deepEqual(await hours(s.enrollmentB), {
    practice: { booked: 0, attended: 0, remaining: 6 },
    observation: { booked: 0, attended: 0, remaining: 4 },
  }, "no observation credit for a no-show");

  // The student profile (FIX-3) reads the same numbers.
  const profile = await call("admin", "GET", `/students/${s.user.studentA}/detail`);
  const comps = profile.body.progress[s.enrollmentA].components;
  assert.equal(comps.find((c: any) => c.type === "BTW_PRACTICE").attendedHours, 1);
  assert.equal(comps.find((c: any) => c.type === "BTW_OBSERVATION").attendedHours, 1);
});

test("cancelling one leaves the other booked; the seat can be refilled or the lesson made solo", async () => {
  const made = await createPair(s.enrollmentA, "13:00");
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const sessionId = made.body.session.id;
  const bob = await join(sessionId, s.enrollmentB);
  assert.equal(bob.status, 200, JSON.stringify(bob.body));
  const bobBefore = await drive(s.enrollmentB);

  const cancelled = await call("admin", "POST", `/bookings/${bob.body.booking.id}/cancel`, {});
  assert.ok(cancelled.status < 300, JSON.stringify(cancelled.body));
  assert.equal(await drive(s.enrollmentB), bobBefore + 2, "Bob's 2h come back");
  const [still] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, sessionId));
  assert.equal(still.status, "SCHEDULED");
  assert.equal(still.bookedCount, 1);

  // Ordinary booking routes can't take the free seat (they'd skip the split).
  const sneak = await call("admin", "POST", "/admin-bookings", { sessionId, enrollmentId: teenD });
  assert.equal(sneak.status, 400);
  assert.equal(sneak.body.code, "PAIR_SESSION");
  const own = await call("studentA", "POST", "/bookings", { sessionId, enrollmentId: s.enrollmentA });
  assert.equal(own.status, 400);

  // Refill with Dee, then Dee cancels and the office makes it solo for Ann.
  const dee = await join(sessionId, teenD);
  assert.equal(dee.status, 200, JSON.stringify(dee.body));
  assert.equal((await call("admin", "POST", `/sessions/${sessionId}/make-solo`)).status, 409, "two students: can't go solo");
  await call("admin", "POST", `/bookings/${dee.body.booking.id}/cancel`, {});

  const before = await hours(s.enrollmentA);
  const solo = await call("admin", "POST", `/sessions/${sessionId}/make-solo`);
  assert.equal(solo.status, 200, JSON.stringify(solo.body));
  assert.equal(solo.body.session.type, "BTW_PRACTICE");
  assert.equal(solo.body.session.capacity, 1);
  assert.equal(solo.body.booking.practiceMinutes, null);
  const after_ = await hours(s.enrollmentA);
  assert.equal(after_.practice.booked, before.practice.booked + 1, "now drives the full 2h");
  assert.equal(after_.observation.booked, before.observation.booked - 1);
});

test("pair lessons move but keep their length; refusals; office only", async () => {
  const made = await createPair(s.enrollmentA, "15:00");
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.session.id;
  const resize = await call("admin", "POST", `/sessions/${id}/cancel-and-reschedule`, { newStartAt: local("15:00"), newEndAt: local("16:00") });
  assert.equal(resize.status, 400);
  assert.match(resize.body.reason, /keep their length/);
  const move = await call("admin", "POST", `/sessions/${id}/cancel-and-reschedule`, { newStartAt: local("16:00"), newEndAt: local("18:00") });
  assert.equal(move.status, 200, JSON.stringify(move.body));
  const [moved] = await db.select().from(bookings).where(eq(bookings.sessionId, move.body.newSession.id));
  assert.equal(moved.practiceMinutes, 60, "split travels with the booking");

  // An adult can't start a pair lesson; the hover check says why.
  assert.equal((await createPair(adultC, "08:00")).status, 400);
  const c = await check({ instructorId: s.user.instructor, enrollmentId: adultC, componentType: "BTW_PAIR", startAt: local("08:00"), endAt: local("10:00") });
  assert.ok(c.body.problems.some((p: any) => p.code === "NOT_ELIGIBLE"), JSON.stringify(c.body.problems));
  // Instructor busy: refused.
  assert.equal((await createPair(teenD, "16:30")).status, 400);

  assert.equal((await createPair(teenD, "08:00", "instructor")).status, 403);
  assert.equal((await join(id, teenD, "instructor")).status, 403);
  assert.equal((await call("studentA", "POST", `/sessions/${id}/make-solo`)).status, 403);

  const queue = await call("admin", "GET", `/scheduling/driving-queue?locationId=${s.loc1}`);
  assert.equal(queue.body.pairLessonMinutes, 120);
  const byId = new Map(queue.body.students.map((x: any) => [x.enrollmentId, x]));
  assert.equal((byId.get(teenD) as any).pairEligible, true);
  assert.equal((byId.get(adultC) as any).pairEligible, false);
});

test("the school sets the pair lesson length", async () => {
  assert.equal((await call("admin", "PATCH", "", { pairLessonMinutes: 50 })).status, 400);
  assert.equal((await call("admin", "PATCH", "", { pairLessonMinutes: 10 })).status, 400);
  const ok = await call("admin", "PATCH", "", { pairLessonMinutes: 90 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const queue = await call("admin", "GET", `/scheduling/driving-queue?locationId=${s.loc1}`);
  assert.equal(queue.body.pairLessonMinutes, 90);
  const made = await createPair(teenD, "11:00");
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const len = new Date(made.body.session.endAt).getTime() - new Date(made.body.session.startAt).getTime();
  assert.equal(len, 90 * 60000);
  const [b] = await db.select().from(bookings).where(eq(bookings.sessionId, made.body.session.id));
  assert.deepEqual([b.practiceMinutes, b.observationMinutes], [45, 45]);
  await call("admin", "PATCH", "", { pairLessonMinutes: 120 });
});
