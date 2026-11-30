// TODAY-1 and SETUP-1: the office work queue and the first-run checklist.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-today";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { db } from "../db";
import { enrollments, packageComponents, packages, scheduleSessions, studentCharges, tenantPaymentSettings, tenants } from "@shared/schema";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let paidLoc1: number;
let paidLoc2: number;
let chargeId: number;
let drivingEnrollment: number;
let todaySession: number;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("today");
  const base = { tenantId: s.tenantId, packageId: s.packageId, priceSnapshotCents: 42500, amountPaid: 42500 };
  const [a] = await db.insert(enrollments).values({ ...base, status: "awaiting_approval", locationId: s.loc1, firstName: "Paid", lastName: "Plano", email: `paid1.${s.tenantId}@access-test.local` } as any).returning();
  const [b] = await db.insert(enrollments).values({ ...base, status: "awaiting_approval", locationId: s.loc2, firstName: "Paid", lastName: "Frisco", email: `paid2.${s.tenantId}@access-test.local` } as any).returning();
  await db.insert(enrollments).values({ ...base, status: "pending_payment", locationId: s.loc1, firstName: "Not", lastName: "Paid", email: `unpaid.${s.tenantId}@access-test.local` } as any);
  paidLoc1 = a.id; paidLoc2 = b.id;

  const [c] = await db.insert(studentCharges).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "NO_SHOW", amountCents: 5000 } as any).returning();
  chargeId = c.id;

  // A driving program with hours left and nothing booked.
  const [drive] = await db.insert(packages).values({ tenantId: s.tenantId, name: "Adult driving", price: 30000, classroomHoursRequired: 0, driveHoursRequired: 6, active: true, locationScopeMode: "ALL_LOCATIONS" } as any).returning();
  await db.insert(packageComponents).values({ tenantId: s.tenantId, packageId: drive.id, type: "BTW_PRACTICE", hours: 6 } as any);
  const [d] = await db.insert(enrollments).values({ ...base, packageId: drive.id, status: "confirmed", locationId: s.loc1, firstName: "Dee", lastName: "Driver", email: `dee.${s.tenantId}@access-test.local` } as any).returning();
  drivingEnrollment = d.id;

  const soon = new Date(Date.now() + 60_000);
  const [t] = await db.insert(scheduleSessions).values({ tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "BTW_PRACTICE", capacity: 1, startAt: soon, endAt: new Date(soon.getTime() + 3600_000) } as any).returning();
  todaySession = t.id;
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function today(who: FixtureUser, qs = "") {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}/today${qs}`, { headers: s.as(who) });
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
}

test("paid enrollments waiting for approval come first, oldest first; unpaid ones do not", async () => {
  const { body } = await today("admin");
  const ids = body.approvals.map((a: any) => a.enrollmentId);
  assert.deepEqual(ids, [paidLoc1, paidLoc2]);
  assert.match(body.approvals[0].studentKey, /^(student:|email:)/);
});

test("no-show fees, students needing a lesson and today's sessions are listed", async () => {
  const { body } = await today("admin");
  assert.deepEqual(body.noShowFees.map((f: any) => f.chargeId), [chargeId]);
  const need = body.needsLesson.find((n: any) => n.enrollmentId === drivingEnrollment);
  assert.equal(need?.hoursLeft, 6);
  // If the test runs just before local midnight, the session falls on tomorrow.
  if (body.sessions.length) assert.ok(body.sessions.some((x: any) => x.id === todaySession));
});

test("the header location filter and staff scope narrow the queue", async () => {
  const frisco = await today("admin", `?locationId=${s.loc2}`);
  assert.deepEqual(frisco.body.approvals.map((a: any) => a.enrollmentId), [paidLoc2]);
  const scoped = await today("officeLoc1");
  assert.deepEqual(scoped.body.approvals.map((a: any) => a.enrollmentId), [paidLoc1]);
  assert.equal((await today("officeLoc1", `?locationId=${s.loc2}`)).status, 403);
  assert.equal((await today("instructor")).status, 403);
  assert.equal((await today("studentA")).status, 403);
});

test("setup checklist: what is missing until the school can take bookings", async () => {
  let steps = Object.fromEntries((await today("admin")).body.setup.map((x: any) => [x.key, x.done]));
  assert.deepEqual(steps, { locations: true, instructors: false, vehicles: true, programs: true, classGroups: true, payments: false });
  await db.insert(tenantPaymentSettings).values({ tenantId: s.tenantId, cashEnabled: true } as any);
  steps = Object.fromEntries((await today("admin")).body.setup.map((x: any) => [x.key, x.done]));
  assert.equal(steps.payments, true);

  const [empty] = await db.insert(tenants).values({ name: "Empty", slug: `empty-${Date.now()}` }).returning();
  try {
    const { setupSteps } = await import("../today");
    const fresh = await setupSteps(empty.id);
    assert.ok(fresh.every((x) => x.key === "classGroups" ? x.done : !x.done), "a new school has everything left to do");
    assert.ok(fresh.every((x) => x.href.startsWith("/admin/")));
  } finally {
    const { eq } = await import("drizzle-orm");
    await db.delete(tenants).where(eq(tenants.id, empty.id));
  }
});
