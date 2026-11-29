// SCH-1: the drag-and-drop driving calendar's API, end to end: the side
// panel, the board, the hover/drop check, creating a lesson by drop, moving
// and resizing it, and refusals.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sch1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { creditLedger, instructorAvailability, packageComponents, packages, scheduleSessions, vehicles } from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let car3: number;

// Monday 2031-04-07, CDT (UTC-5).
const local = (hhmm: string, day = "2031-04-07") => new Date(`${day}T${hhmm}:00-05:00`);
const H = 3600000;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("sch1");
  await db.update(packages).set({ lessonDurationMinutes: 90 }).where(eq(packages.id, s.packageId));
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_PRACTICE", hours: 6 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_OBSERVATION", hours: 2 },
  ] as any);
  const [c3] = await db.insert(vehicles).values({ tenantId: s.tenantId, locationId: s.loc1, name: "Car 3" } as any).returning();
  car3 = c3.id;
  await db.insert(instructorAvailability).values([s.user.instructor, s.user.instructor2].map((instructorId) => ({
    tenantId: s.tenantId, instructorId, locationId: s.loc1, dayOfWeek: 1, startTime: "09:00", endTime: "12:00", type: "BOTH",
  })) as any);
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

const board = (who: FixtureUser = "admin", locationId = s.loc1) =>
  call(who, "GET", `/scheduling/driving-board?locationId=${locationId}&from=${local("00:00").toISOString()}&to=${local("23:59").toISOString()}`);
const check = (body: Record<string, unknown>, who: FixtureUser = "admin") =>
  call(who, "POST", "/scheduling/check", { locationId: s.loc1, componentType: "BTW_PRACTICE", ...body });
const codes = (r: any) => r.body.problems.map((p: any) => p.code).sort();
const drive = (enrollmentId: number) => storage.getCreditBalance(enrollmentId, "DRIVE");

test("side panel lists confirmed students at the location with hours left, and the package's lesson length", async () => {
  const r = await call("admin", "GET", `/scheduling/driving-queue?locationId=${s.loc1}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = r.body.students.map((x: any) => x.enrollmentId);
  assert.ok(ids.includes(s.enrollmentA) && ids.includes(s.enrollmentB));
  assert.ok(!ids.includes(s.enrollmentLoc2), "other location");
  const ann = r.body.students.find((x: any) => x.enrollmentId === s.enrollmentA);
  assert.deepEqual(ann.remaining, { BTW_PRACTICE: 6, BTW_OBSERVATION: 2 });
  assert.equal(ann.defaultDurationMin, 90);
  assert.equal(ann.defaultComponentType, "BTW_PRACTICE");
  assert.equal(ann.studentKey, s.user.studentA);

  const searched = await call("admin", "GET", `/scheduling/driving-queue?locationId=${s.loc1}&q=bob`);
  assert.deepEqual(searched.body.students.map((x: any) => x.enrollmentId), [s.enrollmentB]);
});

test("create, move and resize a lesson by drag and drop; conflicts are refused with a reason", async () => {
  const annBefore = await drive(s.enrollmentA);

  // Hover over 09:00 with the instructor: fine, and a car is picked.
  const ok = await check({ instructorId: s.user.instructor, enrollmentId: s.enrollmentA, startAt: local("09:00"), endAt: local("10:00") });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.ok, true, JSON.stringify(ok.body.problems));
  assert.equal(ok.body.vehicleId, s.vehicleLoc1);
  assert.deepEqual(ok.body.freeVehicleIds.sort(), [s.vehicleLoc1, car3].sort());

  // Drop + confirm: the existing office BTW route with the picked car.
  const made = await call("admin", "POST", `/enrollments/${s.enrollmentA}/btw-sessions`, {
    componentType: "BTW_PRACTICE", instructorId: s.user.instructor, locationId: s.loc1, vehicleId: ok.body.vehicleId,
    startAt: local("09:00"), endAt: local("10:00"),
  });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const sessionId = made.body.session.id;
  assert.equal(await drive(s.enrollmentA), annBefore - 1);

  const b1 = await board();
  assert.equal(b1.status, 200, JSON.stringify(b1.body));
  assert.equal(b1.body.timeZone, "America/Chicago");
  assert.deepEqual(b1.body.instructors.map((i: any) => i.id).sort(), [s.user.instructor, s.user.instructor2].sort());
  const lesson = b1.body.lessons.find((l: any) => l.id === sessionId);
  assert.equal(lesson.instructorId, s.user.instructor);
  assert.equal(lesson.vehicleName, "Car 1");
  assert.equal(lesson.atThisLocation, true);
  assert.deepEqual(lesson.students.map((x: any) => x.name), ["Ann A"]);

  // Conflicts on hover, each with its reason.
  assert.deepEqual(codes(await check({ instructorId: s.user.instructor, enrollmentId: s.enrollmentB, startAt: local("09:30"), endAt: local("10:30") })), ["INSTRUCTOR_BUSY"]);
  assert.deepEqual(codes(await check({ instructorId: s.user.instructor2, enrollmentId: s.enrollmentB, startAt: local("13:00"), endAt: local("14:00") })), ["OUTSIDE_AVAILABILITY"]);
  assert.deepEqual(codes(await check({ instructorId: s.user.instructor2, enrollmentId: s.enrollmentA, startAt: local("09:00"), endAt: local("10:00") })), ["STUDENT_BUSY"]);
  assert.deepEqual(codes(await check({ instructorId: s.user.instructor2, enrollmentId: s.enrollmentB, startAt: local("09:00"), endAt: local("10:00"), vehicleId: s.vehicleLoc1 })), ["VEHICLE_BUSY"]);
  const autoCar = await check({ instructorId: s.user.instructor2, enrollmentId: s.enrollmentB, startAt: local("09:00"), endAt: local("10:00") });
  assert.equal(autoCar.body.ok, true);
  assert.equal(autoCar.body.vehicleId, car3, "the free car is picked instead");
  assert.deepEqual(codes(await check({ instructorId: s.user.instructor2, enrollmentId: s.enrollmentB, startAt: local("09:00"), endAt: local("12:00"), componentType: "BTW_OBSERVATION" })), ["NOT_ENOUGH_HOURS"]);
  assert.deepEqual(codes(await check({ instructorId: s.user.instructor2, startAt: new Date(Date.now() - 2 * H), endAt: new Date(Date.now() - H) })).includes("IN_THE_PAST"), true);

  // A refused drop really is refused by the server too.
  const clash = await call("admin", "POST", `/enrollments/${s.enrollmentB}/btw-sessions`, {
    componentType: "BTW_PRACTICE", instructorId: s.user.instructor, locationId: s.loc1, vehicleId: car3,
    startAt: local("09:30"), endAt: local("10:30"),
  });
  assert.equal(clash.status, 400);

  // Drag to instructor2 at 10:00: the check ignores the lesson's own slot.
  const moveCheck = await check({ sessionId, instructorId: s.user.instructor2, enrollmentId: s.enrollmentA, startAt: local("10:00"), endAt: local("11:00"), vehicleId: s.vehicleLoc1 });
  assert.equal(moveCheck.body.ok, true, JSON.stringify(moveCheck.body.problems));
  const moved = await call("admin", "POST", `/sessions/${sessionId}/cancel-and-reschedule`, {
    newStartAt: local("10:00"), newEndAt: local("11:00"), newInstructorId: s.user.instructor2, newVehicleId: s.vehicleLoc1,
  });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  const newId = moved.body.newSession.id;
  assert.equal(await drive(s.enrollmentA), annBefore - 1, "moving costs nothing");
  const b2 = await board();
  assert.ok(!b2.body.lessons.some((l: any) => l.id === sessionId), "old slot gone");
  assert.equal(b2.body.lessons.find((l: any) => l.id === newId).instructorId, s.user.instructor2);

  // Drag the bottom edge to 12:00: 2h, one more hour debited.
  const grow = await check({ sessionId: newId, instructorId: s.user.instructor2, enrollmentId: s.enrollmentA, startAt: local("10:00"), endAt: local("12:00"), vehicleId: s.vehicleLoc1 });
  assert.equal(grow.body.ok, true, JSON.stringify(grow.body.problems));
  const resized = await call("admin", "POST", `/sessions/${newId}/cancel-and-reschedule`, { newStartAt: local("10:00"), newEndAt: local("12:00") });
  assert.equal(resized.status, 200, JSON.stringify(resized.body));
  assert.equal(await drive(s.enrollmentA), annBefore - 2);

  // Growing past the student's balance is refused, by the check and the server.
  await db.insert(creditLedger).values({
    tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "DRIVE", delta: -(annBefore - 2), reason: "ADJUSTMENT", refId: `drain-${newId}`,
  } as any);
  const resizedId = resized.body.newSession.id;
  const tooLong = await check({ sessionId: resizedId, instructorId: s.user.instructor2, enrollmentId: s.enrollmentA, startAt: local("09:00"), endAt: local("12:00"), vehicleId: s.vehicleLoc1 });
  assert.deepEqual(codes(tooLong), ["NOT_ENOUGH_HOURS"]);
  const refused = await call("admin", "POST", `/sessions/${resizedId}/cancel-and-reschedule`, { newStartAt: local("09:00"), newEndAt: local("12:00") });
  assert.equal(refused.status, 400);
  assert.match(refused.body.reason, /Not enough hours/);
  assert.equal((await db.select().from(scheduleSessions).where(eq(scheduleSessions.rescheduledFromSessionId, resizedId))).length, 0, "a refused reschedule leaves nothing behind");

  // Moving onto a car that's in the shop is refused too.
  await storage.createVehicleBlock({ tenantId: s.tenantId, vehicleId: car3, startAt: local("09:00"), endAt: local("12:00"), reason: "Tyres" });
  const blocked = await call("admin", "POST", `/sessions/${resizedId}/cancel-and-reschedule`, { newStartAt: local("10:00"), newEndAt: local("12:00"), newVehicleId: car3 });
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.reason, /blocked/);
});

test("busy elsewhere shows on the board but isn't this location's lesson", async () => {
  const [elsewhere] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc2, instructorId: s.user.instructor, type: "CLASSROOM", capacity: 5, status: "SCHEDULED",
    startAt: local("11:00"), endAt: local("12:00"),
  } as any).returning();
  const r = await board();
  const row = r.body.lessons.find((l: any) => l.id === elsewhere.id);
  assert.equal(row.atThisLocation, false);
  // (Car 1 is out with Ann and Car 3 is in the shop, so there's no car either.)
  assert.deepEqual(codes(await check({ instructorId: s.user.instructor, enrollmentId: s.enrollmentB, startAt: local("11:00"), endAt: local("12:00") })), ["INSTRUCTOR_BUSY", "NO_VEHICLE"]);
});

test("driving calendar endpoints are for the office and follow location scope", async () => {
  assert.equal((await board("instructor")).status, 403);
  assert.equal((await board("studentA")).status, 403);
  assert.equal((await board("officeLoc1", s.loc2)).status, 403);
  assert.equal((await board("officeLoc1")).status, 200);
  assert.equal((await call("instructor", "GET", `/scheduling/driving-queue?locationId=${s.loc1}`)).status, 403);
  assert.equal((await call("officeLoc1", "GET", `/scheduling/driving-queue?locationId=${s.loc2}`)).status, 403);
  assert.equal((await check({ instructorId: s.user.instructor, startAt: local("09:00"), endAt: local("10:00") }, "instructor")).status, 403);
  assert.equal((await check({ locationId: s.loc2, instructorId: s.user.instructor, startAt: local("09:00"), endAt: local("10:00") }, "officeLoc1")).status, 403);
  assert.equal((await check({ instructorId: s.user.instructor, startAt: local("10:00"), endAt: local("09:00") })).status, 400);
});
