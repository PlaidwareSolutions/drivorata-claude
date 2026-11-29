// MOD-1: one student record per person per school. Covers the helper, the
// cart checkout, the admin enrollment, the profile keyed by student id and the
// back-fill in migrations/0019_students.sql.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-mod1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "fs";
import path from "path";
import type { Server } from "http";
import { and, eq, inArray } from "drizzle-orm";
import { db, pool } from "../db";
import { users, tenants, tenantMembers, packages, tenantPaymentSettings, carts, cartItems, payments, enrollments, students } from "@shared/schema";
import { ensureStudent, normalizeStudentEmail } from "../lib/students";
import { parseStudentKey, studentRecordKey } from "../lib/student-key";
import { storage } from "../storage";
import { startServer } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let tenantId: number;
let otherTenantId: number;
let tenantSlug: string;
let adminUserId: string;
let packageId: number;
const ts = Date.now();
const createdUserIds: string[] = [];

const adminHeaders = () => ({
  "Content-Type": "application/json",
  "x-test-user-id": adminUserId,
  "x-test-user-email": `${adminUserId}@mod1-test.local`,
});

before(async () => {
  ({ server, baseUrl } = await startServer());
  tenantSlug = `mod1-${ts}`;
  const [t] = await db.insert(tenants).values({ name: `MOD1 ${ts}`, slug: tenantSlug }).returning();
  tenantId = t.id;
  const [o] = await db.insert(tenants).values({ name: `MOD1 other ${ts}`, slug: `mod1-other-${ts}` }).returning();
  otherTenantId = o.id;
  await db.insert(tenantPaymentSettings).values({ tenantId, cashEnabled: true } as any);
  adminUserId = `mod1-admin-${ts}`;
  await db.insert(users).values({ id: adminUserId, email: `${adminUserId}@mod1-test.local`, firstName: "M", lastName: "Admin" });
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
    // Accounts created when cash was confirmed.
    const made = await db.select({ userId: enrollments.userId }).from(enrollments).where(eq(enrollments.tenantId, tenantId));
    for (const m of made) if (m.userId && !createdUserIds.includes(m.userId)) createdUserIds.push(m.userId);
    for (const id of [tenantId, otherTenantId]) {
      if (!id) continue;
      const cartIds = (await db.select({ id: carts.id }).from(carts).where(eq(carts.tenantId, id))).map((c) => c.id);
      await db.delete(payments).where(eq(payments.tenantId, id));
      if (cartIds.length) {
        await db.delete(cartItems).where(inArray(cartItems.cartId, cartIds));
        await db.delete(carts).where(inArray(carts.id, cartIds));
      }
      await db.delete(enrollments).where(eq(enrollments.tenantId, id));
      await db.delete(tenants).where(eq(tenants.id, id));
    }
    if (createdUserIds.length) await db.delete(users).where(inArray(users.id, createdUserIds));
  } catch (e) {
    console.error("teardown error:", e);
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function cashCheckout(student: Record<string, string>) {
  const cart = await (await fetch(`${baseUrl}/api/public/tenant/${tenantSlug}/cart`, { method: "POST" })).json();
  const add = await fetch(`${baseUrl}/api/public/cart/${cart.id}/items`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ packageId }),
  });
  assert.equal(add.status, 200, await add.clone().text());
  const res = await fetch(`${baseUrl}/api/public/tenant/${tenantSlug}/cart-checkout/start`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "CASH", cartId: cart.id, student }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const { paymentId } = await res.json();
  // Enrollments are created when the office confirms the cash.
  const confirm = await fetch(`${baseUrl}/api/tenants/${tenantId}/payments/${paymentId}/confirm-cash`, { method: "POST", headers: adminHeaders(), body: "{}" });
  assert.equal(confirm.status, 200, await confirm.clone().text());
  return db.select().from(enrollments).where(eq(enrollments.tenantId, tenantId));
}

test("student key: student:<id> parses, bad ids resolve to nothing", () => {
  assert.equal(studentRecordKey(42), "student:42");
  assert.deepEqual(parseStudentKey("student:42"), { userId: null, email: null, studentId: 42 });
  assert.equal(parseStudentKey("student:abc").studentId, null);
  assert.equal(parseStudentKey("student:-1").studentId, null);
  assert.equal(normalizeStudentEmail("  A@B.C "), "a@b.c");
  assert.equal(normalizeStudentEmail("  "), null);
});

test("ensureStudent: one record per school and lower-cased email, gaps filled, no email gets its own", async () => {
  const email = `Dedupe.${ts}@MOD1-test.local`;
  const a = await ensureStudent(tenantId, { firstName: "Dee", lastName: "Dupe", email });
  const b = await ensureStudent(tenantId, { firstName: "Dee", lastName: "Dupe", email: `  ${email.toLowerCase()} `, phone: "972-555-0100", dateOfBirth: "2009-01-02" });
  assert.equal(a, b);
  const [row] = await db.select().from(students).where(eq(students.id, a));
  assert.equal(row.email, email.toLowerCase());
  assert.equal(row.phone, "972-555-0100", "a missing phone is filled from a later enrollment");
  assert.equal(row.dateOfBirth, "2009-01-02");

  const c = await ensureStudent(tenantId, { firstName: "Dee", lastName: "Dupe", email: "", phone: "1" });
  await ensureStudent(tenantId, { firstName: "Dee", lastName: "Dupe", email: "x", phone: "2" });
  const d = await ensureStudent(tenantId, { firstName: "Dee", lastName: "Dupe", email: null });
  assert.notEqual(c, d, "enrollments without an email are never merged");

  const other = await ensureStudent(otherTenantId, { firstName: "Dee", lastName: "Dupe", email });
  assert.notEqual(other, a, "another school gets its own student");
});

test("ensureStudent: concurrent checkouts with one email end on one student", async () => {
  const email = `race.${ts}@mod1-test.local`;
  const ids = await Promise.all(Array.from({ length: 6 }, () => ensureStudent(tenantId, { firstName: "R", lastName: "Ace", email })));
  assert.equal(new Set(ids).size, 1);
});

test("checkout, admin enrollment and the profile share one student, and the account created at activation is linked", async () => {
  const email = `Ava.${ts}@MOD1-test.local`;
  let rows = await cashCheckout({ firstName: "Ava", lastName: "Thompson", email, phone: "214-555-0101" });
  const first = rows.find((e) => e.email?.toLowerCase() === email.toLowerCase());
  assert.ok(first?.studentId, "checkout sets studentId");

  rows = await cashCheckout({ firstName: "Ava", lastName: "Thompson", email: email.toUpperCase() });
  const mine = rows.filter((e) => e.email?.toLowerCase() === email.toLowerCase());
  assert.equal(mine.length, 2);
  assert.equal(new Set(mine.map((e) => e.studentId)).size, 1, "same email, any case, same student");

  const res = await fetch(`${baseUrl}/api/tenants/${tenantId}/admin-enroll`, {
    method: "POST", headers: adminHeaders(),
    body: JSON.stringify({ packageId, firstName: "Ava", lastName: "Thompson", email: email.toLowerCase() }),
  });
  assert.ok(res.status === 200 || res.status === 201, await res.clone().text());
  const all = (await db.select().from(enrollments).where(eq(enrollments.tenantId, tenantId)))
    .filter((e) => e.email?.toLowerCase() === email.toLowerCase());
  assert.equal(all.length, 3);
  assert.ok(all.every((e) => e.studentId === first!.studentId), "admin enrollment joins the same student");

  // Confirming the cash created Ava's account; it is linked to her student.
  const [ava] = await db.select().from(students).where(eq(students.id, first!.studentId!));
  const [firstNow] = await db.select().from(enrollments).where(eq(enrollments.id, first!.id));
  assert.ok(firstNow.userId, "activation creates the account");
  assert.equal(ava.userId, firstNow.userId, "activation links the account to the student");

  const byId = await fetch(`${baseUrl}/api/tenants/${tenantId}/students/${studentRecordKey(first!.studentId!)}/detail`, { headers: adminHeaders() });
  assert.equal(byId.status, 200, await byId.clone().text());
  const body = await byId.json();
  assert.equal(body.studentId, first!.studentId);
  assert.equal(body.enrollments.length, 3);
  const byUser = await (await fetch(`${baseUrl}/api/tenants/${tenantId}/students/${firstNow.userId}/detail`, { headers: adminHeaders() })).json();
  assert.equal(byUser.studentId, first!.studentId, "the old user-id key still works and reports the student");

  const missing = await fetch(`${baseUrl}/api/tenants/${tenantId}/students/student:999999999/detail`, { headers: adminHeaders() });
  assert.equal(missing.status, 404);
  const foreign = await ensureStudent(otherTenantId, { firstName: "X", lastName: "Y", email: `foreign.${ts}@mod1-test.local` });
  assert.equal((await fetch(`${baseUrl}/api/tenants/${tenantId}/students/${studentRecordKey(foreign)}/detail`, { headers: adminHeaders() })).status, 404,
    "another school's student id is not found");
});

test("a guest with no account opens by student id; signing up later links the account", async () => {
  const email = `walkin.${ts}@mod1-test.local`;
  const res = await fetch(`${baseUrl}/api/tenants/${tenantId}/admin-enroll`, {
    method: "POST", headers: adminHeaders(),
    body: JSON.stringify({ packageId, firstName: "Wally", lastName: "Kin", email, paymentMethod: "PENDING" }),
  });
  assert.ok(res.status === 200 || res.status === 201, await res.clone().text());
  const [enr] = await db.select().from(enrollments).where(and(eq(enrollments.tenantId, tenantId), eq(enrollments.email, email)));
  assert.ok(enr.studentId);
  assert.equal(enr.userId, null);

  const body = await (await fetch(`${baseUrl}/api/tenants/${tenantId}/students/${studentRecordKey(enr.studentId!)}/detail`, { headers: adminHeaders() })).json();
  assert.equal(body.studentId, enr.studentId);
  assert.equal(body.hasAccount, false);
  assert.equal(body.enrollments.length, 1);
  const byEmail = await (await fetch(`${baseUrl}/api/tenants/${tenantId}/students/${encodeURIComponent(`email:${email}`)}/detail`, { headers: adminHeaders() })).json();
  assert.equal(byEmail.studentId, enr.studentId, "the old email key still works and reports the student");

  const userId = `mod1-wally-${ts}`;
  await db.insert(users).values({ id: userId, email, firstName: "Wally", lastName: "Kin" });
  createdUserIds.push(userId);
  await storage.updateEnrollment(enr.id, tenantId, { userId });
  const [st] = await db.select().from(students).where(eq(students.id, enr.studentId!));
  assert.equal(st.userId, userId);
});

test("back-fill: one student per school and email, newest name, newest account, every emailed enrollment linked", async () => {
  const sql = readFileSync(path.join(process.cwd(), "migrations/0019_students.sql"), "utf8");
  const backfill = sql.slice(sql.indexOf("-- MOD-1 back-fill"))
    .split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean);
  assert.equal(backfill.length, 3);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Run against temp copies (temp tables shadow the real ones on this connection).
    await client.query(`CREATE TEMP TABLE students (LIKE public.students INCLUDING ALL) ON COMMIT DROP`);
    await client.query(`CREATE TEMP TABLE enrollments (LIKE public.enrollments INCLUDING DEFAULTS) ON COMMIT DROP`);
    await client.query(`CREATE TEMP TABLE tenant_members (LIKE public.tenant_members INCLUDING DEFAULTS) ON COMMIT DROP`);
    const ins = `INSERT INTO enrollments (id, tenant_id, package_id, status, first_name, last_name, email, user_id, created_at)
      VALUES ($1, $2, $3, 'confirmed', $4, $5, $6, $7, $8)`;
    const t1 = tenantId, t2 = otherTenantId, p = packageId;
    await client.query(ins, [1, t1, p, "Old", "Name", " Kim@X.com ", null, "2026-01-01"]);
    await client.query(ins, [2, t1, p, "Kim", "Lee", "kim@x.com", adminUserId, "2026-03-01"]);
    await client.query(ins, [3, t1, p, "Kimmy", "Lee", "KIM@X.COM", null, "2026-05-01"]);
    await client.query(ins, [4, t2, p, "Kim", "Other", "kim@x.com", null, "2026-02-01"]);
    await client.query(ins, [6, t1, p, "Blank", "Email", "  ", null, "2026-02-01"]);
    await client.query(`INSERT INTO tenant_members (tenant_id, user_id, role, permit_issued_at) VALUES ($1, $2, 'student', '2026-02-15')`, [t1, adminUserId]);

    for (const stmt of backfill) await client.query(stmt);

    const st = (await client.query(`SELECT * FROM students ORDER BY tenant_id`)).rows;
    assert.equal(st.length, 2, "one per school and email; none for blank emails");
    const kim = st.find((r) => r.tenant_id === t1);
    assert.equal(kim.email, "kim@x.com");
    assert.equal(kim.first_name, "Kimmy", "named from the newest enrollment");
    assert.equal(kim.user_id, adminUserId, "linked to the newest account among its enrollments");
    assert.equal(kim.permit_issued_at, "2026-02-15", "permit copied from the student membership");
    assert.equal(new Date(kim.created_at).toISOString().slice(0, 10), "2026-01-01", "created at the first enrollment");

    const links = (await client.query(`SELECT id, student_id FROM enrollments ORDER BY id`)).rows;
    const other = st.find((r) => r.tenant_id === t2);
    assert.deepEqual(links.map((r) => r.student_id), [kim.id, kim.id, kim.id, other.id, null]);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
