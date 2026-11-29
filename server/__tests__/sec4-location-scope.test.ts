// SEC-4: staff location scope is enforced.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sec4";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { enrollments, scheduleSessions, vehicles } from "@shared/schema";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("sec4");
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
const get = (who: FixtureUser, path: string) => call(who, "GET", path);

test("a location-1 office manager lists only location 1's enrollments, sessions, vehicles and payments", async () => {
  const enr = await get("officeLoc1", "/enrollments");
  assert.equal(enr.status, 200);
  assert.deepEqual(enr.body.map((e: any) => e.id).sort(), [s.enrollmentA, s.enrollmentB].sort());

  const sessions = await get("officeLoc1", "/sessions");
  assert.deepEqual(sessions.body.map((x: any) => x.id), [s.sessionMine]);

  const veh = await get("officeLoc1", "/vehicles");
  assert.deepEqual(veh.body.map((v: any) => v.id), [s.vehicleLoc1]);

  const pay = await get("officeLoc1", "/payments");
  assert.equal(pay.body.length, 2);
  const payCtx = await get("officeLoc1", "/payments?include=context");
  assert.equal(payCtx.body.length, 2);

  const bookings = await get("officeLoc1", "/bookings");
  assert.deepEqual(bookings.body.map((b: any) => b.id), [s.bookingA]);
});

test("an unscoped office manager and the admin still see every location", async () => {
  for (const who of ["office", "admin"] as FixtureUser[]) {
    assert.equal((await get(who, "/enrollments")).body.length, 3, who);
    assert.equal((await get(who, "/sessions")).body.length, 3, who);
    assert.equal((await get(who, "/vehicles")).body.length, 2, who);
  }
});

test("a location-1 office manager can't open location 2's rows", async () => {
  for (const path of [
    `/enrollments/${s.enrollmentLoc2}`,
    `/enrollments/${s.enrollmentLoc2}/payments`,
    `/enrollments/${s.enrollmentLoc2}/credits`,
    `/sessions/${s.sessionOther}/detail`,
    `/sessions/${s.sessionOther}/bookings`,
  ]) {
    const r = await get("officeLoc1", path);
    assert.equal(r.status, 404, `${path} -> ${r.status}`);
  }
  assert.equal((await get("officeLoc1", `/enrollments/${s.enrollmentA}`)).status, 200);
});

test("a location-1 office manager can't change location 2's enrollments, sessions or vehicles", async () => {
  const e = await call("officeLoc1", "PATCH", `/enrollments/${s.enrollmentLoc2}`, { notes: "nope" });
  assert.equal(e.status, 404);
  const [enr] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentLoc2));
  assert.notEqual(enr.notes, "nope");

  const sess = await call("officeLoc1", "POST", `/sessions/${s.sessionOther}/cancel`, {});
  assert.equal(sess.status, 404);
  const [row] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, s.sessionOther));
  assert.equal(row.status, "SCHEDULED");

  const veh = await call("officeLoc1", "PATCH", `/vehicles/${s.vehicleLoc2}`, { name: "Renamed" });
  assert.equal(veh.status, 404);
  const [v] = await db.select().from(vehicles).where(eq(vehicles.id, s.vehicleLoc2));
  assert.equal(v.name, "Car 2");
});

test("a location-1 office manager can't create or move rows into location 2", async () => {
  const start = new Date(Date.now() + 20 * 86400000);
  const created = await call("officeLoc1", "POST", "/sessions", {
    type: "CLASSROOM", locationId: s.loc2, capacity: 3,
    startAt: start.toISOString(), endAt: new Date(start.getTime() + 3600000).toISOString(),
  });
  assert.equal(created.status, 403);

  const moved = await call("officeLoc1", "PATCH", `/vehicles/${s.vehicleLoc1}`, { locationId: s.loc2 });
  assert.equal(moved.status, 403);

  const vehicle = await call("officeLoc1", "POST", "/vehicles", { name: "New", locationId: s.loc2 });
  assert.equal(vehicle.status, 403);
  const allowed = await call("officeLoc1", "POST", "/vehicles", { name: "New", locationId: s.loc1 });
  assert.ok(allowed.status < 300, `in-scope create -> ${allowed.status}`);

  const booking = await call("officeLoc1", "POST", "/admin-bookings", { sessionId: s.sessionOther, enrollmentId: s.enrollmentA });
  assert.equal(booking.status, 403);
});

test("dashboard counts match the scope", async () => {
  const scoped = await get("officeLoc1", "/dashboard-stats");
  assert.equal(scoped.status, 200);
  assert.equal(scoped.body.totalEnrollments, 2);
  assert.equal(scoped.body.totalRevenue, 2 * 42500);
  assert.equal(scoped.body.totalVehicles, (await get("officeLoc1", "/vehicles")).body.length);
  assert.ok(scoped.body.totalVehicles < (await get("admin", "/vehicles")).body.length);
  assert.equal(scoped.body.totalLocations, 1);
  assert.equal(scoped.body.recentEnrollmentsList.length, 2);

  const outOfScope = await get("officeLoc1", `/dashboard-stats?locationId=${s.loc2}`);
  assert.equal(outOfScope.status, 403);

  const admin = await get("admin", "/dashboard-stats");
  assert.equal(admin.body.totalEnrollments, 3);
});

test("the student profile shows only in-scope enrollments", async () => {
  const r = await get("officeLoc1", `/students/${s.user.studentB}/detail`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.enrollments.map((e: any) => e.id), [s.enrollmentB]);
  assert.equal(r.body.payments.length, 1);
});
