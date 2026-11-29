// Phase 0 follow-ups: key-less public enrollment lookups need the checkout
// reference (SEC-3), and badge counts follow staff location scope (SEC-4).
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-secfu";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { carts, enrollments, payments } from "@shared/schema";
import { startServer, seedSchool, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
const REF = "TS-ABC234";

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("secfu");
  await db.update(enrollments).set({ reference: REF }).where(eq(enrollments.id, s.enrollmentA));

  // Two pending cash payments, two abandoned carts and two stale pending
  // enrollments: one at each location.
  const old = new Date(Date.now() - 6 * 3600 * 1000);
  for (const [loc, enrollmentId] of [[s.loc1, s.enrollmentA], [s.loc2, s.enrollmentLoc2]] as const) {
    await db.insert(payments).values({ tenantId: s.tenantId, enrollmentId, provider: "CASH", status: "PENDING", amountCents: 100 } as any);
    await db.insert(carts).values({ tenantId: s.tenantId, status: "abandoned", locationId: loc });
    await db.insert(enrollments).values({
      tenantId: s.tenantId, packageId: s.packageId, locationId: loc, status: "pending_payment",
      firstName: "P", lastName: "P", email: "p@access-test.local", createdAt: old,
    } as any);
  }
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// No Origin and no API key: what a same-origin page (or a script) sends.
const keyless = (path: string) => fetch(`${baseUrl}/api/public/enrollments/${path}`);

test("key-less status and receipt need the enrollment's checkout reference", async () => {
  for (const kind of ["status", "receipt"]) {
    assert.equal((await keyless(`${s.enrollmentA}/${kind}`)).status, 404, `${kind} without ref`);
    assert.equal((await keyless(`${s.enrollmentA}/${kind}?ref=WRONG-1`)).status, 404, `${kind} wrong ref`);
    assert.equal((await keyless(`${s.enrollmentA}/${kind}?ref=${REF.toLowerCase()}`)).status, 200, `${kind} right ref`);
    // An enrollment with no reference can't be read key-less at all.
    assert.equal((await keyless(`${s.enrollmentB}/${kind}?ref=${REF}`)).status, 404, `${kind} other enrollment`);
  }
});

test("badge counts follow the office manager's location scope", async () => {
  const get = async (who: "admin" | "officeLoc1", path: string) =>
    (await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, { headers: s.as(who) })).json();

  const adminAttention = await get("admin", "/enrollments/attention-count");
  assert.deepEqual(adminAttention, { pendingCash: 2, abandoned: 2, awaitingApproval: 0 });
  const scopedAttention = await get("officeLoc1", "/enrollments/attention-count");
  assert.deepEqual(scopedAttention, { pendingCash: 1, abandoned: 1, awaitingApproval: 0 });

  assert.equal((await get("admin", "/payments/stale-count")).count, 2);
  assert.equal((await get("officeLoc1", "/payments/stale-count")).count, 1);
});
