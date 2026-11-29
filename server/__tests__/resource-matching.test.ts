// SCH-2: resource matching (instructor + vehicle + student), vehicle blocks,
// and conflict checks on vehicle-only and recurring creates.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sch2";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import {
  instructorAvailability,
  instructorTimeOff,
  packageComponents,
  scheduleSessions,
  bookings,
  tenantMembers,
  vehicles,
} from "@shared/schema";
import { storage } from "../storage";
import { isWithinAvailability } from "../lib/availability";
import { suggestSlots, fitsPreferences } from "../lib/slot-suggestions";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let car3: number; // second car at loc1
let carDown: number; // loc1, in maintenance

// Monday 2031-04-07; Plano is on CDT (UTC-5), so 09:00 local = 14:00Z.
const DAY = "2031-04-07";
const local = (hhmm: string) => new Date(`${DAY}T${hhmm}:00-05:00`);
const H = 3600000;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("sch2");
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_PRACTICE", hours: 6 },
  ] as any);
  const [c3] = await db.insert(vehicles).values({ tenantId: s.tenantId, locationId: s.loc1, name: "Car 3" } as any).returning();
  const [cd] = await db.insert(vehicles).values({ tenantId: s.tenantId, locationId: s.loc1, name: "Car Down", status: "MAINTENANCE" } as any).returning();
  car3 = c3.id;
  carDown = cd.id;

  // Three instructors at Plano, Monday mornings.
  //  instructor:  09-12, busy 09-10 with a lesson
  //  instructor2: 09-12, time off 10-11
  //  dual:        09-11
  const avail = (instructorId: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({
    tenantId: s.tenantId, instructorId, locationId: s.loc1, dayOfWeek: 1, startTime: start, endTime: end, type: "BOTH", ...extra,
  });
  await db.insert(instructorAvailability).values([
    avail(s.user.instructor, "09:00", "12:00"),
    avail(s.user.instructor2, "09:00", "12:00"),
    avail(s.user.dual, "09:00", "11:00"),
    // Classroom-only availability and another location's availability don't count.
    avail(s.user.dual, "13:00", "15:00", { type: "CLASSROOM" }),
    avail(s.user.instructor2, "13:00", "15:00", { locationId: s.loc2 }),
  ] as any);
  await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "BTW_PRACTICE",
    capacity: 1, status: "SCHEDULED", startAt: local("09:00"), endAt: local("10:00"),
  } as any);
  await db.insert(instructorTimeOff).values({
    tenantId: s.tenantId, instructorId: s.user.instructor2, startAt: local("10:00"), endAt: local("11:00"), status: "ACTIVE",
  } as any);

  // Car 1 is out 11-12 on a lesson with no instructor set; Car 3 is in the shop 09:00-10:30.
  await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, vehicleId: s.vehicleLoc1, type: "ROAD_TEST",
    capacity: 1, status: "SCHEDULED", startAt: local("11:00"), endAt: local("12:00"),
  } as any);
  await storage.createVehicleBlock({ tenantId: s.tenantId, vehicleId: car3, startAt: local("09:00"), endAt: local("10:30"), reason: "Oil change" });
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

const suggest = (who: FixtureUser, params: Record<string, string | number>) =>
  call(who, "GET", `/scheduling/suggestions?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`);

const morning = { from: local("00:00").toISOString(), to: local("23:59").toISOString(), stepMin: 30, limit: 500 };

// ------------------------------------------------------------- pure engine

test("suggestSlots: skips busy people and cars, aligns to the step, keeps the earliest first", () => {
  const w = (a: number, b: number) => ({ startAt: new Date(a * H), endAt: new Date(b * H) });
  const slots = suggestSlots({
    from: new Date(0), to: new Date(24 * H), durationMin: 60, stepMin: 30, limit: 100, notBefore: new Date(0),
    instructors: [
      { id: "a", name: "A", windows: [w(9, 12)], busy: [w(9, 10)] },
      { id: "b", name: "B", windows: [w(9, 11)], busy: [] },
    ],
    vehicles: [{ id: 1, name: "Car", busy: [w(10, 11)] }],
    studentBusy: [w(11.5, 12)],
    timeZone: "UTC",
  });
  const got = slots.map((x) => `${x.instructorId}@${new Date(x.startAt).getUTCHours() + new Date(x.startAt).getUTCMinutes() / 60}`);
  // Car busy 10-11 rules out 9:30, 10:00, 10:30; student busy 11:30-12 rules out A's 11:00.
  assert.deepEqual(got, ["b@9"]);
});

test("fitsPreferences: days and hours are read in the location's zone", () => {
  const tz = "America/Chicago";
  assert.equal(fitsPreferences(local("09:00"), local("10:00"), { daysOfWeek: [1] }, tz), true);
  assert.equal(fitsPreferences(local("09:00"), local("10:00"), { daysOfWeek: [2, 3] }, tz), false);
  assert.equal(fitsPreferences(local("09:00"), local("10:00"), { earliest: "09:30" }, tz), false);
  assert.equal(fitsPreferences(local("09:00"), local("10:00"), { latest: "10:00" }, tz), true);
  assert.equal(fitsPreferences(local("09:30"), local("10:30"), { latest: "10:00" }, tz), false);
});

// ------------------------------------------------------------- endpoint

test("suggestions never offer a busy, blocked or unavailable instructor or car", async () => {
  const r = await suggest("admin", { ...morning, locationId: s.loc1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.timeZone, "America/Chicago");
  const slots: any[] = r.body.slots;
  assert.ok(slots.length > 0);

  const tzFor = await storage.getTimeZoneResolver(s.tenantId);
  const allowedCars = new Set([s.vehicleLoc1, car3]);
  for (const x of slots) {
    const start = new Date(x.startAt);
    const end = new Date(x.endAt);
    assert.equal(end.getTime() - start.getTime(), H);
    assert.ok(allowedCars.has(x.vehicleId), `car ${x.vehicleId} offered`);
    for (const v of x.otherVehicleIds) assert.ok(allowedCars.has(v));
    assert.equal(await storage.checkSessionConflict(x.instructorId, x.vehicleId, start, end, undefined, s.tenantId), false,
      `${x.instructorName} + ${x.vehicleName} at ${x.startAt} is busy`);
    const blocks = (await storage.getInstructorAvailability(s.tenantId, x.instructorId))
      .filter((b) => b.locationId === s.loc1 && b.type !== "CLASSROOM");
    assert.ok(isWithinAvailability(blocks, start, end, tzFor), `${x.instructorName} at ${x.startAt} is outside availability`);
  }

  const at = (hhmm: string) => slots.filter((x) => x.startAt === local(hhmm).toISOString()).map((x) => x.instructorId).sort();
  // 09:00: instructor has a lesson; instructor2 and dual are free, with Car 1 (Car 3 is in the shop).
  assert.deepEqual(at("09:00"), [s.user.dual, s.user.instructor2].sort());
  assert.ok(slots.filter((x) => x.startAt === local("09:00").toISOString()).every((x) => x.vehicleId === s.vehicleLoc1 && x.otherVehicleIds.length === 0));
  // 10:00: instructor2 is off; dual's window ends 11:00.
  assert.deepEqual(at("10:00"), [s.user.dual, s.user.instructor].sort());
  // 11:00: Car 1 is out, Car 3 is free; only instructor and instructor2 are still available.
  assert.deepEqual(at("11:00"), [s.user.instructor, s.user.instructor2].sort());
  assert.ok(slots.filter((x) => x.startAt === local("11:00").toISOString()).every((x) => x.vehicleId === car3));
  // Nothing in the afternoon: those blocks are classroom-only or at Frisco.
  assert.ok(slots.every((x) => new Date(x.startAt) < local("12:00")));
  // SCH-5: ranked best first by default; order=soonest is plain time order.
  const soonest = (await suggest("admin", { ...morning, locationId: s.loc1, order: "soonest" })).body.slots;
  assert.deepEqual(soonest.map((x: any) => x.startAt), [...soonest.map((x: any) => x.startAt)].sort());
  assert.ok(slots.every((x, i) => i === 0 || slots[i - 1].score >= x.score), "best first");
});

test("suggestions respect the student's own lessons, remaining hours and preferences", async () => {
  // Ann already has a lesson 10:00-11:00 with someone else that day.
  const [busy] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc2, type: "BTW_PRACTICE", capacity: 1, status: "SCHEDULED",
    startAt: local("10:00"), endAt: local("11:00"),
  } as any).returning();
  await db.insert(bookings).values({
    tenantId: s.tenantId, enrollmentId: s.enrollmentA, sessionId: busy.id, status: "BOOKED", creditType: "DRIVE", creditAmount: 1,
  } as any);
  try {
    const r = await suggest("admin", { ...morning, enrollmentId: s.enrollmentA });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.locationId, s.loc1, "location comes from the enrollment");
    assert.equal(r.body.remainingHours, 5);
    const starts = new Set(r.body.slots.map((x: any) => x.startAt));
    assert.ok(starts.has(local("09:00").toISOString()));
    for (const t of ["09:30", "10:00", "10:30"]) assert.ok(!starts.has(local(t).toISOString()), `${t} overlaps Ann's lesson`);

    // Saved preferences on the enrollment: after 11:00 only.
    const saved = await call("admin", "PATCH", `/enrollments/${s.enrollmentA}`, { schedulingPreferences: { daysOfWeek: [1], earliest: "11:00" } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const pref = await suggest("admin", { ...morning, enrollmentId: s.enrollmentA });
    assert.ok(pref.body.slots.length > 0);
    assert.ok(pref.body.slots.every((x: any) => new Date(x.startAt) >= local("11:00")));
    // Query parameters override them: Tuesdays only means nothing on this Monday.
    const tue = await suggest("admin", { ...morning, enrollmentId: s.enrollmentA, days: "2" });
    assert.equal(tue.body.slots.length, 0);
    const bad = await call("admin", "PATCH", `/enrollments/${s.enrollmentA}`, { schedulingPreferences: { earliest: "9am" } });
    assert.equal(bad.status, 400);
  } finally {
    await call("admin", "PATCH", `/enrollments/${s.enrollmentA}`, { schedulingPreferences: null });
    await db.delete(bookings).where(eq(bookings.sessionId, busy.id));
    await db.delete(scheduleSessions).where(eq(scheduleSessions.id, busy.id));
  }
});

test("suggestions skip instructors who don't drive at that location", async () => {
  await db.update(tenantMembers).set({ instructorTypeByLocation: { [String(s.loc1)]: "CLASSROOM" } })
    .where(and(eq(tenantMembers.tenantId, s.tenantId), eq(tenantMembers.userId, s.user.instructor2)));
  try {
    const r = await suggest("admin", { ...morning, locationId: s.loc1 });
    assert.ok(r.body.slots.length > 0);
    assert.ok(r.body.slots.every((x: any) => x.instructorId !== s.user.instructor2));
  } finally {
    await db.update(tenantMembers).set({ instructorTypeByLocation: null })
      .where(and(eq(tenantMembers.tenantId, s.tenantId), eq(tenantMembers.userId, s.user.instructor2)));
  }
});

test("suggestions: admin-only, location-scoped, validated", async () => {
  assert.equal((await suggest("instructor", { ...morning, locationId: s.loc1 })).status, 403);
  assert.equal((await suggest("studentA", { ...morning, locationId: s.loc1 })).status, 403);
  assert.equal((await suggest("officeLoc1", { ...morning, locationId: s.loc2 })).status, 403);
  assert.equal((await suggest("officeLoc1", { ...morning, enrollmentId: s.enrollmentLoc2 })).status, 404);
  assert.equal((await suggest("officeLoc1", { ...morning, locationId: s.loc1 })).status, 200);
  assert.equal((await suggest("admin", { from: morning.from, to: morning.to })).status, 400, "needs a location");
  assert.equal((await suggest("admin", { ...morning, locationId: s.loc1, durationMin: 5 })).status, 400);
  assert.equal((await suggest("admin", { locationId: s.loc1, from: local("00:00").toISOString(), to: new Date(local("00:00").getTime() + 40 * 86400000).toISOString() })).status, 400);
});

// ------------------------------------------------------------- vehicle blocks

test("vehicle blocks: office creates and removes them; they make the car busy", async () => {
  const start = new Date("2031-05-01T15:00:00Z");
  const end = new Date(start.getTime() + 4 * H);
  const [lesson] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, vehicleId: car3, type: "BTW_PRACTICE", capacity: 1, status: "SCHEDULED",
    startAt: new Date(start.getTime() + H), endAt: new Date(start.getTime() + 2 * H),
  } as any).returning();

  assert.equal((await call("instructor", "POST", `/vehicles/${car3}/blocks`, { startAt: start, endAt: end })).status, 403);
  assert.equal((await call("officeLoc1", "POST", `/vehicles/${s.vehicleLoc2}/blocks`, { startAt: start, endAt: end })).status, 404);
  assert.equal((await call("office", "POST", `/vehicles/${car3}/blocks`, { startAt: end, endAt: start })).status, 400);

  const made = await call("office", "POST", `/vehicles/${car3}/blocks`, { startAt: start, endAt: end, reason: "Inspection" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(made.body.clashingSessions.map((x: any) => x.id), [lesson.id], "the booked lesson is flagged");

  const later = new Date(start.getTime() + 3 * H);
  assert.equal(await storage.checkSessionConflict(null, car3, later, new Date(later.getTime() + H), undefined, s.tenantId), true);
  const list = await call("instructor", "GET", `/vehicles/${car3}/blocks`);
  assert.equal(list.status, 200);
  assert.equal(list.body.filter((b: any) => b.id === made.body.block.id).length, 1);

  assert.equal((await call("office", "DELETE", `/vehicles/${s.vehicleLoc1}/blocks/${made.body.block.id}`)).status, 404, "wrong vehicle");
  assert.equal((await call("office", "DELETE", `/vehicles/${car3}/blocks/${made.body.block.id}`)).status, 200);
  assert.equal(await storage.checkSessionConflict(null, car3, later, new Date(later.getTime() + H), undefined, s.tenantId), false);
  await db.delete(scheduleSessions).where(eq(scheduleSessions.id, lesson.id));
});

test("office BTW scheduling refuses a car that isn't active", async () => {
  const start = new Date("2031-05-05T14:00:00Z"); // a Monday, 09:00 CDT
  const r = await storage.createBtwSessionAtomic({
    tenantId: s.tenantId, enrollmentId: s.enrollmentB, componentType: "BTW_PRACTICE", instructorId: s.user.instructor,
    locationId: s.loc1, vehicleId: carDown, startAt: start, endAt: new Date(start.getTime() + H), actorUserId: s.user.admin,
  });
  assert.equal(r.ok, false);
  assert.match(r.reason ?? "", /maintenance/);
});

// ------------------------------------------------------------- session create

test("creating a session checks the car even without an instructor, and every recurring week", async () => {
  const start = new Date("2031-06-02T15:00:00Z");
  const end = new Date(start.getTime() + H);
  const [taken] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, vehicleId: s.vehicleLoc1, instructorId: s.user.instructor2, type: "DRIVE",
    capacity: 1, status: "SCHEDULED", startAt: new Date(start.getTime() + 7 * 86400000), endAt: new Date(end.getTime() + 7 * 86400000),
  } as any).returning();
  const countSessions = async () => (await db.select().from(scheduleSessions)
    .where(and(eq(scheduleSessions.tenantId, s.tenantId), eq(scheduleSessions.instructorId, s.user.dual)))).length;
  try {
    // Vehicle only: week 2 clashes on the car.
    const carOnly = await call("admin", "POST", "/sessions", {
      type: "DRIVE", locationId: s.loc1, vehicleId: s.vehicleLoc1, capacity: 1,
      startAt: new Date(taken.startAt), endAt: new Date(taken.endAt),
    });
    assert.equal(carOnly.status, 409, JSON.stringify(carOnly.body));

    // Recurring: weeks 1 and 3 are free, week 2 clashes on the car. Before
    // SCH-2 only week 1 was checked and all three were created.
    const before = await countSessions();
    const recurring = await call("admin", "POST", "/sessions", {
      type: "DRIVE", locationId: s.loc1, instructorId: s.user.dual, vehicleId: s.vehicleLoc1, capacity: 1,
      startAt: start, endAt: end, recurrenceWeeks: 3,
    });
    assert.equal(recurring.status, 409, JSON.stringify(recurring.body));
    assert.deepEqual(recurring.body.conflicts, [new Date(taken.startAt).toISOString()]);
    assert.equal(await countSessions(), before, "nothing created");

    const fine = await call("admin", "POST", "/sessions", {
      type: "DRIVE", locationId: s.loc1, instructorId: s.user.dual, vehicleId: car3, capacity: 1,
      startAt: start, endAt: end, recurrenceWeeks: 3,
    });
    assert.equal(fine.status, 201, JSON.stringify(fine.body));
    assert.equal(fine.body.length, 3);

    // Moving a car-only session onto a busy car is refused too.
    const [loose] = await db.insert(scheduleSessions).values({
      tenantId: s.tenantId, locationId: s.loc1, type: "ROAD_TEST", capacity: 1, status: "SCHEDULED",
      startAt: new Date(taken.startAt), endAt: new Date(taken.endAt),
    } as any).returning();
    const patched = await call("admin", "PATCH", `/sessions/${loose.id}`, { vehicleId: s.vehicleLoc1 });
    assert.equal(patched.status, 409, JSON.stringify(patched.body));
  } finally {
    await db.delete(scheduleSessions).where(and(eq(scheduleSessions.tenantId, s.tenantId), eq(scheduleSessions.instructorId, s.user.dual)));
  }
});
