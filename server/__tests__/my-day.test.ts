// INS-1: the instructor's My day and My students, the lesson note, and
// INS-2: a no-show from My day records the school's no-show fee.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-ins1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { bookings, scheduleSessions, tenants } from "@shared/schema";
import { seedSchool, startServer, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let soonId: number;
let soonBooking: number;
let pastBooking: number;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("ins1");
  await db.update(tenants).set({ noShowFeeCents: 2500 } as any).where(eq(tenants.id, s.tenantId));
  const hour = 3600_000;
  const [soon] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, vehicleId: s.vehicleLoc1, type: "BTW_PRACTICE",
    capacity: 1, bookedCount: 1, startAt: new Date(Date.now() + 2 * hour), endAt: new Date(Date.now() + 3 * hour),
  } as any).returning();
  soonId = soon.id;
  const [past] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "BTW_PRACTICE",
    capacity: 1, bookedCount: 1, startAt: new Date(Date.now() - 50 * hour), endAt: new Date(Date.now() - 49 * hour),
  } as any).returning();
  const [b1] = await db.insert(bookings).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentB, sessionId: soon.id, status: "BOOKED", creditType: "DRIVE", creditAmount: 1 } as any).returning();
  const [b2] = await db.insert(bookings).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentB, sessionId: past.id, status: "BOOKED", creditType: "DRIVE", creditAmount: 1 } as any).returning();
  soonBooking = b1.id;
  pastBooking = b2.id;
});

after(async () => {
  await s?.cleanup();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const get = (u: Parameters<School["as"]>[0]) => fetch(`${baseUrl}/api/tenants/${s.tenantId}/instructor/my-day`, { headers: s.as(u) });
const note = (u: Parameters<School["as"]>[0], bookingId: number, text: string | null) =>
  fetch(`${baseUrl}/api/tenants/${s.tenantId}/bookings/${bookingId}/note`, { method: "PATCH", headers: s.as(u), body: JSON.stringify({ note: text }) });

test("My day lists only the instructor's lessons in the next days, with hours left", async () => {
  const res = await get("instructor");
  assert.equal(res.status, 200);
  const body = await res.json();
  const ids = body.sessions.map((x: any) => x.id);
  assert.ok(ids.includes(soonId), "today's lesson is there");
  assert.ok(!ids.includes(s.sessionMine), "a lesson two weeks out is outside the 8 days");
  assert.ok(!ids.includes(s.sessionOther), "another instructor's lesson is not");
  const soon = body.sessions.find((x: any) => x.id === soonId);
  assert.equal(soon.vehicleName, "Car 1");
  assert.equal(soon.students.length, 1);
  assert.equal(soon.students[0].name, "Bob B");
  assert.deepEqual(soon.students[0].hoursLeft, { classroom: 10, drive: 10 });
  assert.equal(typeof body.timezone, "string");
});

test("students cannot open My day", async () => {
  assert.equal((await get("studentA")).status, 403);
});

test("lesson note: the teaching instructor writes it, another instructor cannot", async () => {
  assert.equal((await note("instructor2", pastBooking, "Nope")).status, 403);
  const ok = await note("instructor", pastBooking, "  Work on lane changes  ");
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).note, "Work on lane changes");
  assert.equal((await note("instructor", pastBooking, "x".repeat(2001))).status, 400);
  assert.equal((await note("admin", soonBooking, "Office note")).status, 200, "the office may write on any lesson");

  const body = await (await get("instructor")).json();
  const bob = body.students.find((x: any) => x.name === "Bob B");
  assert.ok(bob, "My students lists Bob");
  assert.equal(bob.lastNote, "Work on lane changes");
  assert.ok(bob.lastLessonAt && bob.nextLessonAt);
});

test("INS-2: marking a no-show records the no-show fee for the office", async () => {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}/bookings/${pastBooking}/attendance`, {
    method: "PATCH", headers: s.as("instructor"), body: JSON.stringify({ status: "NO_SHOW" }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fee?.amountCents, 2500);
  assert.equal(body.fee?.status, "OWED");
  const today = await (await fetch(`${baseUrl}/api/tenants/${s.tenantId}/today`, { headers: s.as("admin") })).json();
  assert.ok(today.noShowFees.some((f: any) => f.chargeId === body.fee.id), "the fee waits on Today");
});
