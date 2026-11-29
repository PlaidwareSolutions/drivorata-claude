// STU-1: global student search and the one-screen profile, including
// guest-checkout students without a login.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-stu1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { bookings, enrollments, payments, scheduleSessions, tenantMembers } from "@shared/schema";
import { groupStudents, parseStudentKey, studentKeyOf } from "../lib/student-key";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let tag: string;
let guestEmail: string;
let guestId: number;
let guestLoc2Email: string;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("stu1");
  tag = String(s.tenantId);
  await db.update(enrollments).set({ phone: "(214) 555-0199", parentName: "Pat Quill" }).where(eq(enrollments.id, s.enrollmentA));
  await db.update(tenantMembers).set({ permitNumber: "P-123", permitExpiry: "2032-01-31" })
    .where(and(eq(tenantMembers.tenantId, s.tenantId), eq(tenantMembers.userId, s.user.studentA)));

  // A guest checkout at Plano: no account, an unpaid balance and a driving lesson.
  guestEmail = `Guest.Zed.${tag}@Access-Test.local`;
  const [g] = await db.insert(enrollments).values({
    tenantId: s.tenantId, packageId: s.packageId, locationId: s.loc1, status: "confirmed",
    firstName: "Zed", lastName: `Guestly${tag}`, email: guestEmail, phone: "972.555.0142",
    priceSnapshotCents: 50000, amountPaid: 20000,
  } as any).returning();
  guestId = g.id;
  await db.insert(payments).values({ tenantId: s.tenantId, enrollmentId: g.id, provider: "CASH", status: "COMPLETED", amountCents: 20000 } as any);
  await db.insert(payments).values({ tenantId: s.tenantId, enrollmentId: g.id, provider: "CASH", status: "PENDING", amountCents: 30000 } as any);
  const start = new Date(Date.now() + 3 * 86400000);
  const [lesson] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, vehicleId: s.vehicleLoc1, type: "BTW_PRACTICE",
    capacity: 1, bookedCount: 1, status: "SCHEDULED", startAt: start, endAt: new Date(start.getTime() + 3600000),
  } as any).returning();
  await db.insert(bookings).values({
    tenantId: s.tenantId, enrollmentId: g.id, sessionId: lesson.id, status: "BOOKED", creditType: "DRIVE", creditAmount: 1, componentType: "BTW_PRACTICE",
  } as any);

  // A guest only at Frisco.
  guestLoc2Email = `frisco.only.${tag}@access-test.local`;
  await db.insert(enrollments).values({
    tenantId: s.tenantId, packageId: s.packageId, locationId: s.loc2, status: "confirmed",
    firstName: "Fern", lastName: `Frisco${tag}`, email: guestLoc2Email,
  } as any);

  // Ann bought something as a guest before she signed up, with the same email.
  await db.insert(enrollments).values({
    tenantId: s.tenantId, packageId: s.packageId, locationId: s.loc1, status: "completed",
    firstName: "Ann", lastName: "A", email: `${s.user.studentA}@access-test.local`.toUpperCase(),
  } as any);
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function call(who: FixtureUser, path: string) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, { headers: s.as(who) });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}
const search = (who: FixtureUser, q: string) => call(who, `/students/search?q=${encodeURIComponent(q)}`);
const profile = (who: FixtureUser, key: string) => call(who, `/students/${encodeURIComponent(key)}/detail`);

test("student keys: account by user id, guest by lower-cased email", () => {
  assert.equal(studentKeyOf({ userId: "u1", email: "X@Y.z" }), "u1");
  assert.equal(studentKeyOf({ userId: null, email: " X@Y.z " }), "email:x@y.z");
  assert.deepEqual(parseStudentKey("email:X@y.Z"), { userId: null, email: "x@y.z" });
  assert.deepEqual(parseStudentKey("u1"), { userId: "u1", email: null });
  const rows = [
    { id: 1, userId: null, email: "a@b.c", firstName: "A", lastName: "B", locationId: 1, status: "confirmed", createdAt: new Date() },
    { id: 2, userId: null, email: "A@B.C", firstName: "A", lastName: "B", locationId: 2, status: "completed", createdAt: new Date() },
  ] as any[];
  const grouped = groupStudents(rows, 10);
  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].enrollmentCount, 2);
  assert.deepEqual(grouped[0].locationIds, [1, 2]);
});

test("search finds students by name, email, phone and parent name, one row each", async () => {
  const keyOf = (r: any) => r.body.results.map((x: any) => x.key);
  const guestKey = `email:${guestEmail.toLowerCase()}`;

  assert.ok(keyOf(await search("admin", `zed guest`)).includes(guestKey), "first + last fragment");
  assert.ok(keyOf(await search("admin", `Guestly${tag}`)).includes(guestKey), "last name");
  assert.ok(keyOf(await search("admin", `guestly${tag} z`)).includes(guestKey), "last, first");
  assert.ok(keyOf(await search("admin", `guest.zed.${tag}@`)).includes(guestKey), "email, any case");
  assert.ok(keyOf(await search("admin", "972-555-0142")).includes(guestKey), "phone, other punctuation");
  assert.ok(keyOf(await search("admin", "pat quill")).includes(s.user.studentA), "parent name");
  assert.ok(keyOf(await search("admin", "2145550199")).includes(s.user.studentA), "phone digits");

  const ann = (await search("admin", `${s.user.studentA}@`)).body.results;
  assert.equal(ann.length, 1, "Ann's account and her earlier guest enrollment are one student");
  assert.equal(ann[0].key, s.user.studentA);

  const guest = (await search("admin", `Guestly${tag}`)).body.results.find((x: any) => x.key === guestKey);
  assert.equal(guest.hasAccount, false);
  assert.equal(guest.name, `Zed Guestly${tag}`);

  assert.deepEqual((await search("admin", "z")).body.results, [], "needs 2 characters");
  assert.deepEqual((await search("admin", "100%_")).body.results, [], "LIKE wildcards are literal");
});

test("search is for the office, and follows location scope", async () => {
  assert.equal((await search("instructor", "zed")).status, 403);
  assert.equal((await search("studentA", "zed")).status, 403);
  assert.equal((await search("admin", `Frisco${tag}`)).body.results.length, 1);
  assert.equal((await search("officeLoc1", `Frisco${tag}`)).body.results.length, 0);
  assert.equal((await search("officeLoc1", `Guestly${tag}`)).body.results.length, 1);
});

test("a guest-checkout student has a working profile", async () => {
  const r = await profile("admin", `email:${guestEmail}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.hasAccount, false);
  assert.equal(r.body.studentKey, `email:${guestEmail.toLowerCase()}`);
  assert.deepEqual(r.body.enrollments.map((e: any) => e.id), [guestId]);
  assert.equal(r.body.bookings.length, 1, "bookings found by enrollment, not account");
  const b = r.body.bookings[0];
  assert.equal(b.vehicleName, "Car 1");
  assert.equal(b.instructorName, "instructor Test");
  assert.deepEqual(r.body.attendance, { upcoming: 1, attended: 0, noShow: 0, cancelled: 0 });
  assert.deepEqual(r.body.balance, { chargedCents: 50000, paidCents: 20000, owedCents: 30000, feesOwedCents: 0 }, "pending payments don't count as paid");
  assert.equal(r.body.payments.length, 2);
  assert.ok(Array.isArray(r.body.emails[guestId]), "email log per enrollment");
  assert.ok(r.body.progress[guestId], "hours per enrollment");
  assert.equal(r.body.licence, null);
});

test("an account's profile includes guest enrollments made with the same email, plus permit details", async () => {
  const r = await profile("admin", s.user.studentA);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.hasAccount, true);
  assert.equal(r.body.enrollments.length, 2);
  assert.ok(r.body.enrollments.some((e: any) => e.userId === null));
  assert.deepEqual(r.body.licence, { permitNumber: "P-123", permitExpiry: "2032-01-31", permitIssuedAt: null, licenseNumber: null, licenseExpiry: null });
});

test("profile access: instructors see no money; scope still applies", async () => {
  const i = await profile("instructor", `email:${guestEmail}`);
  assert.equal(i.status, 200, "the guest is booked into this instructor's lesson");
  assert.equal(i.body.balance, null);
  assert.deepEqual(i.body.payments, []);
  assert.deepEqual(i.body.emails, {});
  assert.equal(i.body.enrollments[0].priceSnapshotCents, undefined);

  assert.equal((await profile("instructor2", `email:${guestEmail}`)).status, 403);
  assert.equal((await profile("officeLoc1", `email:${guestLoc2Email}`)).status, 404);
  assert.equal((await profile("admin", `email:${guestLoc2Email}`)).status, 200);
  assert.equal((await profile("studentB", `email:${guestEmail}`)).status, 403);
});
