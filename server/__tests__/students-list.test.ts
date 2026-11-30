// STU-4: the Students list, one row per student record.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-stu4";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { db } from "../db";
import { studentCharges } from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let guestEmail: string;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("stu4");
  guestEmail = `Guest.${s.tenantId}@access-test.local`;
  // Two enrollments with one email (any case) are one student, created through the app so they get a student record.
  await storage.createEnrollment({ tenantId: s.tenantId, packageId: s.packageId, locationId: s.loc1, status: "pending_payment", firstName: "Gia", lastName: "Guest", email: guestEmail, priceSnapshotCents: 30000 } as any);
  await storage.createEnrollment({ tenantId: s.tenantId, packageId: s.packageId, locationId: s.loc1, status: "pending_payment", firstName: "Gia", lastName: "Guest", email: guestEmail.toUpperCase(), priceSnapshotCents: 10000 } as any);
  await db.insert(studentCharges).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "NO_SHOW", amountCents: 2500 } as any);
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function list(who: FixtureUser, qs = "") {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}/students${qs}`, { headers: s.as(who) });
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
}

test("one row per student; same email at one school is one student; guests have no account", async () => {
  const { body } = await list("admin");
  const gia = body.students.filter((r: any) => r.name === "Gia Guest");
  assert.equal(gia.length, 1);
  assert.match(gia[0].key, /^student:\d+$/);
  assert.equal(gia[0].hasAccount, false);
  assert.equal(gia[0].balanceCents, 40000, "both unpaid enrollments are owed");
  const ann = body.students.find((r: any) => r.name === "Ann A");
  assert.equal(ann.hasAccount, true);
  assert.equal(ann.balanceCents, 2500, "paid in full, plus the no-show fee");
  assert.ok(ann.nextLessonAt, "Ann has a class booked");
  assert.deepEqual(ann.programs.map((p: any) => p.id), [s.packageId]);
  assert.ok(ann.step && ann.step.total > 0, "journey step is filled for students in progress");
});

test("location filter and staff scope; office only", async () => {
  const frisco = await list("admin", `?locationId=${s.loc2}`);
  assert.deepEqual(frisco.body.students.map((r: any) => r.name), ["Bob B"]);
  const scoped = await list("officeLoc1");
  assert.ok(!scoped.body.students.some((r: any) => r.locationIds.includes(s.loc2)));
  assert.equal((await list("officeLoc1", `?locationId=${s.loc2}`)).status, 403);
  assert.equal((await list("instructor")).status, 403);
  assert.equal((await list("studentA")).status, 403);
});
