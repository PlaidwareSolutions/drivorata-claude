// SEC-3: enrollment-keyed lookups are tenant-scoped.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sec3";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import bcrypt from "bcryptjs";
import { db } from "../db";
import { tenantApiKeys } from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let a: School;
let b: School;
let keyA: string;

before(async () => {
  ({ server, baseUrl } = await startServer());
  a = await seedSchool("sec3-a");
  b = await seedSchool("sec3-b");
  keyA = `drv_live_sec3${Date.now()}abcdefghijkl`;
  await db.insert(tenantApiKeys).values({
    tenantId: a.tenantId, name: "sec3", keyPrefix: keyA.substring(0, 16), keyHash: await bcrypt.hash(keyA, 4),
  });
});

after(async () => {
  try { await a.cleanup(); await b.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function getJson(url: string, headers: Record<string, string>) {
  const res = await fetch(url, { headers });
  return { status: res.status, body: await res.json().catch(() => null) };
}

test("storage: payments and credits filter on tenant", async () => {
  assert.equal((await storage.getPaymentsByEnrollment(b.enrollmentA, b.tenantId)).length, 1);
  assert.equal((await storage.getCreditsByEnrollment(b.enrollmentA, b.tenantId)).length, 2);
  assert.deepEqual(await storage.getPaymentsByEnrollment(b.enrollmentA, a.tenantId), []);
  assert.deepEqual(await storage.getCreditsByEnrollment(b.enrollmentA, a.tenantId), []);
  assert.deepEqual(await storage.getSessionBookings(b.sessionMine, a.tenantId), []);
  assert.equal((await storage.getSessionBookings(b.sessionMine, b.tenantId)).length, 1);
});

test("school A's admin gets nothing for school B's enrollment payments and credits", async () => {
  const pay = await getJson(`${baseUrl}/api/tenants/${a.tenantId}/enrollments/${b.enrollmentA}/payments`, a.as("admin"));
  assert.equal(pay.status, 200);
  assert.deepEqual(pay.body, []);
  const credits = await getJson(`${baseUrl}/api/tenants/${a.tenantId}/enrollments/${b.enrollmentA}/credits`, a.as("admin"));
  assert.equal(credits.status, 200);
  assert.deepEqual(credits.body, []);
});

test("school A's admin can't read school B's session bookings through A's URL", async () => {
  const r = await getJson(`${baseUrl}/api/tenants/${a.tenantId}/sessions/${b.sessionMine}/bookings`, a.as("admin"));
  assert.equal(r.status, 404);
});

test("school A's API key can't read school B's enrollment status or receipt", async () => {
  const headers = { Authorization: `Bearer ${keyA}`, Origin: "https://storefront.example" };
  for (const path of ["status", "receipt"]) {
    const own = await getJson(`${baseUrl}/api/public/enrollments/${a.enrollmentA}/${path}`, headers);
    assert.equal(own.status, 200, `own ${path}`);
    const other = await getJson(`${baseUrl}/api/public/enrollments/${b.enrollmentA}/${path}`, headers);
    assert.equal(other.status, 404, `other ${path} -> ${other.status}`);
  }
});
