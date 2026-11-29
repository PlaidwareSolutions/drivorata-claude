// SEC-1: role-based access on /api/tenants/:tenantId/* routes.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sec1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("sec1");
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function get(who: FixtureUser, path: string) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, { headers: s.as(who) });
  const body = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body };
}

const ADMIN_ONLY = () => [
  "/enrollments",
  `/enrollments/${s.enrollmentA}`,
  `/enrollments/${s.enrollmentA}/payments`,
  `/enrollments/${s.enrollmentA}/credits`,
  "/members",
  "/bookings",
  "/media",
];

test("students, parents and instructors get 403 on school-wide lists", async () => {
  for (const who of ["studentA", "parentA", "instructor"] as FixtureUser[]) {
    for (const path of ADMIN_ONLY()) {
      const r = await get(who, path);
      assert.equal(r.status, 403, `${who} ${path} -> ${r.status}`);
    }
  }
});

test("admins and office managers can read school-wide lists", async () => {
  for (const who of ["admin", "office"] as FixtureUser[]) {
    for (const path of ADMIN_ONLY()) {
      const r = await get(who, path);
      assert.equal(r.status, 200, `${who} ${path} -> ${r.status}`);
    }
  }
});

test("a disabled admin and a non-member get 403", async () => {
  for (const who of ["disabledAdmin", "outsider"] as FixtureUser[]) {
    for (const path of [...ADMIN_ONLY(), "/sessions", "/student/enrollments"]) {
      const r = await get(who, path);
      assert.equal(r.status, 403, `${who} ${path} -> ${r.status}`);
    }
  }
});

test("instructor + tenant_admin gets admin access whatever the row order", async () => {
  for (const path of ADMIN_ONLY()) {
    const r = await get("dual", path);
    assert.equal(r.status, 200, `dual ${path} -> ${r.status}`);
  }
  const sessions = await get("dual", "/sessions");
  assert.equal(sessions.body.length, 3, "dual role sees every session, not just their own");
});

test("students get 403 on staff session reads", async () => {
  for (const path of ["/sessions", `/sessions/${s.sessionMine}/bookings`, `/sessions/${s.sessionMine}/detail`, "/vehicles", "/availability", "/instructors", "/schedule-offerings"]) {
    const r = await get("studentA", path);
    assert.equal(r.status, 403, `studentA ${path} -> ${r.status}`);
  }
});

test("an instructor sees only their own sessions and those sessions' bookings", async () => {
  const list = await get("instructor", "/sessions");
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.map((x: any) => x.id), [s.sessionMine]);

  const forced = await get("instructor", `/sessions?instructorId=${s.user.instructor2}`);
  assert.deepEqual(forced.body.map((x: any) => x.id), [s.sessionMine], "instructorId query cannot widen the filter");

  assert.equal((await get("instructor", `/sessions/${s.sessionOther}/bookings`)).status, 403);
  assert.equal((await get("instructor", `/sessions/${s.sessionOther}/detail`)).status, 403);

  const mine = await get("instructor", `/sessions/${s.sessionMine}/bookings`);
  assert.equal(mine.status, 200);
  assert.equal(mine.body.length, 1);
});

test("instructors never get money fields", async () => {
  const bookings = await get("instructor", `/sessions/${s.sessionMine}/bookings`);
  const e = bookings.body[0].enrollment;
  assert.ok(e, "enrollment is still attached");
  assert.equal(e.amountPaid, undefined);
  assert.equal(e.priceSnapshotCents, undefined);

  const detail = await get("instructor", `/sessions/${s.sessionMine}/detail`);
  assert.equal(detail.status, 200);
  const de = detail.body.bookings[0].enrollment;
  assert.equal(de.amountPaid, undefined);
  assert.equal(de.priceSnapshotCents, undefined);
  assert.equal(de.package?.price, undefined);

  const student = await get("instructor", `/students/${s.user.studentA}/detail`);
  assert.equal(student.status, 200);
  assert.deepEqual(student.body.payments, []);
  assert.equal(student.body.enrollments[0].amountPaid, undefined);
  assert.equal(student.body.packages[0].price, undefined);

  // Admins still see them.
  const adminView = await get("admin", `/students/${s.user.studentA}/detail`);
  assert.equal(adminView.body.payments.length, 1);
  assert.equal(adminView.body.enrollments[0].amountPaid, 42500);
});

test("an instructor can't open a student they don't teach", async () => {
  const r = await get("instructor", `/students/${s.user.studentB}/detail`);
  assert.equal(r.status, 403);
});

test("student self-service routes return only the caller's own rows", async () => {
  const enrollments = await get("studentB", "/student/enrollments");
  assert.equal(enrollments.status, 200);
  assert.ok(enrollments.body.every((e: any) => e.userId === s.user.studentB));

  const bookingsA = await get("studentA", "/student/bookings");
  assert.deepEqual(bookingsA.body.map((b: any) => b.id), [s.bookingA]);
  const bookingsB = await get("studentB", "/student/bookings");
  assert.deepEqual(bookingsB.body, []);

  assert.equal((await get("studentA", `/student/credits?enrollmentId=${s.enrollmentA}`)).status, 200);
  assert.equal((await get("studentB", `/student/credits?enrollmentId=${s.enrollmentA}`)).status, 403);
  assert.equal((await get("outsider", `/student/credits?enrollmentId=${s.enrollmentA}`)).status, 403);
});

test("a parent sees their linked student's bookings and credits", async () => {
  const bookings = await get("parentA", "/student/bookings");
  assert.deepEqual(bookings.body.map((b: any) => b.id), [s.bookingA]);
  assert.equal((await get("parentA", `/student/credits?enrollmentId=${s.enrollmentA}`)).status, 200);
  assert.equal((await get("parentA", `/student/credits?enrollmentId=${s.enrollmentB}`)).status, 403);
});

test("dashboard stats hide school-wide numbers from students and instructors", async () => {
  const student = await get("studentA", "/dashboard-stats");
  assert.equal(student.status, 200);
  assert.equal(student.body.totalRevenue, 0);
  assert.deepEqual(student.body.recentEnrollmentsList, []);
  assert.ok(student.body.student, "student section still present");

  const instructor = await get("instructor", "/dashboard-stats");
  assert.equal(instructor.body.totalRevenue, 0);
  assert.equal(instructor.body.instructor.myUpcomingSessionsCount, 1);

  const admin = await get("admin", "/dashboard-stats");
  assert.equal(admin.body.totalRevenue, 42500 * 3);
  assert.equal(admin.body.recentEnrollmentsList.length, 3);
});

test("GET /api/tenants/:id requires membership", async () => {
  const outsider = await fetch(`${baseUrl}/api/tenants/${s.tenantId}`, { headers: s.as("outsider") });
  assert.equal(outsider.status, 403);
  const student = await fetch(`${baseUrl}/api/tenants/${s.tenantId}`, { headers: s.as("studentA") });
  assert.equal(student.status, 200);
});

test("saved page blocks are admin-only", async () => {
  assert.equal((await get("studentA", "/saved-blocks")).status, 403);
  assert.equal((await get("outsider", "/saved-blocks")).status, 403);
  const post = await fetch(`${baseUrl}/api/tenants/${s.tenantId}/saved-blocks`, {
    method: "POST", headers: s.as("outsider"), body: JSON.stringify({ name: "x", section: {} }),
  });
  assert.equal(post.status, 403);
  assert.equal((await get("admin", "/saved-blocks")).status, 200);
});
