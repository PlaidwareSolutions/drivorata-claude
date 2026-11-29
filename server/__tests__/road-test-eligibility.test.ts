// STU-3: road test eligibility through the API, and the booking gate.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-stu3";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { auditEvents, bookings, enrollments, instructorAvailability, packageComponents, tenantMembers } from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
const roadTest = (who: FixtureUser = "admin", extra: Record<string, unknown> = {}) =>
  call(who, "POST", `/enrollments/${s.enrollmentA}/btw-sessions`, {
    componentType: "ROAD_TEST", instructorId: s.user.instructor, locationId: s.loc1,
    startAt: "2031-04-07T10:00:00-05:00", endAt: "2031-04-07T11:00:00-05:00", ...extra,
  });

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("stu3");
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: s.packageId, type: "IN_CLASS", hours: 1 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "ROAD_TEST", hours: 1 },
  ] as any);
  // Classroom done (the fixture's booking A), a 17-year-old.
  await db.update(bookings).set({ status: "ATTENDED", componentType: "IN_CLASS" } as any).where(eq(bookings.id, s.bookingA));
  await db.update(enrollments).set({ dateOfBirth: daysAgo(17 * 366) } as any).where(eq(enrollments.id, s.enrollmentA));
  await db.insert(instructorAvailability).values({
    tenantId: s.tenantId, instructorId: s.user.instructor, locationId: s.loc1, dayOfWeek: 1, startTime: "08:00", endTime: "18:00", type: "BOTH",
  } as any);
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("permit 150 of 180 days and a $50 fee: not eligible, eligible from a date, owes $50; booking refused until fixed", async () => {
  const saved = await call("admin", "PATCH", `/students/${s.user.studentA}/permit`, { permitIssuedAt: daysAgo(150) });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.storedOn, "membership");
  await storage.createCharge({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "NO_SHOW", amountCents: 5000, description: "t" });

  const e = await call("admin", "GET", `/enrollments/${s.enrollmentA}/road-test-eligibility`);
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.eligible, false);
  assert.equal(e.body.amountOwedCents, 5000);
  assert.equal(e.body.eligibleFrom, new Date(Date.parse(daysAgo(150)) + 180 * 86400_000).toISOString().slice(0, 10));
  assert.deepEqual(e.body.outstanding.map((r: any) => r.code).sort(), ["NO_MONEY_OWED", "PERMIT_HELD"]);
  assert.ok(e.body.completed.some((r: any) => r.code === "CLASSROOM_HOURS"));

  // Fees block every booking; with that off, the road test rule still refuses.
  assert.equal((await roadTest()).status, 402);
  await call("admin", "PATCH", "", { feesBlockBooking: false });
  const refused = await roadTest();
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.code, "NOT_ELIGIBLE_FOR_ROAD_TEST");
  assert.equal(refused.body.canOverride, true);
  assert.match(refused.body.message, /permit held 180 days/);

  // The driving calendar says the same.
  const check = await call("admin", "POST", "/scheduling/check", {
    locationId: s.loc1, instructorId: s.user.instructor, enrollmentId: s.enrollmentA, componentType: "ROAD_TEST",
    startAt: "2031-04-07T12:00:00-05:00", endAt: "2031-04-07T13:00:00-05:00",
  });
  assert.ok(check.body.problems.some((p: any) => p.code === "ROAD_TEST_NOT_ELIGIBLE"), JSON.stringify(check.body.problems));

  // Fix both: an older permit date, and the fee waived.
  await call("admin", "PATCH", `/students/${s.user.studentA}/permit`, { permitIssuedAt: daysAgo(200) });
  const [fee] = await storage.listCharges(s.tenantId, { enrollmentIds: [s.enrollmentA], status: "OWED" });
  await call("admin", "POST", `/charges/${fee.id}/waive`, { note: "ok" });
  await call("admin", "PATCH", "", { feesBlockBooking: true });
  const now = await call("admin", "GET", `/enrollments/${s.enrollmentA}/road-test-eligibility`);
  assert.equal(now.body.eligible, true, JSON.stringify(now.body.outstanding));
  const booked = await roadTest();
  assert.equal(booked.status, 200, JSON.stringify(booked.body));
});

test("admins can book anyway with a note, which is audited", async () => {
  await db.update(tenantMembers).set({ permitIssuedAt: daysAgo(10) } as any)
    .where(and(eq(tenantMembers.tenantId, s.tenantId), eq(tenantMembers.userId, s.user.studentA)));
  const r = await roadTest("admin", { startAt: "2031-04-07T14:00:00-05:00", endAt: "2031-04-07T15:00:00-05:00", eligibilityOverride: "DPS confirmed the permit date" });
  // ROAD_TEST hours: 1 required, 1 already booked above, so the override gets past eligibility and stops on hours.
  assert.notEqual(r.body?.code, "NOT_ELIGIBLE_FOR_ROAD_TEST", JSON.stringify(r.body));
  const audit = await db.select().from(auditEvents)
    .where(and(eq(auditEvents.tenantId, s.tenantId), eq(auditEvents.action, "road_test_eligibility_override")));
  assert.equal(audit.length, 1);
  assert.equal((audit[0].details as any).note, "DPS confirmed the permit date");
});

test("who can see it; permit for a guest; rules are settings", async () => {
  const mine = await call("studentA", "GET", `/enrollments/${s.enrollmentA}/road-test-eligibility`);
  assert.equal(mine.status, 200);
  assert.equal((await call("parentA", "GET", `/enrollments/${s.enrollmentA}/road-test-eligibility`)).status, 200);
  assert.equal((await call("studentB", "GET", `/enrollments/${s.enrollmentA}/road-test-eligibility`)).status, 404);
  assert.equal((await call("officeLoc1", "GET", `/enrollments/${s.enrollmentLoc2}/road-test-eligibility`)).status, 404);
  await storage.createCharge({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "MANUAL", amountCents: 700, description: "x" });
  assert.equal((await call("instructor", "GET", `/enrollments/${s.enrollmentA}/road-test-eligibility`)).body.amountOwedCents, 0);

  const detail = await call("admin", "GET", `/students/${s.user.studentA}/detail`);
  assert.equal(detail.body.licence.permitIssuedAt, daysAgo(10));
  assert.equal(detail.body.roadTest[s.enrollmentA].eligible, false);

  const [guest] = await db.insert(enrollments).values({
    tenantId: s.tenantId, packageId: s.packageId, locationId: s.loc1, status: "confirmed", firstName: "Gus", lastName: "Guest", email: `gus-${s.tenantId}@x.test`,
  } as any).returning();
  const g = await call("admin", "PATCH", `/students/${encodeURIComponent(`email:gus-${s.tenantId}@x.test`)}/permit`, { permitIssuedAt: "05/01/2026" });
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(g.body.storedOn, "enrollments");
  assert.equal((await storage.getEnrollmentById(guest.id, s.tenantId))!.permitIssuedAt, "2026-05-01");
  assert.equal((await call("admin", "PATCH", `/students/${s.user.studentA}/permit`, { permitIssuedAt: "2999-01-01" })).status, 400);
  assert.equal((await call("office", "PATCH", `/students/${s.user.studentA}/permit`, { permitIssuedAt: "nope" })).status, 400);
  assert.equal((await call("studentA", "PATCH", `/students/${s.user.studentA}/permit`, { permitIssuedAt: "2026-01-01" })).status, 403);

  assert.equal((await call("admin", "PATCH", "", { roadTestRules: { permitDays: 3 } })).status, 400);
  assert.equal((await call("admin", "PATCH", "", { roadTestRules: { permitDaysUnder18: 0, blockOnOwed: false } })).status, 200);
  const loose = await call("admin", "GET", `/enrollments/${s.enrollmentA}/road-test-eligibility`);
  assert.equal(loose.body.eligible, true, JSON.stringify(loose.body.outstanding));
  assert.equal(loose.body.rules.minAge, 16, "unchanged rules keep the defaults");
  await call("admin", "PATCH", "", { roadTestRules: { enforce: false } });
  assert.equal(loose.body.rules.permitDaysUnder18, 0);
});
