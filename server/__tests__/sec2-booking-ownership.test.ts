// SEC-2: booking create and cancel check ownership, and seat + credit
// changes are atomic.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sec2";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { bookings, creditLedger, scheduleSessions } from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let other: School;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("sec2");
  other = await seedSchool("sec2-other");
});

after(async () => {
  try { await s.cleanup(); await other.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function post(headers: Record<string, string>, path: string, body: unknown = {}) {
  return fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function balance(enrollmentId: number, type = "CLASSROOM") {
  return storage.getCreditBalance(enrollmentId, type);
}

async function seats(sessionId: number) {
  const [row] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, sessionId));
  return row.bookedCount;
}

test("create: another school's admin, another student, and a non-member get 403", async () => {
  const body = { sessionId: s.sessionOther, enrollmentId: s.enrollmentA };
  const before = await balance(s.enrollmentA);
  for (const [label, headers] of [
    ["other school's admin", other.as("admin")],
    ["other student", s.as("studentB")],
    ["non-member", s.as("outsider")],
    ["instructor", s.as("instructor")],
    ["disabled admin", s.as("disabledAdmin")],
  ] as const) {
    const res = await post(headers, "/bookings", body);
    assert.equal(res.status, 403, `${label} -> ${res.status}`);
  }
  assert.equal(await balance(s.enrollmentA), before, "no credits spent");
});

test("create: the owning student, their parent, and an admin can book", async () => {
  const r1 = await post(s.as("studentA"), "/bookings", { sessionId: s.sessionOther, enrollmentId: s.enrollmentA });
  assert.equal(r1.status, 201, await r1.clone().text());
  const b1 = await r1.json();
  assert.equal(b1.userId, s.user.studentA);

  const r2 = await post(s.as("admin"), "/bookings", { sessionId: s.sessionOther, enrollmentId: s.enrollmentB });
  assert.equal(r2.status, 201, await r2.clone().text());
  const b2 = await r2.json();
  assert.equal(b2.userId, s.user.studentB, "an admin booking is still owned by the student");

  // Parent books, then cancels, their linked student's seat.
  const cancelA = await post(s.as("studentA"), `/bookings/${b1.id}/cancel`);
  assert.equal(cancelA.status, 200);
  const r3 = await post(s.as("parentA"), "/bookings", { sessionId: s.sessionOther, enrollmentId: s.enrollmentA });
  assert.equal(r3.status, 201, await r3.clone().text());
  const b3 = await r3.json();
  assert.equal((await post(s.as("parentA"), `/bookings/${b3.id}/cancel`)).status, 200);
});

test("create: a session or enrollment from another school is not found", async () => {
  const r1 = await post(s.as("admin"), "/bookings", { sessionId: other.sessionOther, enrollmentId: s.enrollmentA });
  assert.equal(r1.status, 404);
  const r2 = await post(s.as("admin"), "/bookings", { sessionId: s.sessionOther, enrollmentId: other.enrollmentA });
  assert.equal(r2.status, 404);
});

test("cancel: another school's admin, another student, and a non-member get 403", async () => {
  const beforeBal = await balance(s.enrollmentA);
  const beforeSeats = await seats(s.sessionMine);
  for (const [label, headers] of [
    ["other school's admin", other.as("admin")],
    ["other student", s.as("studentB")],
    ["non-member", s.as("outsider")],
    ["instructor", s.as("instructor")],
  ] as const) {
    const res = await post(headers, `/bookings/${s.bookingA}/cancel`);
    assert.equal(res.status, 403, `${label} -> ${res.status}`);
  }
  const [row] = await db.select().from(bookings).where(eq(bookings.id, s.bookingA));
  assert.equal(row.status, "BOOKED");
  assert.equal(await balance(s.enrollmentA), beforeBal);
  assert.equal(await seats(s.sessionMine), beforeSeats);
});

test("two bookings racing for a capacity-1 session produce exactly one booking", async () => {
  const [ra, rb] = await Promise.all([
    post(s.as("studentA"), "/bookings", { sessionId: s.sessionLoc2Open, enrollmentId: s.enrollmentA }),
    post(s.as("studentB"), "/bookings", { sessionId: s.sessionLoc2Open, enrollmentId: s.enrollmentB }),
  ]);
  const statuses = [ra.status, rb.status].sort();
  assert.deepEqual(statuses, [201, 400], `got ${statuses}`);
  const rows = await db.select().from(bookings).where(and(eq(bookings.sessionId, s.sessionLoc2Open), eq(bookings.status, "BOOKED")));
  assert.equal(rows.length, 1);
  assert.equal(await seats(s.sessionLoc2Open), 1);
});

test("a double cancel restores credits and the seat only once", async () => {
  const before = await balance(s.enrollmentA);
  const seatsBefore = await seats(s.sessionMine);
  const [c1, c2] = await Promise.all([
    post(s.as("studentA"), `/bookings/${s.bookingA}/cancel`),
    post(s.as("studentA"), `/bookings/${s.bookingA}/cancel`),
  ]);
  assert.deepEqual([c1.status, c2.status].sort(), [200, 400]);
  assert.equal(await balance(s.enrollmentA), before + 1);
  assert.equal(await seats(s.sessionMine), seatsBefore - 1);
  const refunds = await db.select().from(creditLedger).where(eq(creditLedger.refId, `booking-cancel-${s.bookingA}`));
  assert.equal(refunds.length, 1);
});
