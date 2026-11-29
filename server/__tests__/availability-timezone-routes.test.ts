// FIX-1 (integration): the slot endpoint and the reschedule check read
// availability in the location's time zone, with the server in UTC.
process.env.TZ = "UTC";
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fix1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { db } from "../db";
import { instructorAvailability } from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("fix1");
  // Monday 15:00-17:00 at Plano (locations default to America/Chicago).
  await db.insert(instructorAvailability).values({
    tenantId: s.tenantId, instructorId: s.user.instructor, locationId: s.loc1, dayOfWeek: 1, startTime: "15:00", endTime: "17:00",
  });
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("slots: a Monday 15:00-17:00 Central block is 21:00-23:00 UTC", async () => {
  const q = new URLSearchParams({ from: "2026-12-07T00:00:00Z", to: "2026-12-08T06:00:00Z" });
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}/instructors/${s.user.instructor}/slots?${q}`, { headers: s.as("admin") });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.windows, [{ startAt: "2026-12-07T21:00:00.000Z", endAt: "2026-12-07T23:00:00.000Z" }]);
});

test("reschedule: accepts 15:00 CT and rejects 9:00 CT on the same Monday", async () => {
  const bad = await storage.cancelAndRescheduleSession({
    tenantId: s.tenantId, sessionId: s.sessionMine,
    newStartAt: new Date("2026-12-07T15:00:00Z"), newEndAt: new Date("2026-12-07T16:00:00Z"),
    actorUserId: s.user.admin,
  } as any);
  assert.equal(bad.ok, false);
  assert.match(String(bad.reason), /availability/);

  const good = await storage.cancelAndRescheduleSession({
    tenantId: s.tenantId, sessionId: s.sessionMine,
    newStartAt: new Date("2026-12-07T21:00:00Z"), newEndAt: new Date("2026-12-07T22:00:00Z"),
    actorUserId: s.user.admin,
  } as any);
  assert.equal(good.ok, true, String(good.reason));
});
