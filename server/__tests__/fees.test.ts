// FEE-1: no-show and late-change fees, the booking block, and paying or
// waiving what's owed.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fee1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../db";
import { enrollments, payments, scheduleSessions, sessionChangeEmails as emails, studentCharges, tenants } from "@shared/schema";
import { storage } from "../storage";
import { completeProviderPayment } from "../payments/complete-payment";
import { isLateChange } from "../lib/fees";
import { shopCheckout } from "../shop/add-ons";
import { getCheckoutStatus } from "../payments/checkout-status";
import { familyFor } from "../family";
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
async function classroomAt(hoursFromNow: number, locationId = s.loc1) {
  const startAt = new Date(Date.now() + hoursFromNow * 3600_000);
  const [row] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId, instructorId: s.user.instructor, type: "CLASSROOM", capacity: 5,
    startAt, endAt: new Date(startAt.getTime() + 3600_000),
  } as any).returning();
  return row.id;
}
const charges = (enrollmentId: number) => db.select().from(studentCharges).where(eq(studentCharges.enrollmentId, enrollmentId));
const owedOf = (rows: Array<{ status: string; type: string }>, type: string) => rows.filter((c) => c.status === "OWED" && c.type === type);

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("fee1");
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("fees are school settings, validated", async () => {
  assert.equal((await call("admin", "PATCH", "", { noShowFeeCents: -1 })).status, 400);
  assert.equal((await call("admin", "PATCH", "", { lateChangeWindowHours: 1000 })).status, 400);
  assert.equal((await call("admin", "PATCH", "", { feesBlockBooking: "yes" })).status, 400);
  const ok = await call("admin", "PATCH", "", { noShowFeeCents: 4000, lateChangeFeeCents: 2500, lateChangeWindowHours: 24 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(isLateChange({ lateChangeWindowHours: 24, cancellationWindowHours: 48 }, new Date(Date.now() + 23 * 3600_000)), true);
  assert.equal(isLateChange({ lateChangeWindowHours: null, cancellationWindowHours: 48 }, new Date(Date.now() + 30 * 3600_000)), true);
  assert.equal(isLateChange({ lateChangeWindowHours: null, cancellationWindowHours: 24 }, new Date(Date.now() + 30 * 3600_000)), false);
});

test("a $40 no-show creates an OWED charge, emails the student, and blocks booking until waived", async () => {
  const drive0 = await storage.getCreditBalance(s.enrollmentA, "CLASSROOM");
  const marked = await call("instructor", "PATCH", `/bookings/${s.bookingA}/attendance`, { status: "NO_SHOW" });
  assert.equal(marked.status, 200, JSON.stringify(marked.body));
  assert.equal(marked.body.fee.amountCents, 4000);
  // Marking it again doesn't charge twice.
  await call("instructor", "PATCH", `/bookings/${s.bookingA}/attendance`, { status: "NO_SHOW" });
  assert.equal(owedOf(await charges(s.enrollmentA), "NO_SHOW").length, 1);
  assert.equal(await storage.getCreditBalance(s.enrollmentA, "CLASSROOM"), drive0, "hours forfeited by default");

  await new Promise((r) => setTimeout(r, 200));
  const mail = await db.select().from(emails).where(and(eq(emails.tenantId, s.tenantId), eq(emails.kind, "customer_charge_owed")));
  assert.ok(mail.some((m) => /no-show fee/.test(m.body ?? "") && /\$40/.test(m.body ?? "")), "fee email to the student");

  const sessionId = await classroomAt(72);
  const blocked = await call("studentA", "POST", "/bookings", { sessionId, enrollmentId: s.enrollmentA });
  assert.equal(blocked.status, 402);
  assert.equal(blocked.body.code, "FEES_OWED");
  assert.equal(blocked.body.amountOwedCents, 4000);
  assert.equal((await call("admin", "POST", "/admin-bookings", { sessionId, enrollmentId: s.enrollmentA })).status, 402);

  const mine = await call("studentA", "GET", "/student/charges");
  assert.equal(mine.body.owedCents, 4000);
  assert.equal(mine.body.charges[0].waivedBy, undefined, "staff fields hidden");
  const parent = await call("parentA", "GET", "/student/charges");
  assert.equal(parent.body.owedCents, 4000, "a parent sees their student's fees");
  assert.equal((await call("studentB", "GET", "/student/charges")).body.owedCents, 0);

  const detail = await call("admin", "GET", `/students/${s.user.studentA}/detail`);
  assert.equal(detail.body.balance.feesOwedCents, 4000);
  assert.equal(detail.body.charges.length, 1);
  const asInstructor = await call("instructor", "GET", `/students/${s.user.studentA}/detail`);
  assert.deepEqual(asInstructor.body.charges, []);

  const list = await call("admin", "GET", "/charges");
  const owedBefore = (await charges(s.enrollmentA)).filter((c) => c.status === "OWED").reduce((n, c) => n + c.amountCents, 0);
  assert.equal(list.body.owedCents, owedBefore);
  assert.ok(owedBefore >= 4000);
  assert.equal(list.body.charges[0].studentName, "Ann A");
  assert.equal((await call("instructor", "GET", "/charges")).status, 403);

  const chargeId = list.body.charges[0].id;
  assert.equal((await call("admin", "POST", `/charges/${chargeId}/waive`, {})).status, 400, "needs a note");
  assert.equal((await call("studentA", "POST", `/charges/${chargeId}/waive`, { note: "me" })).status, 403);
  const waived = await call("office", "POST", `/charges/${chargeId}/waive`, { note: "First time, family emergency" });
  assert.equal(waived.status, 200, JSON.stringify(waived.body));
  assert.equal(waived.body.status, "WAIVED");
  assert.equal((await call("office", "POST", `/charges/${chargeId}/waive`, { note: "again" })).status, 409);

  const booked = await call("studentA", "POST", "/bookings", { sessionId, enrollmentId: s.enrollmentA });
  assert.equal(booked.status, 201, JSON.stringify(booked.body));
});

test("when no-shows keep their hours, correcting attendance takes them back and waives the fee", async () => {
  await db.update(tenants).set({ noShowForfeitsHours: false } as any).where(eq(tenants.id, s.tenantId));
  const sessionId = await classroomAt(-3);
  const b = await storage.createBooking({ tenantId: s.tenantId, enrollmentId: s.enrollmentB, sessionId, userId: s.user.studentB, status: "BOOKED", creditType: "CLASSROOM", creditAmount: 1 } as any);
  const before = await storage.getCreditBalance(s.enrollmentB, "CLASSROOM");
  await call("admin", "PATCH", `/bookings/${b.id}/attendance`, { status: "NO_SHOW" });
  assert.equal(await storage.getCreditBalance(s.enrollmentB, "CLASSROOM"), before + 1);
  await call("admin", "PATCH", `/bookings/${b.id}/attendance`, { status: "NO_SHOW" });
  assert.equal(await storage.getCreditBalance(s.enrollmentB, "CLASSROOM"), before + 1, "given back once");
  await call("admin", "PATCH", `/bookings/${b.id}/attendance`, { status: "ATTENDED" });
  assert.equal(await storage.getCreditBalance(s.enrollmentB, "CLASSROOM"), before);
  const rows = (await charges(s.enrollmentB)).filter((c) => c.bookingId === b.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "WAIVED");
  assert.equal(rows[0].note, "Attendance corrected");
  await db.update(tenants).set({ noShowForfeitsHours: true } as any).where(eq(tenants.id, s.tenantId));

  // A cancelled booking can't be marked.
  const c = await storage.createBooking({ tenantId: s.tenantId, enrollmentId: s.enrollmentB, sessionId, userId: s.user.studentB, status: "CANCELLED", creditType: "CLASSROOM", creditAmount: 1 } as any);
  assert.equal((await call("admin", "PATCH", `/bookings/${c.id}/attendance`, { status: "NO_SHOW" })).status, 400);
});

test("late cancels: the student's are charged, the office's only when it says so", async () => {
  const late = await classroomAt(2);
  const early = await classroomAt(24 * 5);
  const book = async (sessionId: number, who: FixtureUser = "studentB") => {
    const r = await call(who, "POST", "/bookings", { sessionId, enrollmentId: s.enrollmentB });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.id as number;
  };
  const free = await call("studentB", "POST", `/bookings/${await book(early)}/cancel`, {});
  assert.equal(free.body.fee, null, "outside the window: no fee");

  const office = await call("office", "POST", `/bookings/${await book(late)}/cancel`, {});
  assert.equal(office.body.fee, null, "office cancel without chargeLateFee");

  const mine = await call("studentB", "POST", `/bookings/${await book(late)}/cancel`, {});
  assert.equal(mine.status, 200);
  assert.equal(mine.body.fee.type, "LATE_CANCEL");
  assert.equal(mine.body.fee.amountCents, 2500);

  // Blocked now; with the block switched off they can book.
  assert.equal((await call("studentB", "POST", "/bookings", { sessionId: early, enrollmentId: s.enrollmentB })).status, 402);
  await call("admin", "PATCH", "", { feesBlockBooking: false });
  const third = await book(early);
  await call("admin", "PATCH", "", { feesBlockBooking: true });

  const charged = await call("office", "POST", `/bookings/${third}/cancel`, { chargeLateFee: true });
  assert.equal(charged.body.fee, null, "not late, so no fee even when asked");
});

test("paying by card goes through complete-payment; cash at the office; scope", async () => {
  const owed = owedOf(await charges(s.enrollmentB), "LATE_CANCEL");
  assert.equal(owed.length, 1);

  // No card processor configured: the student is told to pay at the office.
  const start = await call("studentB", "POST", "/student/charges/checkout", { enrollmentId: s.enrollmentB });
  assert.equal(start.status, 400);
  assert.match(start.body.message, /office/);
  assert.equal((await call("studentA", "POST", "/student/charges/checkout", { enrollmentId: s.enrollmentB })).status, 404);

  // What the webhook does once the processor confirms the checkout.
  const [p] = await db.insert(payments).values({
    tenantId: s.tenantId, provider: "STRIPE", status: "PENDING", amountCents: 2500,
    metadataJson: { kind: "charges", chargeIds: [owed[0].id], enrollmentId: s.enrollmentB },
  } as any).returning();
  const r = await completeProviderPayment(p.id, { providerPaymentId: "pi_test" });
  assert.deepEqual(r.chargeIds, [owed[0].id]);
  assert.equal((await completeProviderPayment(p.id, { providerPaymentId: "pi_test" })).alreadyCompleted, true);
  const [paid] = (await charges(s.enrollmentB)).filter((c) => c.id === owed[0].id);
  assert.equal(paid.status, "PAID");
  assert.equal(paid.paymentId, p.id);
  assert.equal((await call("studentB", "GET", "/student/charges")).body.owedCents, 0);

  // Manual charge, paid in cash.
  assert.equal((await call("admin", "POST", `/enrollments/${s.enrollmentLoc2}/charges`, { amountCents: 0, description: "x" })).status, 400);
  const manual = await call("admin", "POST", `/enrollments/${s.enrollmentLoc2}/charges`, { amountCents: 1500, description: "Replacement certificate" });
  assert.equal(manual.status, 201, JSON.stringify(manual.body));
  assert.equal((await call("officeLoc1", "GET", `/enrollments/${s.enrollmentLoc2}/charges`)).status, 404, "other location");
  assert.equal((await call("officeLoc1", "POST", `/charges/${manual.body.id}/waive`, { note: "n" })).status, 404);
  assert.equal((await call("officeLoc1", "GET", "/charges")).body.charges.some((c: any) => c.id === manual.body.id), false);
  const cash = await call("office", "POST", `/enrollments/${s.enrollmentLoc2}/charges/record-cash`, { receiverName: "Front desk" });
  assert.equal(cash.status, 200, JSON.stringify(cash.body));
  assert.deepEqual(cash.body.chargeIds, [manual.body.id]);
  const [cashRow] = await db.select().from(payments).where(eq(payments.id, cash.body.paymentId));
  assert.equal(cashRow.provider, "CASH");
  assert.equal(cashRow.status, "COMPLETED");
  assert.equal(cashRow.amountCents, 1500);
  assert.equal((await call("office", "POST", `/enrollments/${s.enrollmentLoc2}/charges/record-cash`, {})).status, 400, "nothing owed");
});

test("the driving calendar check reports owed fees", async () => {
  await call("admin", "PATCH", `/bookings/${s.bookingA}/attendance`, { status: "ATTENDED" });
  await storage.createCharge({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "MANUAL", amountCents: 1000, description: "t" });
  const at = new Date(Date.now() + 10 * 24 * 3600_000);
  const c = await call("admin", "POST", "/scheduling/check", {
    locationId: s.loc1, instructorId: s.user.instructor, enrollmentId: s.enrollmentA, componentType: "BTW_PRACTICE",
    startAt: at.toISOString(), endAt: new Date(at.getTime() + 3600_000).toISOString(),
  });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.ok(c.body.problems.some((p: any) => p.code === "FEES_OWED"), JSON.stringify(c.body.problems));
});

test("storefront: a signed-in family lists fees and pays them by card", async () => {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, s.tenantId));
  const pub = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(`${baseUrl}/api/public/tenant/${t.slug}${path}`, {
      method, headers: { "content-type": "application/json", ...(token ? { "x-student-token": token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : null };
  };
  const manual = await call("admin", "POST", `/enrollments/${s.enrollmentA}/charges`, { amountCents: 4000, description: "Missed lesson" });
  assert.equal(manual.status, 201, JSON.stringify(manual.body));

  assert.equal((await pub("GET", "/student/charges")).status, 401);
  const email = `${s.user.studentA}@access-test.local`.toLowerCase();
  assert.equal((await pub("POST", "/student/login-code", { email })).status, 200);
  const [sent] = (await db.select().from(emails).where(and(eq(emails.tenantId, s.tenantId), eq(emails.recipientEmail, email))).orderBy(desc(emails.id)))
    .filter((m) => /sign-in code/.test(m.subject));
  const token = (await pub("POST", "/student/session", { email, code: /is (\d{6})/.exec(sent.body)![1] })).body.token;

  const list = await pub("GET", "/student/charges", undefined, token);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const owedBefore = (await charges(s.enrollmentA)).filter((c) => c.status === "OWED").reduce((n, c) => n + c.amountCents, 0);
  assert.equal(list.body.owedCents, owedBefore);
  assert.ok(owedBefore >= 4000);
  const row = list.body.charges.find((c: any) => c.id === manual.body.id);
  assert.equal(row.status, "OWED");
  assert.ok(!("note" in row) && !("createdBy" in row), "no office fields");
  assert.ok(!list.body.charges.some((c: any) => c.enrollmentId === s.enrollmentB), "only this family's fees");

  assert.equal((await pub("POST", "/student/charges/checkout", { enrollmentId: s.enrollmentB }, token)).status, 404);
  assert.equal((await pub("POST", "/student/charges/checkout", { enrollmentId: s.enrollmentA, successUrl: "http://evil.example/" }, token)).status, 400);

  const started: any[] = [];
  const saved = { ...shopCheckout };
  shopCheckout.processor = async () => ({ settings: {} as any, provider: "STRIPE" as any });
  shopCheckout.start = (async (_p: string, _s: unknown, payment: { id: number }, opts: any) => {
    started.push(opts);
    return { redirectUrl: `https://checkout.example/${payment.id}`, providerOrderId: `cs_${payment.id}` };
  }) as any;
  try {
    const co = await pub("POST", "/student/charges/checkout", {
      enrollmentId: s.enrollmentA, successUrl: "https://school.example/account/payments?paid=1", cancelUrl: "https://school.example/account/payments",
    }, token);
    assert.equal(co.status, 200, JSON.stringify(co.body));
    assert.equal(co.body.amountCents, owedBefore);
    assert.ok(co.body.reference);
    assert.equal(started[0].successUrl, `https://school.example/account/payments?paid=1&ref=${co.body.reference}`);

    // The webhook confirms it; the status by reference says paid and the fee is paid.
    await completeProviderPayment(co.body.paymentId, { providerPaymentId: "pi_store" });
    assert.equal((await getCheckoutStatus(s.tenantId, co.body.reference))!.state, "paid");
    const after = await pub("GET", "/student/charges", undefined, token);
    assert.equal(after.body.owedCents, 0);
    assert.equal(after.body.charges.find((c: any) => c.id === manual.body.id).status, "PAID");
    assert.equal((await pub("POST", "/student/charges/checkout", { enrollmentId: s.enrollmentA }, token)).body.code, "NOTHING_OWED");
  } finally {
    Object.assign(shopCheckout, saved);
  }
});

test("storefront: a family pays what's left of a program price by card", async () => {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, s.tenantId));
  const pub = async (method: string, path: string, body?: unknown, token?: string) => {
    const res = await fetch(`${baseUrl}/api/public/tenant/${t.slug}${path}`, {
      method, headers: { "content-type": "application/json", ...(token ? { "x-student-token": token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : null };
  };
  const email = `${s.user.studentA}@access-test.local`.toLowerCase();
  // Make sure something is owed on the program: raise its price by $100.
  const [e] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentA));
  await db.update(enrollments).set({ priceSnapshotCents: (e.priceSnapshotCents ?? 0) + 10000 } as any).where(eq(enrollments.id, s.enrollmentA));
  try {
    const child = (await familyFor(s.tenantId, email)).children.find((c) => c.enrollments.some((x) => x.id === s.enrollmentA))!;
    assert.ok(child.tuitionCents >= 10000);

    assert.equal((await pub("POST", "/student/login-code", { email })).status, 200);
    const [sent] = (await db.select().from(emails).where(and(eq(emails.tenantId, s.tenantId), eq(emails.recipientEmail, email))).orderBy(desc(emails.id)))
      .filter((m) => /sign-in code/.test(m.subject));
    const token = (await pub("POST", "/student/session", { email, code: /is (\d{6})/.exec(sent.body)![1] })).body.token;
    assert.equal((await pub("POST", "/student/balance/checkout", { enrollmentId: s.enrollmentB }, token)).status, 404);

    const saved = { ...shopCheckout };
    const started: any[] = [];
    shopCheckout.processor = async () => ({ settings: {} as any, provider: "STRIPE" as any });
    shopCheckout.start = (async (_p: string, _s: unknown, payment: { id: number }, opts: any) => {
      started.push(opts);
      return { redirectUrl: `https://checkout.example/${payment.id}`, providerOrderId: `cs_${payment.id}` };
    }) as any;
    try {
      const co = await pub("POST", "/student/balance/checkout", { enrollmentId: s.enrollmentA, successUrl: "https://school.example/account/payments" }, token);
      assert.equal(co.status, 200, JSON.stringify(co.body));
      assert.equal(co.body.amountCents, child.tuitionCents);
      assert.match(started[0].successUrl, /ref=/);
      const [p] = await db.select().from(payments).where(eq(payments.id, co.body.paymentId));
      assert.equal(p.enrollmentId, s.enrollmentA);

      // Confirmed by the processor: nothing re-activates, and nothing is left to pay.
      const r = await completeProviderPayment(co.body.paymentId, { providerPaymentId: "pi_bal" });
      assert.equal(r.completed, true);
      const [after] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentA));
      assert.equal(after.status, e.status);
      const again = (await familyFor(s.tenantId, email)).children.find((c) => c.enrollments.some((x) => x.id === s.enrollmentA))!;
      assert.equal(again.tuitionCents, 0);
      assert.equal((await pub("POST", "/student/balance/checkout", { enrollmentId: s.enrollmentA }, token)).body.code, "NOTHING_OWED");
    } finally {
      Object.assign(shopCheckout, saved);
    }
  } finally {
    await db.update(enrollments).set({ priceSnapshotCents: e.priceSnapshotCents } as any).where(eq(enrollments.id, s.enrollmentA));
  }
});

test("the office takes cash toward a program balance, partly or in full", async () => {
  const email = `${s.user.studentA}@access-test.local`.toLowerCase();
  const tuition = async () => (await familyFor(s.tenantId, email)).children.find((c) => c.enrollments.some((x) => x.id === s.enrollmentA))!.tuitionCents;
  const [e] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentA));
  // Earlier tests may have overpaid this program, so raise the price well past that.
  await db.update(enrollments).set({ priceSnapshotCents: (e.priceSnapshotCents ?? 0) + 50000 } as any).where(eq(enrollments.id, s.enrollmentA));
  try {
    const owed = await tuition();
    assert.ok(owed > 2000, `owed ${owed}`);
    const path = `/enrollments/${s.enrollmentA}/balance/record-cash`;
    assert.equal((await call("instructor", "POST", path, { amountCents: 1000 })).status, 403, "office only");
    assert.equal((await call("office", "POST", path, { amountCents: 0 })).status, 400);
    assert.equal((await call("office", "POST", path, { amountCents: owed + 1 })).status, 400, "not more than owed");

    const part = await call("office", "POST", path, { amountCents: 2000, receiverName: "Front desk" });
    assert.equal(part.status, 200, JSON.stringify(part.body));
    assert.equal(part.body.owedCents, owed - 2000);
    const [p] = await db.select().from(payments).where(eq(payments.id, part.body.paymentId));
    assert.equal(p.provider, "CASH");
    assert.equal(p.status, "COMPLETED");
    assert.equal(p.enrollmentId, s.enrollmentA);
    assert.equal(await tuition(), owed - 2000);

    const rest = await call("office", "POST", path, { amountCents: owed - 2000 });
    assert.equal(rest.status, 200, JSON.stringify(rest.body));
    assert.equal(await tuition(), 0);
    assert.equal((await call("office", "POST", path, { amountCents: 100 })).status, 400, "nothing owed now");
  } finally {
    await db.update(enrollments).set({ priceSnapshotCents: e.priceSnapshotCents } as any).where(eq(enrollments.id, s.enrollmentA));
  }
});
