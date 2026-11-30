// MOD-4: hours left come from the credit ledger only. The enrollments list
// returns creditClassroom/creditDrive as ledger balances, whatever the legacy
// *HoursCompleted columns say.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-mod4";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { users, tenants, tenantMembers, enrollments } from "@shared/schema";
import { storage } from "../storage";
import { startServer } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let tenantId: number;
let adminUserId: string;
const ts = Date.now();

before(async () => {
  ({ server, baseUrl } = await startServer());
  const [t] = await db.insert(tenants).values({ name: `MOD4 ${ts}`, slug: `mod4-${ts}` }).returning();
  tenantId = t.id;
  adminUserId = `mod4-admin-${ts}`;
  await db.insert(users).values({ id: adminUserId, email: `${adminUserId}@mod4-test.local`, firstName: "M", lastName: "Admin" });
  await db.insert(tenantMembers).values({ tenantId, userId: adminUserId, role: "tenant_admin", status: "ACTIVE", active: true });
});

after(async () => {
  try {
    await db.delete(enrollments).where(eq(enrollments.tenantId, tenantId));
    await db.delete(tenants).where(eq(tenants.id, tenantId));
    await db.delete(users).where(inArray(users.id, [adminUserId]));
  } catch (e) {
    console.error("teardown error:", e);
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("ledger balances per enrollment, batched", async () => {
  const a = await storage.createEnrollment({ tenantId, firstName: "Ann", lastName: "Ray", email: `ann-${ts}@example.test`, status: "confirmed",
    classroomHoursCompleted: 99, drivingHoursCompleted: 99 } as any);
  const b = await storage.createEnrollment({ tenantId, firstName: "Bo", lastName: "Ray", email: `bo-${ts}@example.test`, status: "confirmed" } as any);
  const add = (enrollmentId: number, type: "CLASSROOM" | "DRIVE", delta: number, reason: any) =>
    storage.createCreditLedgerEntry({ tenantId, enrollmentId, type, delta, reason });
  await add(a.id, "CLASSROOM", 32, "PACKAGE_GRANT");
  await add(a.id, "DRIVE", 7, "PACKAGE_GRANT");
  await add(a.id, "DRIVE", -2, "SESSION_CONSUME");
  await add(a.id, "DRIVE", 1, "BOOKING_CANCEL");

  const m = await storage.getCreditBalances([a.id, b.id]);
  assert.deepEqual(m.get(a.id), { classroom: 32, drive: 6 });
  assert.deepEqual(m.get(b.id), { classroom: 0, drive: 0 }, "no ledger rows means no hours");
  assert.equal((await storage.getCreditBalances([])).size, 0);

  const res = await fetch(`${baseUrl}/api/tenants/${tenantId}/enrollments`, {
    headers: { "x-test-user-id": adminUserId, "x-test-user-email": `${adminUserId}@mod4-test.local` },
  });
  assert.equal(res.status, 200);
  const rows = await res.json();
  const ra = rows.find((r: any) => r.id === a.id);
  assert.equal(ra.creditClassroom, 32, "from the ledger, not classroomHoursCompleted");
  assert.equal(ra.creditDrive, 6);
  assert.equal(rows.find((r: any) => r.id === b.id).creditDrive, 0);
});
