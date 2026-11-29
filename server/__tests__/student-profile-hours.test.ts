// FIX-3: the student profile shows real hours per component.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fix3";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { db } from "../db";
import { bookings, creditLedger, enrollments, packageComponents, packages, scheduleSessions } from "@shared/schema";
import { startServer, seedSchool, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let enrollmentId: number;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("fix3");
  const tenantId = s.tenantId;
  const [pkg] = await db.insert(packages).values({
    tenantId, name: "Teen BTW", price: 30000, classroomHoursRequired: 0, driveHoursRequired: 0, active: true, locationScopeMode: "ALL_LOCATIONS",
  } as any).returning();
  await db.insert(packageComponents).values([
    { tenantId, packageId: pkg.id, type: "BTW_PRACTICE", hours: 7 },
    { tenantId, packageId: pkg.id, type: "BTW_OBSERVATION", hours: 7 },
  ] as any);
  const [e] = await db.insert(enrollments).values({
    tenantId, packageId: pkg.id, userId: s.user.studentA, locationId: s.loc1, status: "in_progress",
    firstName: "Ann", lastName: "A", email: "ann@access-test.local",
  }).returning();
  enrollmentId = e.id;
  await db.insert(creditLedger).values({ tenantId, enrollmentId, type: "DRIVE", delta: 14, reason: "PACKAGE_GRANT", refId: `g-${e.id}` } as any);

  const t0 = new Date("2026-12-01T20:00:00Z");
  const h = (n: number) => new Date(t0.getTime() + n * 3600000);
  const [practice] = await db.insert(scheduleSessions).values({
    tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "BTW_PRACTICE", componentType: "BTW_PRACTICE", capacity: 1, startAt: h(0), endAt: h(2),
  } as any).returning();
  const [obs] = await db.insert(scheduleSessions).values({
    tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "BTW_OBSERVATION", componentType: "BTW_OBSERVATION", capacity: 1, startAt: h(3), endAt: h(4),
  } as any).returning();
  await db.insert(bookings).values([
    { tenantId, enrollmentId, sessionId: practice.id, userId: s.user.studentA, status: "ATTENDED", creditType: "DRIVE", componentType: "BTW_PRACTICE", creditAmount: 2 },
    { tenantId, enrollmentId, sessionId: obs.id, userId: s.user.studentA, status: "BOOKED", creditType: "DRIVE", componentType: "BTW_OBSERVATION", creditAmount: 1 },
  ] as any);
  await db.insert(creditLedger).values({ tenantId, enrollmentId, type: "DRIVE", delta: -3, reason: "SESSION_CONSUME", refId: `c-${e.id}` } as any);
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("practice 7/0 booked/2 attended/5 remaining, observation 7/1/0/6, and the real credit balance", async () => {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}/students/${s.user.studentA}/detail`, { headers: s.as("admin") });
  assert.equal(res.status, 200);
  const body = await res.json();
  const p = body.progress[enrollmentId];
  assert.ok(p, "progress for the enrollment");
  assert.deepEqual(p.credits, { classroom: 0, drive: 11 });
  const byType = Object.fromEntries(p.components.map((c: any) => [c.type, c]));
  const pick = (c: any) => [c.requiredHours, c.bookedHours, c.attendedHours, c.remainingHours];
  assert.deepEqual(pick(byType.BTW_PRACTICE), [7, 0, 2, 5]);
  assert.deepEqual(pick(byType.BTW_OBSERVATION), [7, 1, 0, 6]);
});

test("instructors get the hours too (no money fields involved)", async () => {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}/students/${s.user.studentA}/detail`, { headers: s.as("instructor") });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.progress[enrollmentId].components.length === 2);
});
