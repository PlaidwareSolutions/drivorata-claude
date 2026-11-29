// SCH-5: what each car is used for, buffers between sessions, and the
// suggestion ranking (previous instructor, no gaps, pair seats first).
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sch5";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { packageComponents, scheduleSessions, vehicles } from "@shared/schema";
import { purposeFor, vehicleFits } from "@shared/vehicles";
import { storage } from "../storage";
import { checkDrivingDrop, vehiclesFor } from "../scheduling/driving";
import { suggestSlots } from "../lib/slot-suggestions";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let roadTestCar: number;
const H = 3600_000;
// A weekday well in the future, 15:00 UTC.
const day = new Date(Date.now() + 10 * 86400000);
day.setUTCHours(15, 0, 0, 0);
const at = (hours: number) => new Date(day.getTime() + hours * H);

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("sch5");
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_PRACTICE", hours: 6 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "ROAD_TEST", hours: 1 },
  ] as any);
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("purpose rules: lesson types map to LESSON, PAIR and ROAD_TEST; no purposes means any", () => {
  assert.equal(purposeFor("BTW_PRACTICE"), "LESSON");
  assert.equal(purposeFor("BTW_OBSERVATION"), "LESSON");
  assert.equal(purposeFor("BTW_PAIR"), "PAIR");
  assert.equal(purposeFor("ROAD_TEST"), "ROAD_TEST");
  assert.equal(purposeFor("CLASSROOM"), null);
  assert.equal(vehicleFits({ purposes: ["LESSON"] }, "ROAD_TEST"), false);
  assert.equal(vehicleFits({ purposes: ["LESSON"] }, "CLASSROOM"), true);
  assert.equal(vehicleFits({ purposes: [] }, "ROAD_TEST"), true);
});

test("cars default to every use; the office sets uses and a buffer, validated", async () => {
  const [car] = await db.select().from(vehicles).where(eq(vehicles.id, s.vehicleLoc1));
  assert.deepEqual(car.purposes, ["LESSON", "PAIR", "ROAD_TEST"]);
  assert.equal(car.bufferMinutes, 0);

  assert.equal((await call("admin", "PATCH", `/vehicles/${s.vehicleLoc1}`, { purposes: [] })).status, 400);
  assert.equal((await call("admin", "PATCH", `/vehicles/${s.vehicleLoc1}`, { purposes: ["BOAT"] })).status, 400);
  assert.equal((await call("admin", "PATCH", `/vehicles/${s.vehicleLoc1}`, { bufferMinutes: -5 })).status, 400);
  const ok = await call("admin", "PATCH", `/vehicles/${s.vehicleLoc1}`, { purposes: ["LESSON", "PAIR"] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.purposes, ["LESSON", "PAIR"]);

  const made = await call("admin", "POST", "/vehicles", { name: "Test car", locationId: s.loc1, purposes: ["ROAD_TEST"], bufferMinutes: 30 });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  roadTestCar = made.body.id;
  assert.equal(made.body.bufferMinutes, 30);
});

test("a road test only gets a road-test car, and lessons don't take it", async () => {
  const base = { tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, startAt: at(0), endAt: at(1) };
  const rt = await checkDrivingDrop({ ...base, componentType: "ROAD_TEST" });
  assert.equal(rt.vehicleId, roadTestCar, "the road-test car is picked");
  assert.deepEqual(rt.freeVehicleIds, [roadTestCar]);
  const wrong = await checkDrivingDrop({ ...base, componentType: "ROAD_TEST", vehicleId: s.vehicleLoc1 });
  assert.ok(wrong.problems.some((p) => p.code === "VEHICLE_WRONG_PURPOSE"), JSON.stringify(wrong.problems));

  const lesson = await checkDrivingDrop({ ...base, componentType: "BTW_PRACTICE" });
  assert.equal(lesson.vehicleId, s.vehicleLoc1);
  assert.ok(!lesson.freeVehicleIds.includes(roadTestCar));

  // Booking it directly is refused too.
  const refused = await storage.createBtwSessionAtomic({
    ...base, enrollmentId: s.enrollmentA, componentType: "ROAD_TEST", vehicleId: s.vehicleLoc1, actorUserId: s.user.admin,
  });
  assert.equal(refused.ok, false);
  assert.match(refused.reason ?? "", /isn't used for road tests/);

  const generic = await call("admin", "POST", "/sessions", {
    type: "ROAD_TEST", locationId: s.loc1, vehicleId: s.vehicleLoc1, capacity: 1, startAt: at(2).toISOString(), endAt: at(3).toISOString(),
  });
  assert.equal(generic.status, 409);
  assert.equal(generic.body.code, "VEHICLE_WRONG_PURPOSE");
});

test("a car's buffer keeps time free before and after its sessions", async () => {
  const [busy] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, type: "ROAD_TEST", capacity: 1, status: "SCHEDULED", vehicleId: roadTestCar,
    startAt: at(3), endAt: at(4),
  } as any).returning();
  try {
    // 30-minute buffer: 4:00-5:00 and 2:00-3:00 touch it; 4:30 and 1:30-2:30 are clear.
    assert.equal(await storage.checkSessionConflict(null, roadTestCar, at(4), at(5), undefined, s.tenantId), true);
    assert.equal(await storage.checkSessionConflict(null, roadTestCar, at(2), at(3), undefined, s.tenantId), true);
    assert.equal(await storage.checkSessionConflict(null, roadTestCar, at(4.5), at(5.5), undefined, s.tenantId), false);
    assert.equal(await storage.checkSessionConflict(null, roadTestCar, at(1.5), at(2.5), undefined, s.tenantId), false);
    // A car with no buffer can go back to back.
    assert.equal(await storage.checkSessionConflict(null, s.vehicleLoc1, at(4), at(5), undefined, s.tenantId), false);

    const drop = await checkDrivingDrop({
      tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, startAt: at(4), endAt: at(5), componentType: "ROAD_TEST",
    });
    assert.ok(drop.problems.some((p) => p.code === "NO_VEHICLE"), "no road-test car inside the buffer");
    const later = await checkDrivingDrop({
      tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, startAt: at(4.5), endAt: at(5.5), componentType: "ROAD_TEST",
    });
    assert.equal(later.vehicleId, roadTestCar);
  } finally {
    await db.delete(scheduleSessions).where(eq(scheduleSessions.id, busy.id));
  }
});

test("vehiclesFor keeps road-test cars for last on lessons", () => {
  const cars = [
    { id: 1, name: "All", busy: [], purposes: ["LESSON", "PAIR", "ROAD_TEST"] },
    { id: 2, name: "Lessons", busy: [], purposes: ["LESSON"] },
    { id: 3, name: "Tests", busy: [], purposes: ["ROAD_TEST"] },
  ];
  assert.deepEqual(vehiclesFor(cars, "BTW_PRACTICE").map((c) => c.id), [2, 1]);
  assert.deepEqual(vehiclesFor(cars, "ROAD_TEST").map((c) => c.id), [1, 3]);
  assert.deepEqual(vehiclesFor(cars, "BTW_PAIR").map((c) => c.id), [1]);
});

test("ranking: the previous instructor first, then lessons with no gap, then time", () => {
  const w = (a: number, b: number) => ({ startAt: new Date(a * H), endAt: new Date(b * H) });
  const input = {
    from: new Date(0), to: new Date(24 * H), durationMin: 60, stepMin: 60, limit: 100, notBefore: new Date(0),
    instructors: [
      { id: "a", name: "A", windows: [w(8, 12)], busy: [w(8, 9)], lessons: [w(8, 9)] },
      { id: "b", name: "B", windows: [w(8, 12)], busy: [], lessons: [] },
    ],
    vehicles: null, studentBusy: [], timeZone: "UTC",
  };
  const label = (x: { instructorId: string; startAt: string }) => `${x.instructorId}@${new Date(x.startAt).getUTCHours()}`;

  const best = suggestSlots({ ...input, preferInstructorId: "b" });
  assert.deepEqual(best.slice(0, 4).map(label), ["b@8", "b@9", "b@10", "b@11"], "previous instructor first");
  assert.equal(label(best[4]), "a@9", "then the slot right after A's lesson");
  assert.deepEqual(best[4].reasons, ["NO_GAP"]);
  assert.deepEqual(best[0].reasons, ["PREVIOUS_INSTRUCTOR"]);

  const noPrev = suggestSlots(input);
  assert.equal(label(noPrev[0]), "a@9");
  const soonest = suggestSlots({ ...input, order: "soonest" });
  assert.deepEqual(soonest.map((x) => x.startAt), [...soonest.map((x) => x.startAt)].sort());
});

test("suggestions: the student's last instructor ranks first, and open pair seats come before new pair lessons", async () => {
  const { instructorAvailability, bookings } = await import("@shared/schema");
  const dow = day.getUTCDay();
  await db.insert(instructorAvailability).values([
    { tenantId: s.tenantId, instructorId: s.user.instructor, locationId: s.loc1, dayOfWeek: dow, startTime: "00:00", endTime: "23:59", type: "DRIVE" },
    { tenantId: s.tenantId, instructorId: s.user.instructor2, locationId: s.loc1, dayOfWeek: dow, startTime: "00:00", endTime: "23:59", type: "DRIVE" },
  ] as any);
  // Ann's last driving lesson (yesterday) was with instructor2.
  const [past] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, type: "BTW_PRACTICE", capacity: 1, status: "COMPLETED", instructorId: s.user.instructor2,
    startAt: new Date(Date.now() - 86400000), endAt: new Date(Date.now() - 86400000 + H),
  } as any).returning();
  await db.insert(bookings).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, sessionId: past.id, status: "ATTENDED", creditType: "DRIVE", creditAmount: 1 } as any);
  // A pair lesson with one seat taken.
  const [pair] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, type: "BTW_PAIR", capacity: 2, bookedCount: 1, status: "SCHEDULED", instructorId: s.user.instructor,
    vehicleId: s.vehicleLoc1, startAt: at(6), endAt: at(8),
  } as any).returning();

  const q = (params: Record<string, string>) => call("admin", "GET", `/scheduling/suggestions?${new URLSearchParams({
    from: at(-2).toISOString(), to: at(9).toISOString(), stepMin: "60", limit: "200", ...params,
  })}`);
  const r = await q({ enrollmentId: String(s.enrollmentA) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.previousInstructorId, s.user.instructor2);
  assert.equal(r.body.slots[0].instructorId, s.user.instructor2);
  assert.ok(r.body.slots[0].reasons.includes("PREVIOUS_INSTRUCTOR"));

  const p = await q({ locationId: String(s.loc1), componentType: "BTW_PAIR", durationMin: "120" });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.deepEqual(p.body.pairSeats.map((x: any) => x.sessionId), [pair.id]);
  // New pair lessons only get cars used for pairs.
  assert.ok(p.body.slots.every((x: any) => x.vehicleId === s.vehicleLoc1), "the road-test-only car isn't offered");
});
