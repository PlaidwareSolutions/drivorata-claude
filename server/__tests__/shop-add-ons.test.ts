// SHOP-1: a student buys more hours for the enrollment they already have.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-shop1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../db";
import {
  enrollmentAddOns, enrollments, packageComponents, packageUpsellDependencies, packages, payments,
  sessionChangeEmails as emails,
} from "@shared/schema";
import { storage } from "../storage";
import { completeProviderPayment } from "../payments/complete-payment";
import { shopCheckout } from "../shop/add-ons";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let addOnPkg: number;
let otherAddOn: number;
const started: Array<{ provider: string; amountCents: number; successUrl: string; metadata: Record<string, string> }> = [];

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}
async function pub(method: string, path: string, body?: unknown, token?: string) {
  const slug = (await storage.getTenant(s.tenantId))!.slug;
  const res = await fetch(`${baseUrl}/api/public/tenant/${slug}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-student-token": token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}
const practice = async (enrollmentId: number) =>
  (await storage.getOutstandingComponents(enrollmentId, s.tenantId)).components.find((c) => c.type === "BTW_PRACTICE");

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("shop1");
  // The package's practice component has no hours left to book.
  await db.insert(packageComponents).values({ tenantId: s.tenantId, packageId: s.packageId, type: "BTW_PRACTICE", hours: 0 } as any);
  const [p] = await db.insert(packages).values({
    tenantId: s.tenantId, name: "2 more driving hours", price: 9000, driveHoursRequired: 2, classroomHoursRequired: 0,
    active: true, availableAsUpsell: true, sellableStandalone: false, locationScopeMode: "ALL_LOCATIONS",
  } as any).returning();
  addOnPkg = p.id;
  await db.insert(packageUpsellDependencies).values({ tenantId: s.tenantId, upsellPackageId: addOnPkg, parentPackageId: s.packageId } as any);
  // An add-on tied to some other package isn't offered here.
  const [other] = await db.insert(packages).values({
    tenantId: s.tenantId, name: "Adult", price: 30000, active: true, locationScopeMode: "ALL_LOCATIONS",
  } as any).returning();
  const [o] = await db.insert(packages).values({
    tenantId: s.tenantId, name: "Adult road test", price: 7500, active: true, availableAsUpsell: true, sellableStandalone: false,
    locationScopeMode: "ALL_LOCATIONS",
  } as any).returning();
  otherAddOn = o.id;
  await db.insert(packageComponents).values({ tenantId: s.tenantId, packageId: otherAddOn, type: "ROAD_TEST", hours: 1 } as any);
  await db.insert(packageUpsellDependencies).values({ tenantId: s.tenantId, upsellPackageId: otherAddOn, parentPackageId: other.id } as any);

  shopCheckout.processor = async () => ({ settings: {} as any, provider: "STRIPE" as any });
  shopCheckout.start = (async (provider: string, _settings: unknown, payment: { id: number }, opts: any) => {
    started.push({ provider, amountCents: opts.amountCents, successUrl: opts.successUrl, metadata: opts.metadata });
    return { redirectUrl: `https://checkout.example/pay/${payment.id}`, providerOrderId: `cs_test_${payment.id}` };
  }) as any;
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("a student with 0 practice hours left sees the add-on and a nudge", async () => {
  assert.equal((await practice(s.enrollmentA))?.remainingHours, 0);
  const list = await call("studentA", "GET", `/student/add-ons?enrollmentId=${s.enrollmentA}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.addOns.map((a: any) => a.packageId), [addOnPkg], "only add-ons tied to this package");
  assert.equal(list.body.addOns[0].priceCents, 9000);
  assert.deepEqual(list.body.addOns[0].components, [{ type: "BTW_PRACTICE", hours: 2 }]);

  const journeys = await call("studentA", "GET", "/student/journeys");
  assert.equal(journeys.status, 200);
  const mine = journeys.body.journeys.find((j: any) => j.enrollmentId === s.enrollmentA);
  assert.equal(mine?.suggestion?.packageId, addOnPkg, JSON.stringify(journeys.body));
});

test("students can't see or buy for someone else's enrollment", async () => {
  assert.equal((await call("studentB", "GET", `/student/add-ons?enrollmentId=${s.enrollmentA}`)).status, 404);
  assert.equal((await call("studentB", "POST", "/student/add-ons/checkout", { enrollmentId: s.enrollmentA, packageId: addOnPkg })).status, 404);
  const wrong = await call("studentA", "POST", "/student/add-ons/checkout", { enrollmentId: s.enrollmentA, packageId: otherAddOn });
  assert.equal(wrong.status, 404);
  assert.equal(wrong.body.code, "ADD_ON_NOT_AVAILABLE");
});

test("buying 2 hours online adds them to the same enrollment once paid", async () => {
  const drive0 = await storage.getCreditBalance(s.enrollmentA, "DRIVE");
  const enrollments0 = (await db.select().from(enrollments).where(eq(enrollments.tenantId, s.tenantId))).length;

  const co = await call("studentA", "POST", "/student/add-ons/checkout", { enrollmentId: s.enrollmentA, packageId: addOnPkg });
  assert.equal(co.status, 200, JSON.stringify(co.body));
  assert.match(co.body.redirectUrl, /^https:\/\/checkout\.example\/pay\//);
  assert.equal(started.at(-1)!.amountCents, 9000);
  assert.match(started.at(-1)!.successUrl, /\/admin\/my-bookings\?addOnPaid=1&ref=[A-Z0-9-]+$/);

  // Not paid yet: nothing changes.
  assert.equal((await practice(s.enrollmentA))?.remainingHours, 0);
  const [pay] = await db.select().from(payments).where(eq(payments.id, co.body.paymentId));
  assert.equal(pay.enrollmentId, null);
  assert.equal(pay.status, "PENDING");
  assert.deepEqual(pay.metadataJson, { kind: "add_on", addOnId: co.body.addOnId, enrollmentId: s.enrollmentA });

  const done = await completeProviderPayment(pay.id, { providerPaymentId: "pi_test_1" });
  assert.equal(done.completed, true);
  assert.deepEqual(done.enrollmentIds, [s.enrollmentA]);
  assert.equal((await practice(s.enrollmentA))?.remainingHours, 2, "2 hours left to book");
  assert.equal(await storage.getCreditBalance(s.enrollmentA, "DRIVE"), drive0 + 2);
  assert.equal((await db.select().from(enrollments).where(eq(enrollments.tenantId, s.tenantId))).length, enrollments0, "no new enrollment");

  // The webhook and the reconcile job both seeing it doesn't grant twice.
  assert.equal((await completeProviderPayment(pay.id, { providerPaymentId: "pi_test_1" })).alreadyCompleted, true);
  await db.update(payments).set({ status: "PENDING" }).where(eq(payments.id, pay.id));
  await completeProviderPayment(pay.id, { providerPaymentId: "pi_test_1" });
  assert.equal(await storage.getCreditBalance(s.enrollmentA, "DRIVE"), drive0 + 2, "applied once");

  const list = await call("studentA", "GET", `/student/add-ons?enrollmentId=${s.enrollmentA}`);
  assert.deepEqual(list.body.purchased.map((p: any) => p.packageName), ["2 more driving hours"]);
  const journeys = await call("studentA", "GET", "/student/journeys");
  const mine = journeys.body.journeys.find((j: any) => j.enrollmentId === s.enrollmentA);
  assert.equal(mine?.suggestion ?? null, null, "no nudge once there are hours to book");
});

test("an abandoned checkout leaves a PENDING add-on that grants nothing", async () => {
  const drive0 = await storage.getCreditBalance(s.enrollmentB, "DRIVE");
  const co = await call("studentB", "POST", "/student/add-ons/checkout", { enrollmentId: s.enrollmentB, packageId: addOnPkg });
  assert.equal(co.status, 200, JSON.stringify(co.body));
  const [row] = await db.select().from(enrollmentAddOns).where(eq(enrollmentAddOns.id, co.body.addOnId));
  assert.equal(row.status, "PENDING");
  assert.equal(await storage.getCreditBalance(s.enrollmentB, "DRIVE"), drive0);
});

test("no card processor: the student is told to buy at the office", async () => {
  const real = shopCheckout.processor;
  shopCheckout.processor = async () => null;
  try {
    const r = await call("studentA", "POST", "/student/add-ons/checkout", { enrollmentId: s.enrollmentA, packageId: addOnPkg });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "PAYMENT_PROVIDER_NOT_CONFIGURED");
  } finally {
    shopCheckout.processor = real;
  }
});

test("the office sells an add-on for cash at the desk", async () => {
  const drive0 = await storage.getCreditBalance(s.enrollmentB, "DRIVE");
  assert.equal((await call("instructor", "GET", `/enrollments/${s.enrollmentB}/add-ons`)).status, 403);
  assert.equal((await call("studentB", "POST", `/enrollments/${s.enrollmentB}/add-ons/record-cash`, { packageId: addOnPkg })).status, 403);
  // A location-scoped office manager can't sell at another location.
  assert.equal((await call("officeLoc1", "POST", `/enrollments/${s.enrollmentLoc2}/add-ons/record-cash`, { packageId: addOnPkg })).status, 404);

  const sold = await call("office", "POST", `/enrollments/${s.enrollmentB}/add-ons/record-cash`, { packageId: addOnPkg, receiverName: "Front desk" });
  assert.equal(sold.status, 201, JSON.stringify(sold.body));
  assert.equal(sold.body.amountCents, 9000);
  const [pay] = await db.select().from(payments).where(eq(payments.id, sold.body.paymentId));
  assert.equal(pay.provider, "CASH");
  assert.equal(pay.status, "COMPLETED");
  assert.equal(await storage.getCreditBalance(s.enrollmentB, "DRIVE"), drive0 + 2);
  assert.equal((await practice(s.enrollmentB))?.remainingHours, 2);
  const list = await call("office", "GET", `/enrollments/${s.enrollmentB}/add-ons`);
  assert.equal(list.body.purchased.length, 1);
});

test("cancelled enrollments can't buy more", async () => {
  await db.update(enrollments).set({ status: "cancelled" }).where(eq(enrollments.id, s.enrollmentLoc2));
  try {
    const r = await call("office", "POST", `/enrollments/${s.enrollmentLoc2}/add-ons/record-cash`, { packageId: addOnPkg });
    assert.equal(r.status, 404);
    assert.equal(r.body.code, "ADD_ON_NOT_AVAILABLE");
  } finally {
    await db.update(enrollments).set({ status: "confirmed" }).where(eq(enrollments.id, s.enrollmentLoc2));
  }
});

test("storefront: a signed-in student lists add-ons and starts checkout with its own return URLs", async () => {
  const email = `${s.user.studentA}@access-test.local`.toLowerCase();
  assert.equal((await pub("GET", `/student/add-ons?enrollmentId=${s.enrollmentA}`)).status, 401);
  assert.equal((await pub("POST", "/student/login-code", { email })).status, 200);
  const [sent] = (await db.select().from(emails).where(and(eq(emails.tenantId, s.tenantId), eq(emails.recipientEmail, email))).orderBy(desc(emails.id)))
    .filter((m) => /sign-in code/.test(m.subject));
  const code = /is (\d{6})/.exec(sent.body)![1];
  const token = (await pub("POST", "/student/session", { email, code })).body.token;

  const list = await pub("GET", `/student/add-ons?enrollmentId=${s.enrollmentA}`, undefined, token);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.addOns.map((a: any) => a.packageId), [addOnPkg]);
  assert.equal((await pub("GET", `/student/add-ons?enrollmentId=${s.enrollmentB}`, undefined, token)).status, 404);

  const bad = await pub("POST", "/student/add-ons/checkout", { enrollmentId: s.enrollmentA, packageId: addOnPkg, successUrl: "http://evil.example/x" }, token);
  assert.equal(bad.status, 400);
  const co = await pub("POST", "/student/add-ons/checkout", {
    enrollmentId: s.enrollmentA, packageId: addOnPkg, successUrl: "https://school.example/account?paid=1", cancelUrl: "https://school.example/account",
  }, token);
  assert.equal(co.status, 200, JSON.stringify(co.body));
  assert.ok(co.body.reference);
  assert.equal(started.at(-1)!.successUrl, `https://school.example/account?paid=1&ref=${co.body.reference}`);
  assert.equal(started.at(-1)!.metadata.kind, "add_on");
});
