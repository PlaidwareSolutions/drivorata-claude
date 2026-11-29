// MOD-3: enrollment stage and payment state, kept in step with the legacy
// status by the enrollments_derive_state trigger on every write path.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-mod3";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import path from "path";
import type { Server } from "http";
import { eq, inArray, sql } from "drizzle-orm";
import { db, pool } from "../db";
import { users, tenants, tenantMembers, packages, tenantPaymentSettings, carts, cartItems, payments, enrollments } from "@shared/schema";
import { deriveEnrollmentState, type EnrollmentStatus } from "@shared/enrollment-state";
import { storage } from "../storage";
import { startServer } from "./fixtures/school-fixture";

const STATUSES: EnrollmentStatus[] = ["pending", "pending_payment", "awaiting_approval", "confirmed", "active", "in_progress", "completed", "cancelled", "expired", "refunded"];

let server: Server;
let baseUrl: string;
let tenantId: number;
let tenantSlug: string;
let adminUserId: string;
let packageId: number;
const ts = Date.now();
const createdUserIds: string[] = [];
const adminHeaders = () => ({ "Content-Type": "application/json", "x-test-user-id": adminUserId, "x-test-user-email": `${adminUserId}@mod3-test.local` });

before(async () => {
  ({ server, baseUrl } = await startServer());
  tenantSlug = `mod3-${ts}`;
  const [t] = await db.insert(tenants).values({ name: `MOD3 ${ts}`, slug: tenantSlug }).returning();
  tenantId = t.id;
  await db.insert(tenantPaymentSettings).values({ tenantId, cashEnabled: true } as any);
  adminUserId = `mod3-admin-${ts}`;
  await db.insert(users).values({ id: adminUserId, email: `${adminUserId}@mod3-test.local`, firstName: "M", lastName: "Admin" });
  createdUserIds.push(adminUserId);
  await db.insert(tenantMembers).values({ tenantId, userId: adminUserId, role: "tenant_admin", status: "ACTIVE", active: true });
  const [p] = await db.insert(packages).values({
    tenantId, name: "Teen Driver Ed", price: 37500, classroomHoursRequired: 0, driveHoursRequired: 0,
    active: true, kind: "SIMPLE", locationScopeMode: "ALL_LOCATIONS",
  } as any).returning();
  packageId = p.id;
});

after(async () => {
  try {
    const made = await db.select({ userId: enrollments.userId }).from(enrollments).where(eq(enrollments.tenantId, tenantId));
    for (const m of made) if (m.userId && !createdUserIds.includes(m.userId)) createdUserIds.push(m.userId);
    const cartIds = (await db.select({ id: carts.id }).from(carts).where(eq(carts.tenantId, tenantId))).map((c) => c.id);
    await db.delete(payments).where(eq(payments.tenantId, tenantId));
    if (cartIds.length) {
      await db.delete(cartItems).where(inArray(cartItems.cartId, cartIds));
      await db.delete(carts).where(inArray(carts.id, cartIds));
    }
    await db.delete(enrollments).where(eq(enrollments.tenantId, tenantId));
    await db.delete(tenants).where(eq(tenants.id, tenantId));
    if (createdUserIds.length) await db.delete(users).where(inArray(users.id, createdUserIds));
  } catch (e) {
    console.error("teardown error:", e);
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const newEnrollment = (status: EnrollmentStatus, n: number | string) => storage.createEnrollment({
  tenantId, packageId, status, firstName: "S", lastName: String(n), email: `s${n}.${ts}@mod3-test.local`,
} as any);
const stateOf = async (id: number) => {
  const [e] = await db.select({ stage: enrollments.stage, paymentState: enrollments.paymentState }).from(enrollments).where(eq(enrollments.id, id));
  return e;
};

test("the mapping matches the requirements table", () => {
  assert.deepEqual(deriveEnrollmentState("pending"), { stage: "applied", paymentState: "unpaid" });
  assert.deepEqual(deriveEnrollmentState("awaiting_approval"), { stage: "applied", paymentState: "paid" });
  assert.deepEqual(deriveEnrollmentState("active"), { stage: "approved", paymentState: "paid" });
  assert.deepEqual(deriveEnrollmentState("cancelled", "paid"), { stage: "cancelled", paymentState: "paid" });
  assert.deepEqual(deriveEnrollmentState("refunded"), { stage: "cancelled", paymentState: "refunded" });
  assert.deepEqual(deriveEnrollmentState("expired"), { stage: "cancelled", paymentState: "expired" });
});

test("the database agrees with the shared mapping for every insert and every status change", async () => {
  for (const s of STATUSES) {
    const e = await newEnrollment(s, `ins-${s}`);
    assert.deepEqual({ stage: e.stage, paymentState: e.paymentState }, deriveEnrollmentState(s), `insert ${s}`);
  }
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      if (from === to) continue;
      const e = await newEnrollment(from, `${from}-${to}`);
      const updated = await storage.updateEnrollment(e.id, tenantId, { status: to });
      const want = deriveEnrollmentState(to, deriveEnrollmentState(from).paymentState);
      assert.deepEqual({ stage: updated.stage, paymentState: updated.paymentState }, want, `${from} -> ${to}`);
    }
  }
});

test("other updates and direct writes cannot move stage or payment state", async () => {
  const e = await newEnrollment("refunded", "guard");
  await storage.updateEnrollment(e.id, tenantId, { notes: "called the family" });
  assert.deepEqual(await stateOf(e.id), { stage: "cancelled", paymentState: "refunded" });
  await db.update(enrollments).set({ stage: "approved", paymentState: "paid" }).where(eq(enrollments.id, e.id));
  assert.deepEqual(await stateOf(e.id), { stage: "cancelled", paymentState: "refunded" }, "a refunded enrollment never reads as active");
  await db.execute(sql`UPDATE enrollments SET status = 'confirmed' WHERE id = ${e.id}`);
  assert.deepEqual(await stateOf(e.id), { stage: "approved", paymentState: "paid" }, "raw SQL status writes are covered too");
});

test("cash checkout, confirmation, cancel and completion keep the fields in step", async () => {
  const cart = await (await fetch(`${baseUrl}/api/public/tenant/${tenantSlug}/cart`, { method: "POST" })).json();
  await fetch(`${baseUrl}/api/public/cart/${cart.id}/items`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ packageId }) });
  const res = await fetch(`${baseUrl}/api/public/tenant/${tenantSlug}/cart-checkout/start`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "CASH", cartId: cart.id, student: { firstName: "Cash", lastName: "Flow", email: `cash.${ts}@mod3-test.local` } }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const { paymentId } = await res.json();
  const confirm = await fetch(`${baseUrl}/api/tenants/${tenantId}/payments/${paymentId}/confirm-cash`, { method: "POST", headers: adminHeaders(), body: "{}" });
  assert.equal(confirm.status, 200, await confirm.clone().text());
  const [enr] = await db.select().from(enrollments).where(eq(enrollments.cartId, cart.id));
  assert.equal(enr.paymentState, "paid");
  assert.deepEqual({ stage: enr.stage, paymentState: enr.paymentState }, deriveEnrollmentState(enr.status as EnrollmentStatus));

  await storage.updateEnrollment(enr.id, tenantId, { status: "in_progress" });
  await storage.updateEnrollment(enr.id, tenantId, { status: "completed" });
  assert.deepEqual(await stateOf(enr.id), { stage: "completed", paymentState: "paid" });
  await storage.updateEnrollment(enr.id, tenantId, { status: "cancelled" });
  assert.deepEqual(await stateOf(enr.id), { stage: "cancelled", paymentState: "paid" }, "cancel without refund stays paid");
  await storage.updateEnrollment(enr.id, tenantId, { status: "refunded" });
  assert.deepEqual(await stateOf(enr.id), { stage: "cancelled", paymentState: "refunded" });
});

test("every row in the database agrees with its status", async () => {
  const rows = await db.select({ status: enrollments.status, stage: enrollments.stage, paymentState: enrollments.paymentState }).from(enrollments);
  for (const r of rows) {
    const want = deriveEnrollmentState(r.status as EnrollmentStatus, r.paymentState);
    assert.equal(r.stage, want.stage);
    if (r.status !== "cancelled") assert.equal(r.paymentState, want.paymentState, `status ${r.status}`);
  }
});

test("back-fill: stage and payment state from status; a cancelled enrollment is paid only with a completed payment", async () => {
  const file = readFileSync(path.join(process.cwd(), "migrations/0020_enrollment_stage.sql"), "utf8");
  const update = file.split("--> statement-breakpoint").map((s) => s.trim()).find((s) => s.startsWith("UPDATE \"enrollments\""));
  assert.ok(update);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`CREATE TEMP TABLE enrollments (LIKE public.enrollments INCLUDING DEFAULTS) ON COMMIT DROP`);
    await client.query(`CREATE TEMP TABLE payments (LIKE public.payments INCLUDING DEFAULTS) ON COMMIT DROP`);
    const ins = `INSERT INTO enrollments (id, tenant_id, package_id, status, first_name, last_name, email, cart_id) VALUES ($1, 1, 1, $2, 'a', 'b', 'c', $3)`;
    let id = 0;
    for (const s of STATUSES) await client.query(ins, [++id, s, null]);
    await client.query(ins, [101, "cancelled", null]);
    await client.query(ins, [102, "cancelled", "cart-x"]);
    await client.query(ins, [103, "cancelled", "cart-y"]);
    await client.query(`INSERT INTO payments (id, tenant_id, enrollment_id, provider, status, amount_cents) VALUES (1, 1, 101, 'CASH', 'COMPLETED', 100)`);
    await client.query(`INSERT INTO payments (id, tenant_id, cart_id, provider, status, amount_cents) VALUES (2, 1, 'cart-x', 'CASH', 'COMPLETED', 100)`);
    await client.query(`INSERT INTO payments (id, tenant_id, cart_id, provider, status, amount_cents) VALUES (3, 1, 'cart-y', 'CASH', 'PENDING', 100)`);
    await client.query(update!);
    const rows = (await client.query(`SELECT id, status, stage, payment_state FROM enrollments ORDER BY id`)).rows;
    for (const r of rows.filter((r) => r.id < 100)) {
      const want = deriveEnrollmentState(r.status, "unpaid");
      assert.deepEqual({ stage: r.stage, paymentState: r.payment_state }, want, r.status);
    }
    const byId = Object.fromEntries(rows.map((r) => [r.id, r.payment_state]));
    assert.equal(byId[101], "paid", "completed payment on the enrollment");
    assert.equal(byId[102], "paid", "completed payment on its cart");
    assert.equal(byId[103], "unpaid", "a pending payment does not count");
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
