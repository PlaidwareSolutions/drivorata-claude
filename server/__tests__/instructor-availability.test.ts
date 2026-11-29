// FIX-2: instructors manage their own availability and time off.
process.env.TZ = "UTC";
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fix2";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { instructorAvailability, tenants } from "@shared/schema";
import { storage } from "../storage";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let otherBlockId: number;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("fix2");
  const [b] = await db.insert(instructorAvailability).values({
    tenantId: s.tenantId, instructorId: s.user.instructor2, locationId: s.loc2, dayOfWeek: 2, startTime: "09:00", endTime: "12:00",
  }).returning();
  otherBlockId = b.id;
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const block = (instructorId?: string) => ({
  ...(instructorId ? { instructorId } : {}), locationId: s.loc1, dayOfWeek: 1, startTime: "15:00", endTime: "17:00", type: "DRIVE",
});

let ownBlockId: number;

test("an instructor can add their own block (instructorId defaults to them)", async () => {
  const r = await call("instructor", "POST", "/availability", block());
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.instructorId, s.user.instructor);
  assert.equal(r.body.status, "ACTIVE", "live at once by default");
  ownBlockId = r.body.id;
});

test("an instructor can't add, edit or delete another instructor's blocks", async () => {
  assert.equal((await call("instructor", "POST", "/availability", block(s.user.instructor2))).status, 403);
  assert.equal((await call("instructor", "PATCH", `/availability/${otherBlockId}`, { startTime: "08:00" })).status, 403);
  assert.equal((await call("instructor", "DELETE", `/availability/${otherBlockId}`)).status, 403);
  assert.equal((await call("instructor", "PATCH", `/availability/${ownBlockId}`, { instructorId: s.user.instructor2 })).status, 403);
  const [row] = await db.select().from(instructorAvailability).where(eq(instructorAvailability.id, otherBlockId));
  assert.equal(row.startTime, "09:00");
});

test("an instructor sees only their own blocks; an admin sees everyone's", async () => {
  const mine = await call("instructor", "GET", `/availability?instructorId=${s.user.instructor2}`);
  assert.deepEqual(mine.body.map((b: any) => b.id), [ownBlockId]);
  const all = await call("admin", "GET", "/availability");
  assert.equal(all.body.length, 2);
});

test("an instructor can edit their own block; PATCH ignores tenantId", async () => {
  const r = await call("instructor", "PATCH", `/availability/${ownBlockId}`, { endTime: "18:00", tenantId: 999999 });
  assert.equal(r.status, 200);
  assert.equal(r.body.endTime, "18:00");
  assert.equal(r.body.tenantId, s.tenantId);
});

test("an admin can manage anyone's blocks", async () => {
  const r = await call("admin", "PATCH", `/availability/${otherBlockId}`, { endTime: "13:00" });
  assert.equal(r.status, 200);
  assert.equal(r.body.endTime, "13:00");
});

test("time off blocks booking, rescheduling and shows as busy in slots", async () => {
  // Monday 2026-12-07 15:00-18:00 CT = 21:00-24:00 UTC is inside the block.
  const start = new Date("2026-12-07T21:00:00Z");
  const end = new Date("2026-12-07T22:00:00Z");
  assert.equal(await storage.checkSessionConflict(s.user.instructor, null, start, end, undefined, s.tenantId), false);

  const t = await call("instructor", "POST", "/time-off", {
    startAt: "2026-12-07T20:00:00Z", endAt: "2026-12-07T23:00:00Z", reason: "Dentist",
  });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  assert.equal(t.body.instructorId, s.user.instructor);

  assert.equal(await storage.checkSessionConflict(s.user.instructor, null, start, end, undefined, s.tenantId), true);

  const moved = await storage.cancelAndRescheduleSession({
    tenantId: s.tenantId, sessionId: s.sessionMine, newStartAt: start, newEndAt: end, actorUserId: s.user.admin,
  } as any);
  assert.equal(moved.ok, false);
  assert.match(String(moved.reason), /time off/);

  const q = new URLSearchParams({ from: "2026-12-07T00:00:00Z", to: "2026-12-08T06:00:00Z" });
  const slots = await call("admin", "GET", `/instructors/${s.user.instructor}/slots?${q}`);
  assert.ok(slots.body.busy.some((b: any) => b.source === "time_off"));

  // Another instructor can't add or remove it.
  assert.equal((await call("instructor2", "DELETE", `/time-off/${t.body.id}`)).status, 403);
  assert.equal((await call("instructor", "POST", "/time-off", {
    instructorId: s.user.instructor2, startAt: "2026-12-08T20:00:00Z", endAt: "2026-12-08T21:00:00Z",
  })).status, 403);
  assert.equal((await call("instructor", "DELETE", `/time-off/${t.body.id}`)).status, 200);
  assert.equal(await storage.checkSessionConflict(s.user.instructor, null, start, end, undefined, s.tenantId), false);
});

test("with approval on, an instructor's changes wait for an admin", async () => {
  await db.update(tenants).set({ instructorChangesNeedApproval: true }).where(eq(tenants.id, s.tenantId));
  try {
    const r = await call("instructor", "POST", "/availability", { ...block(), dayOfWeek: 3 });
    assert.equal(r.status, 201);
    assert.equal(r.body.status, "PENDING");
    const active = await storage.getInstructorAvailability(s.tenantId, s.user.instructor);
    assert.ok(!active.some((b) => b.id === r.body.id), "pending blocks don't count");

    const t = await call("instructor", "POST", "/time-off", { startAt: "2026-12-07T20:00:00Z", endAt: "2026-12-07T23:00:00Z" });
    assert.equal(t.body.status, "PENDING");
    assert.equal(await storage.checkSessionConflict(s.user.instructor, null, new Date("2026-12-07T21:00:00Z"), new Date("2026-12-07T22:00:00Z"), undefined, s.tenantId), false);

    assert.equal((await call("instructor", "POST", `/availability/${r.body.id}/approve`)).status, 403);
    const ok = await call("admin", "POST", `/availability/${r.body.id}/approve`);
    assert.equal(ok.body.status, "ACTIVE");
    assert.equal((await call("admin", "POST", `/time-off/${t.body.id}/approve`)).body.status, "ACTIVE");

    // Admin changes are live at once even with approval on.
    const a = await call("admin", "POST", "/availability", { ...block(s.user.instructor2), dayOfWeek: 4 });
    assert.equal(a.body.status, "ACTIVE");
  } finally {
    await db.update(tenants).set({ instructorChangesNeedApproval: false }).where(eq(tenants.id, s.tenantId));
  }
});

test("students can't touch availability or time off", async () => {
  assert.equal((await call("studentA", "POST", "/availability", block(s.user.studentA))).status, 403);
  assert.equal((await call("studentA", "GET", "/time-off")).status, 403);
});
