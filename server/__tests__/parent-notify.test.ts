// FAM-3 (notify only): when a student books or cancels a lesson themselves,
// each parent we know of gets an email. Staff changes and the parent's own
// changes don't send this note.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fam3";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { enrollments, scheduleSessions, sessionChangeEmails as emails } from "@shared/schema";
import { ensureGuardian, linkGuardian } from "../lib/guardians";
import { ensureStudent } from "../lib/students";
import { parentEmailsFor } from "../lib/parent-notify";
import { seedSchool, startServer, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let parentA: string;
const grandma = `grandma-${Date.now()}@example.test`;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("fam3");
  parentA = `${s.user.parentA}@access-test.local`.toLowerCase();
  for (const id of [s.enrollmentA, s.enrollmentB]) {
    const [e] = await db.select().from(enrollments).where(eq(enrollments.id, id));
    await db.update(enrollments).set({ studentId: await ensureStudent(s.tenantId, e) }).where(eq(enrollments.id, id));
  }
  // Bob has no parent email on his enrollment, only a linked guardian.
  const [bob] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentB));
  await linkGuardian(bob.studentId!, (await ensureGuardian(s.tenantId, { name: "Grandma B", email: grandma }))!);
});

after(async () => {
  try { await s?.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function lesson(hoursAhead: number) {
  const start = new Date(Date.now() + hoursAhead * 3600_000);
  const [x] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "CLASSROOM", capacity: 5,
    startAt: start, endAt: new Date(+start + 3600_000),
  } as any).returning();
  return x.id;
}
const post = async (who: Parameters<School["as"]>[0], path: string, body: unknown = {}) => {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, { method: "POST", headers: s.as(who), body: JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};
const notesTo = async (email: string, sessionId: number) =>
  (await db.select().from(emails).where(and(eq(emails.tenantId, s.tenantId), eq(emails.recipientEmail, email), eq(emails.sessionId, sessionId))))
    .filter((m) => /driving lesson/.test(m.subject));

test("parent emails: typed parent and linked guardian, never the student", async () => {
  const [ann] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentA));
  const [bob] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentB));
  assert.deepEqual(await parentEmailsFor(ann), [parentA]);
  assert.deepEqual(await parentEmailsFor(bob), [grandma]);
});

test("a student's own booking and cancellation reach the parent", async () => {
  const sid = await lesson(72);
  const r = await post("studentA", "/bookings", { sessionId: sid, enrollmentId: s.enrollmentA });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const booked = await notesTo(parentA, sid);
  assert.equal(booked.length, 1);
  assert.match(booked[0].subject, /Ann booked a driving lesson/);
  assert.equal((await notesTo(`${s.user.studentA}@access-test.local`, sid)).length, 0, "the student isn't told about their own booking");

  assert.equal((await post("studentA", `/bookings/${r.body.id}/cancel`)).status, 200);
  const all = await notesTo(parentA, sid);
  assert.equal(all.length, 2);
  assert.ok(all.some((m) => /Ann cancelled a driving lesson/.test(m.subject)));
});

test("a linked guardian hears about Bob's booking", async () => {
  const sid = await lesson(96);
  const r = await post("studentB", "/bookings", { sessionId: sid, enrollmentId: s.enrollmentB });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await notesTo(grandma, sid)).length, 1);
});

test("office bookings and the parent's own changes send no note", async () => {
  const sid = await lesson(120);
  const r = await post("admin", "/bookings", { sessionId: sid, enrollmentId: s.enrollmentA });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await notesTo(parentA, sid)).length, 0, "the office booked it");
  const c = await post("parentA", `/bookings/${r.body.id}/cancel`);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal((await notesTo(parentA, sid)).length, 0, "the parent made the change");
});
