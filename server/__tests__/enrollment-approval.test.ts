// FIX-6: optional office approval after payment.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fix6";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { enrollments, payments, tenants, creditLedger } from "@shared/schema";
import { storage } from "../storage";
import { activateEnrollment } from "../payments/activation-service";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("fix6");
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

async function setApproval(on: boolean) {
  await db.update(tenants).set({ requireEnrollmentApproval: on }).where(eq(tenants.id, s.tenantId));
}

/** A checkout the provider has just paid: pending enrollment + COMPLETED payment, then activation. */
async function paidEnrollment(provider: "STRIPE" | "CASH" = "STRIPE") {
  const [e] = await db.insert(enrollments).values({
    tenantId: s.tenantId, packageId: s.packageId, locationId: s.loc1, status: "pending_payment",
    firstName: "Ann", lastName: "A", email: `${s.user.studentA}@access-test.local`,
    priceSnapshotCents: 42500, amountPaid: 0,
    packageSnapshotJson: { name: "Teen", classroomHoursRequired: 4, driveHoursRequired: 6 },
  }).returning();
  const [p] = await db.insert(payments).values({
    tenantId: s.tenantId, enrollmentId: e.id, provider, status: "COMPLETED", amountCents: 42500, completedAt: new Date(),
  } as any).returning();
  const r = await activateEnrollment(e.id, p.id, { notifyCustomer: false, notifyAdmin: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  const [row] = await db.select().from(enrollments).where(eq(enrollments.id, e.id));
  return row;
}

test("with approval off, a paid enrollment is confirmed straight away (unchanged)", async () => {
  await setApproval(false);
  const e = await paidEnrollment();
  assert.equal(e.status, "confirmed");
  assert.equal(e.approvedAt, null);
});

test("with approval on, a paid enrollment waits: credits granted, booking blocked, listed for the office", async () => {
  await setApproval(true);
  const e = await paidEnrollment();
  assert.equal(e.status, "awaiting_approval");

  const credits = await db.select().from(creditLedger).where(and(eq(creditLedger.enrollmentId, e.id), eq(creditLedger.tenantId, s.tenantId)));
  assert.equal(credits.reduce((sum, c) => sum + (c.type === "DRIVE" ? c.delta : 0), 0), 6, "drive credits granted");
  assert.equal(credits.reduce((sum, c) => sum + (c.type === "CLASSROOM" ? c.delta : 0), 0), 4, "classroom credits granted");

  const own = await call("studentA", "POST", "/bookings", { sessionId: s.sessionOther, enrollmentId: e.id });
  assert.equal(own.status, 400, JSON.stringify(own.body));
  assert.equal(own.body.code, "AWAITING_APPROVAL");

  const office = await call("admin", "POST", "/admin-bookings", { sessionId: s.sessionOther, enrollmentId: e.id });
  assert.equal(office.status, 400, JSON.stringify(office.body));
  assert.equal(office.body.code, "AWAITING_APPROVAL");

  const start = new Date(Date.now() + 21 * 86400000);
  const btw = await storage.createBtwSessionAtomic({
    tenantId: s.tenantId, enrollmentId: e.id, componentType: "BTW_PRACTICE", instructorId: s.user.instructor,
    locationId: s.loc1, vehicleId: null, startAt: start, endAt: new Date(start.getTime() + 3600000), notes: null,
  } as any);
  assert.equal(btw.ok, false);
  assert.match(btw.reason ?? "", /approval/);

  const counts = await call("admin", "GET", "/enrollments/attention-count");
  assert.equal(counts.status, 200);
  assert.ok(counts.body.awaitingApproval >= 1, JSON.stringify(counts.body));

  // A second webhook for the same payment changes nothing.
  const [p] = await db.select().from(payments).where(eq(payments.enrollmentId, e.id));
  const again = await activateEnrollment(e.id, p.id, { notifyCustomer: false, notifyAdmin: false });
  assert.equal(again.alreadyActive, true);
});

test("only admins approve; approving confirms once and unblocks booking", async () => {
  await setApproval(true);
  const e = await paidEnrollment();

  const denied = await call("instructor", "POST", `/enrollments/${e.id}/approve`);
  assert.equal(denied.status, 403);
  const student = await call("studentA", "POST", `/enrollments/${e.id}/approve`);
  assert.equal(student.status, 403);

  const ok = await call("office", "POST", `/enrollments/${e.id}/approve`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.enrollment.status, "confirmed");
  assert.ok(ok.body.enrollment.approvedAt);
  assert.equal(ok.body.enrollment.approvedByUserId, s.user.office);

  const twice = await call("admin", "POST", `/enrollments/${e.id}/approve`);
  assert.equal(twice.status, 200);
  assert.equal(twice.body.alreadyApproved, true);

  const booked = await call("studentA", "POST", "/bookings", { sessionId: s.sessionOther, enrollmentId: e.id });
  assert.ok(booked.status < 300, JSON.stringify(booked.body));
});

test("approving something not awaiting approval is refused", async () => {
  const r = await call("admin", "POST", `/enrollments/${s.enrollmentB}/approve`);
  assert.equal(r.status, 400);
  const missing = await call("admin", "POST", `/enrollments/999999999/approve`);
  assert.equal(missing.status, 404);
});

test("cash the office confirmed needs no second approval", async () => {
  await setApproval(true);
  const e = await paidEnrollment("CASH");
  assert.equal(e.status, "confirmed");
  await setApproval(false);
});
