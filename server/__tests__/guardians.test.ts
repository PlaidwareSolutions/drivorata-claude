// MOD-2: parents and guardians as records linked to students. Covers the
// helper, enrollments that carry a parent, the activation link to the
// parent's account and the student profile.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-mod2";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq, inArray } from "drizzle-orm";
import { db } from "../db";
import { users, tenants, tenantMembers, enrollments, guardians, studentGuardians } from "@shared/schema";
import { ensureGuardian, guardiansForStudent, studentIdsForGuardianUser, syncGuardianFromEnrollment } from "../lib/guardians";
import { storage } from "../storage";
import { startServer } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let tenantId: number;
let otherTenantId: number;
let adminUserId: string;
const ts = Date.now();
const createdUserIds: string[] = [];

before(async () => {
  ({ server, baseUrl } = await startServer());
  const [t] = await db.insert(tenants).values({ name: `MOD2 ${ts}`, slug: `mod2-${ts}` }).returning();
  tenantId = t.id;
  const [o] = await db.insert(tenants).values({ name: `MOD2 other ${ts}`, slug: `mod2-other-${ts}` }).returning();
  otherTenantId = o.id;
  adminUserId = `mod2-admin-${ts}`;
  await db.insert(users).values({ id: adminUserId, email: `${adminUserId}@mod2-test.local`, firstName: "M", lastName: "Admin" });
  createdUserIds.push(adminUserId);
  await db.insert(tenantMembers).values({ tenantId, userId: adminUserId, role: "tenant_admin", status: "ACTIVE", active: true });
});

after(async () => {
  try {
    for (const id of [tenantId, otherTenantId]) {
      if (!id) continue;
      await db.delete(enrollments).where(eq(enrollments.tenantId, id));
      await db.delete(tenants).where(eq(tenants.id, id));
    }
    if (createdUserIds.length) await db.delete(users).where(inArray(users.id, createdUserIds));
  } catch (e) {
    console.error("teardown error:", e);
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const enroll = (first: string, email: string, parent: { name?: string; email?: string; phone?: string } = {}) =>
  storage.createEnrollment({
    tenantId, firstName: first, lastName: "Lee", email, status: "confirmed",
    parentName: parent.name ?? null, parentEmail: parent.email ?? null, parentPhone: parent.phone ?? null,
  } as any);

test("one guardian per school and email, case-insensitive", async () => {
  const a = await ensureGuardian(tenantId, { name: "Pat Lee", email: "Pat@Example.test" });
  const b = await ensureGuardian(tenantId, { name: "Pat", email: " pat@example.test ", phone: "555-0100" });
  const c = await ensureGuardian(otherTenantId, { name: "Pat Lee", email: "pat@example.test" });
  assert.ok(a);
  assert.equal(a, b);
  assert.notEqual(a, c, "another school gets its own guardian");
  const [row] = await db.select().from(guardians).where(eq(guardians.id, a!));
  assert.equal(row.email, "pat@example.test");
  assert.equal(row.phone, "555-0100", "a later phone fills the gap");
  assert.equal(await ensureGuardian(tenantId, { name: "No email" }), null);
});

test("enrollments with a parent link the student to one guardian; siblings share it", async () => {
  const ben = await enroll("Ben", `ben-${ts}@example.test`, { name: "Karen Lee", email: `karen-${ts}@example.test`, phone: "555-0101" });
  const amy = await enroll("Amy", `amy-${ts}@example.test`, { name: "Karen Lee", email: `KAREN-${ts}@example.test` });
  const solo = await enroll("Sam", `sam-${ts}@example.test`);
  const benG = await guardiansForStudent(ben.studentId!);
  const amyG = await guardiansForStudent(amy.studentId!);
  assert.equal(benG.length, 1);
  assert.equal(benG[0].name, "Karen Lee");
  assert.equal(benG[0].relationship, "parent");
  assert.equal(amyG[0].id, benG[0].id, "one guardian for both children");
  assert.deepEqual(await guardiansForStudent(solo.studentId!), []);

  // Linking twice is harmless.
  await syncGuardianFromEnrollment(ben);
  const links = await db.select().from(studentGuardians).where(eq(studentGuardians.studentId, ben.studentId!));
  assert.equal(links.length, 1);
});

test("the parent's account becomes the guardian's account", async () => {
  const parentUserId = `mod2-parent-${ts}`;
  await db.insert(users).values({ id: parentUserId, email: `dana-${ts}@example.test`, firstName: "Dana", lastName: "Lee" });
  createdUserIds.push(parentUserId);
  const kid = await enroll("Kim", `kim-${ts}@example.test`, { name: "Dana Lee", email: `dana-${ts}@example.test` });
  await syncGuardianFromEnrollment(kid, { userId: parentUserId });
  assert.deepEqual(await studentIdsForGuardianUser(tenantId, parentUserId), [kid.studentId]);
  assert.deepEqual(await studentIdsForGuardianUser(otherTenantId, parentUserId), []);
});

test("a parent added later through an edit becomes a guardian", async () => {
  const e = await enroll("Lou", `lou-${ts}@example.test`);
  assert.deepEqual(await guardiansForStudent(e.studentId!), []);
  await storage.updateEnrollment(e.id, tenantId, { parentName: "Max Lee", parentEmail: `max-${ts}@example.test` } as any);
  const g = await guardiansForStudent(e.studentId!);
  assert.equal(g.length, 1);
  assert.equal(g[0].name, "Max Lee");
});

test("the student profile lists guardians", async () => {
  const e = await enroll("Zoe", `zoe-${ts}@example.test`, { name: "Ana Lee", email: `ana-${ts}@example.test`, phone: "555-0199" });
  const res = await fetch(`${baseUrl}/api/tenants/${tenantId}/students/${encodeURIComponent(`student:${e.studentId}`)}/detail`, {
    headers: { "x-test-user-id": adminUserId, "x-test-user-email": `${adminUserId}@mod2-test.local` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.studentId, e.studentId);
  assert.equal(body.guardians.length, 1);
  assert.deepEqual(
    { name: body.guardians[0].name, email: body.guardians[0].email, phone: body.guardians[0].phone, hasAccount: body.guardians[0].hasAccount },
    { name: "Ana Lee", email: `ana-${ts}@example.test`, phone: "555-0199", hasAccount: false },
  );
});
