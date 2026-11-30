// MNY-1: the Money hub. Collected by location and program (cart payments split
// by price), refunds from payment metadata, balances owed, location scope.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-mny1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { enrollments, payments, studentCharges } from "@shared/schema";
import { seedSchool, startServer, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("mny1");
  // One cart buys two programs at two locations: $300 at Plano, $100 at the second.
  const base = { tenantId: s.tenantId, packageId: s.packageId, status: "confirmed", cartId: `cart-mny-${s.tenantId}`, firstName: "Cy", lastName: "C", email: `cy-${s.tenantId}@example.test` };
  await db.insert(enrollments).values([
    { ...base, locationId: s.loc1, priceSnapshotCents: 30000 },
    { ...base, locationId: s.loc2, priceSnapshotCents: 10000 },
  ] as any);
  await db.insert(payments).values({ tenantId: s.tenantId, cartId: base.cartId, provider: "CASH", status: "COMPLETED", amountCents: 40000 } as any);
  // Bob's Plano payment had $100 refunded; Ann owes a $25 fee.
  const [pb] = await db.select().from(payments).where(eq(payments.enrollmentId, s.enrollmentB));
  await db.update(payments).set({ metadataJson: { refunds: [{ at: new Date().toISOString(), enrollmentId: s.enrollmentB, amountCents: 10000, method: "refund" }] } } as any).where(eq(payments.id, pb.id));
  await db.insert(studentCharges).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "NO_SHOW", amountCents: 2500, status: "OWED" } as any);
});

after(async () => {
  try { await s?.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const get = (u: Parameters<School["as"]>[0], q = "") => fetch(`${baseUrl}/api/tenants/${s.tenantId}/money${q}`, { headers: s.as(u) });

test("this month: collected by location and program, refunds, balances", async () => {
  const res = await get("admin");
  assert.equal(res.status, 200);
  const m = await res.json();
  assert.equal(m.collectedCents, 3 * 42500 + 40000);
  assert.equal(m.refundedCents, 10000);
  assert.equal(m.netCents, m.collectedCents - 10000);
  const loc = (id: number) => m.byLocation.find((r: any) => r.key === String(id));
  assert.equal(loc(s.loc1).cents, 2 * 42500 + 30000, "the cart's Plano share");
  assert.equal(loc(s.loc2).cents, 42500 + 10000);
  assert.equal(loc(s.loc1).payments, 3);
  assert.equal(m.byProgram.find((r: any) => r.key === String(s.packageId)).cents, m.collectedCents);
  assert.equal(m.refunds.length, 1);
  assert.equal(m.refunds[0].studentName, "Bob B");
  const ann = m.balances.find((b: any) => b.name === "Ann A");
  assert.equal(ann?.balanceCents, 2500);
  assert.equal(m.owedCents, m.balances.reduce((n: number, b: any) => n + b.balanceCents, 0));
});

test("a date range with nothing in it is empty; a backwards range is refused", async () => {
  const m = await (await get("admin", "?from=2001-01-01&to=2001-01-31")).json();
  assert.equal(m.collectedCents, 0);
  assert.equal(m.refunds.length, 0);
  assert.equal((await get("admin", "?from=2001-02-01&to=2001-01-01")).status, 400);
});

test("location-scoped office staff see only their location", async () => {
  const m = await (await get("officeLoc1")).json();
  assert.deepEqual(m.byLocation.map((r: any) => r.key), [String(s.loc1)]);
  assert.equal(m.collectedCents, 2 * 42500 + 30000);
  assert.equal((await get("officeLoc1", `?locationId=${s.loc2}`)).status, 403);
});

test("instructors and students cannot open Money", async () => {
  assert.equal((await get("instructor")).status, 403);
  assert.equal((await get("studentA")).status, 403);
});
