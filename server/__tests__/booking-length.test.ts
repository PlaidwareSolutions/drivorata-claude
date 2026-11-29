// FIX-4 (+ TEST-1): bookings debit the session's length, record the
// component, and cancellation inside/outside the window restores correctly.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fix4";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { bookings, creditLedger, scheduleSessions } from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("fix4");
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function session(type: string, hoursFromNow: number, lengthMinutes: number, extra: Record<string, unknown> = {}) {
  const startAt = new Date(Date.now() + hoursFromNow * 3600000);
  const [row] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, type, capacity: 5,
    startAt, endAt: new Date(startAt.getTime() + lengthMinutes * 60000), ...extra,
  } as any).returning();
  return row.id;
}

async function post(who: FixtureUser, path: string, body: unknown = {}) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, { method: "POST", headers: s.as(who), body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const bal = (type = "CLASSROOM") => storage.getCreditBalance(s.enrollmentA, type);

test("booking a 2-hour session debits 2; cancelling outside the window restores 2", async () => {
  const sid = await session("CLASSROOM", 72, 120);
  const before = await bal();
  const r = await post("studentA", "/bookings", { sessionId: sid, enrollmentId: s.enrollmentA });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.creditAmount, 2);
  assert.equal(r.body.componentType, "IN_CLASS");
  assert.equal(await bal(), before - 2);

  const c = await post("studentA", `/bookings/${r.body.id}/cancel`);
  assert.equal(c.status, 200);
  assert.equal(c.body.creditRestored, true);
  assert.equal(await bal(), before);
});

test("a 90-minute session rounds up to 2; cancelling inside the window keeps the credit spent", async () => {
  const sid = await session("CLASSROOM", 2, 90);
  const before = await bal();
  const r = await post("studentA", "/bookings", { sessionId: sid, enrollmentId: s.enrollmentA });
  assert.equal(r.body.creditAmount, 2);
  const c = await post("studentA", `/bookings/${r.body.id}/cancel`);
  assert.equal(c.body.creditRestored, false);
  assert.equal(await bal(), before - 2);
});

test("a balance smaller than the session's length is refused", async () => {
  const sid = await session("CLASSROOM", 72, 60 * 20);
  const r = await post("studentA", "/bookings", { sessionId: sid, enrollmentId: s.enrollmentA });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /needs 20/);
  const rows = await db.select().from(bookings).where(eq(bookings.sessionId, sid));
  assert.equal(rows.length, 0);
});

test("BTW sessions record their component and debit drive credits", async () => {
  const sid = await session("BTW_PRACTICE", 72, 120, { componentType: "BTW_PRACTICE" });
  const before = await bal("DRIVE");
  const r = await post("studentA", "/bookings", { sessionId: sid, enrollmentId: s.enrollmentA });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.componentType, "BTW_PRACTICE");
  assert.equal(r.body.creditType, "DRIVE");
  assert.equal(await bal("DRIVE"), before - 2);
});

test("the admin booking route uses the same rules", async () => {
  const sid = await session("CLASSROOM", 72, 180);
  const before = await storage.getCreditBalance(s.enrollmentB, "CLASSROOM");
  const r = await post("admin", "/admin-bookings", { sessionId: sid, enrollmentId: s.enrollmentB });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.creditAmount, 3);
  assert.equal(r.body.userId, s.user.studentB);
  assert.equal(await storage.getCreditBalance(s.enrollmentB, "CLASSROOM"), before - 3);
  const [entry] = await db.select().from(creditLedger).where(eq(creditLedger.refId, `admin-booking-${r.body.id}`));
  assert.equal(entry.delta, -3);
  const [row] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, sid));
  assert.equal(row.bookedCount, 1);
  assert.equal((await post("admin", "/admin-bookings", { sessionId: sid, enrollmentId: s.enrollmentB })).status, 409);
});

test("attendance: staff can mark it, students can't", async () => {
  const patch = (who: FixtureUser, status: string) =>
    fetch(`${baseUrl}/api/tenants/${s.tenantId}/bookings/${s.bookingA}/attendance`, {
      method: "PATCH", headers: s.as(who), body: JSON.stringify({ status }),
    });
  assert.equal((await patch("studentA", "ATTENDED")).status, 403);
  assert.equal((await patch("instructor2", "ATTENDED")).status, 403, "not their session");
  assert.equal((await patch("instructor", "BOGUS")).status, 400);
  const ok = await patch("instructor", "ATTENDED");
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).status, "ATTENDED");
});
