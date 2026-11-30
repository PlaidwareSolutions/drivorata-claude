// SCH-4: the school publishes driving slots; students book them in the portal
// and on the storefront.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-sch4";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, desc, eq } from "drizzle-orm";
import { formatInTimeZone } from "date-fns-tz";
import { db } from "../db";
import {
  bookings, enrollments, instructorAvailability, packageComponents, publishedSlots, scheduleSessions,
  sessionChangeEmails as emails, tenants,
} from "@shared/schema";
import { bookSlot, SlotError } from "../slots/service";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let slug: string;
const TZ = "America/Chicago";
const day = (n: number) => formatInTimeZone(new Date(Date.now() + n * 86400000), TZ, "yyyy-MM-dd");

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}
async function pub(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${baseUrl}/api/public/tenant/${slug}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-student-token": token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : null };
}
const slotsFor = async (who: FixtureUser = "studentA", enrollmentId = s.enrollmentA) =>
  (await call(who, "GET", `/student/slots?enrollmentId=${enrollmentId}`)).body;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("sch4");
  const [t] = await db.update(tenants).set({ studentBookAheadDays: 7, studentMinNoticeHours: 24 } as any).where(eq(tenants.id, s.tenantId)).returning();
  slug = t.slug;
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_PRACTICE", hours: 5 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_OBSERVATION", hours: 2 },
  ] as any);
  // The instructor is free 08:00 to 12:00 every day at Plano; instructor2 at Frisco.
  await db.insert(instructorAvailability).values([0, 1, 2, 3, 4, 5, 6].flatMap((dayOfWeek) => [
    { tenantId: s.tenantId, instructorId: s.user.instructor, locationId: s.loc1, dayOfWeek, startTime: "08:00", endTime: "12:00", type: "BOTH" },
    { tenantId: s.tenantId, instructorId: s.user.instructor2, locationId: s.loc2, dayOfWeek, startTime: "08:00", endTime: "12:00", type: "BOTH" },
  ]) as any);
});

after(async () => {
  try {
    await db.delete(publishedSlots).where(eq(publishedSlots.tenantId, s.tenantId));
    await s.cleanup();
  } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("free time that isn't published never shows to students", async () => {
  const list = await slotsFor();
  assert.equal(list.blocked, null);
  assert.deepEqual(list.slots, []);
  assert.equal(list.remainingHours.BTW_PRACTICE, 5);
});

test("only the office publishes; a preview, then real slots, without duplicates", async () => {
  const body = { locationId: s.loc1, componentType: "BTW_PRACTICE", fromDate: day(2), toDate: day(3), earliest: "08:00", latest: "11:00" };
  assert.equal((await call("instructor", "POST", "/slots/publish", body)).status, 403);
  assert.equal((await call("studentA", "POST", "/slots/publish", body)).status, 403);
  assert.equal((await call("officeLoc1", "POST", "/slots/publish", { ...body, locationId: s.loc2 })).status, 403);

  const preview = await call("admin", "POST", "/slots/publish", { ...body, dryRun: true });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.created, 0);
  assert.equal(preview.body.slots.length, 6, "08-09, 09-10, 10-11 on two days (mornings only)");

  const made = await call("admin", "POST", "/slots/publish", body);
  assert.equal(made.status, 201);
  assert.equal(made.body.created, 6);
  assert.equal((await call("admin", "POST", "/slots/publish", body)).body.created, 0, "already published");

  // Past the 7-day booking window, and at the other location.
  await call("admin", "POST", "/slots/publish", { ...body, fromDate: day(9), toDate: day(9) });
  await call("admin", "POST", "/slots/publish", { locationId: s.loc2, componentType: "BTW_PRACTICE", fromDate: day(2), toDate: day(2) });
  const all = await call("admin", "GET", `/slots?to=${new Date(Date.now() + 12 * 86400000).toISOString()}`);
  assert.equal(all.body.length, 6 + 3 + 4);
  assert.ok(all.body[0].instructorName);
});

test("a student with 5h practice sees only their location's slots in the window, books one, and has 4h left", async () => {
  const list = await slotsFor();
  assert.equal(list.slots.length, 6, JSON.stringify(list.slots.map((x: any) => x.startAt)));
  assert.ok(list.slots.every((x: any) => x.locationId === s.loc1 && x.componentType === "BTW_PRACTICE"));
  const far = (await db.select().from(publishedSlots).where(eq(publishedSlots.tenantId, s.tenantId)))
    .find((x) => x.locationId === s.loc1 && formatInTimeZone(x.startAt, TZ, "yyyy-MM-dd") === day(9))!;
  assert.equal((await call("studentA", "POST", `/student/slots/${far.id}/book`, { enrollmentId: s.enrollmentA })).status, 409, "past the booking-ahead limit");
  assert.equal((await call("studentB", "POST", `/student/slots/${list.slots[0].id}/book`, { enrollmentId: s.enrollmentA })).status, 404, "not their enrollment");

  const booked = await call("studentA", "POST", `/student/slots/${list.slots[0].id}/book`, { enrollmentId: s.enrollmentA });
  assert.equal(booked.status, 201, JSON.stringify(booked.body));
  const after = await slotsFor();
  assert.equal(after.remainingHours.BTW_PRACTICE, 4);
  assert.equal(after.slots.length, 5);
  const [session] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, booked.body.sessionId));
  assert.equal(session.vehicleId, s.vehicleLoc1, "a car was picked");
  assert.equal(session.instructorId, s.user.instructor);

  // Someone else can't take it now.
  const [b] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentB));
  await assert.rejects(bookSlot(s.tenantId, list.slots[0].id, b, s.user.studentB), (e: any) => e instanceof SlotError && e.status === 409);
});

test("limits: at most N upcoming lessons; the office's busy time hides a slot", async () => {
  // Booking A's classroom lesson plus the driving lesson make 2.
  await db.update(tenants).set({ studentMaxFutureBookings: 2 } as any).where(eq(tenants.id, s.tenantId));
  const capped = await slotsFor();
  assert.equal(capped.blocked.code, "MAX_BOOKINGS");
  assert.deepEqual(capped.slots, []);
  await db.update(tenants).set({ studentMaxFutureBookings: 3 } as any).where(eq(tenants.id, s.tenantId));

  // The office books the instructor into one slot's time some other way.
  const list = await slotsFor("studentB", s.enrollmentB);
  const target = list.slots[0];
  await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "BTW_PRACTICE", capacity: 1,
    startAt: new Date(target.startAt), endAt: new Date(target.endAt), status: "SCHEDULED",
  } as any);
  const again = await slotsFor("studentB", s.enrollmentB);
  assert.ok(!again.slots.some((x: any) => x.id === target.id));
});

test("cancelling reopens the slot and returns the hours; rescheduling moves the lesson", async () => {
  const lesson = (await db.select().from(bookings).where(eq(bookings.enrollmentId, s.enrollmentA)))
    .find((b) => b.status === "BOOKED" && b.creditType === "DRIVE")!;
  assert.ok(lesson);
  const cancelled = await call("studentA", "POST", `/bookings/${lesson.id}/cancel`, {});
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  const [slot] = await db.select().from(publishedSlots).where(eq(publishedSlots.sessionId, lesson.sessionId));
  assert.equal(slot, undefined, "no slot points at the cancelled lesson");
  const list = await slotsFor();
  assert.equal(list.remainingHours.BTW_PRACTICE, 5);
  const [session] = await db.select().from(scheduleSessions).where(eq(scheduleSessions.id, lesson.sessionId));
  assert.equal(session.status, "CANCELLED");

  const first = await call("studentA", "POST", `/student/slots/${list.slots[0].id}/book`, { enrollmentId: s.enrollmentA });
  assert.equal(first.status, 201);
  const moved = await call("studentA", "POST", `/student/slots/${list.slots[1].id}/book`, { enrollmentId: s.enrollmentA, rescheduleBookingId: first.body.bookingId });
  assert.equal(moved.status, 201, JSON.stringify(moved.body));
  assert.equal(moved.body.rescheduled.bookingId, first.body.bookingId);
  assert.equal(moved.body.rescheduled.fee, null, "outside the late-change window");
  const [reopened] = await db.select().from(publishedSlots).where(eq(publishedSlots.id, list.slots[0].id));
  assert.equal(reopened.status, "OPEN");
  assert.equal((await slotsFor()).remainingHours.BTW_PRACTICE, 4);
});

test("withdrawn slots disappear; booked ones can't be withdrawn", async () => {
  const list = await slotsFor("studentB", s.enrollmentB);
  const booked = (await db.select().from(publishedSlots).where(and(eq(publishedSlots.tenantId, s.tenantId), eq(publishedSlots.status, "BOOKED"))))[0];
  const w = await call("admin", "POST", "/slots/withdraw", { ids: [list.slots[0].id, booked.id] });
  assert.equal(w.body.withdrawn, 1);
  assert.ok(!(await slotsFor("studentB", s.enrollmentB)).slots.some((x: any) => x.id === list.slots[0].id));
});

test("storefront: sign in with an emailed code, see open times, book, list and cancel", async () => {
  const email = `${s.user.studentA}@access-test.local`.toLowerCase();
  const codeEmails = async () => (await db.select().from(emails).where(and(eq(emails.tenantId, s.tenantId), eq(emails.recipientEmail, email))).orderBy(desc(emails.id)))
    .filter((m) => /sign-in code/.test(m.subject));

  assert.equal((await pub("GET", "/student/enrollments")).status, 401);
  const unknown = await pub("POST", "/student/login-code", { email: "nobody@example.com" });
  assert.equal(unknown.status, 200, "same answer for unknown emails");
  assert.equal((await pub("POST", "/student/login-code", { email: "not-an-email" })).status, 400);

  assert.equal((await pub("POST", "/student/login-code", { email: email.toUpperCase() })).status, 200);
  const sent = await codeEmails();
  assert.equal(sent.length, 1, JSON.stringify(await db.select({ to: emails.recipientEmail, subject: emails.subject }).from(emails).where(eq(emails.tenantId, s.tenantId))));
  const code = /is (\d{6})/.exec(sent[0].body)![1];
  assert.equal((await pub("POST", "/student/session", { email, code: code === "000000" ? "111111" : "000000" })).status, 401);
  const session = await pub("POST", "/student/session", { email, code });
  assert.equal(session.status, 200, JSON.stringify(session.body));
  const token = session.body.token;
  assert.equal((await pub("POST", "/student/session", { email, code })).status, 401, "a code works once");

  const mine = await pub("GET", "/student/enrollments", undefined, token);
  assert.deepEqual(mine.body.enrollments.map((e: any) => e.id), [s.enrollmentA]);
  assert.equal(mine.body.enrollments[0].hours.find((h: any) => h.type === "BTW_PRACTICE").remaining, 4);

  const open = await pub("GET", `/student/slots?enrollmentId=${s.enrollmentA}`, undefined, token);
  assert.ok(open.body.slots.length > 0);
  assert.equal((await pub("GET", `/student/slots?enrollmentId=${s.enrollmentB}`, undefined, token)).status, 404);
  const booked = await pub("POST", `/student/slots/${open.body.slots[0].id}/book`, { enrollmentId: s.enrollmentA }, token);
  assert.equal(booked.status, 201, JSON.stringify(booked.body));

  const lessons = await pub("GET", "/student/lessons", undefined, token);
  const row = lessons.body.lessons.find((l: any) => l.bookingId === booked.body.bookingId);
  assert.equal(row.status, "BOOKED");
  assert.match(row.localTime, /AM|PM/);
  assert.ok("instructorName" in row);

  // Moving it: the lesson being moved doesn't count toward the limit.
  const moving = await pub("GET", `/student/slots?enrollmentId=${s.enrollmentA}&rescheduleBookingId=${row.bookingId}`, undefined, token);
  assert.equal(moving.status, 200, JSON.stringify(moving.body));
  assert.equal(moving.body.limits.futureBookings, open.body.limits.futureBookings);
  assert.equal((await pub("GET", `/student/slots?enrollmentId=${s.enrollmentA}&rescheduleBookingId=999999`, undefined, token)).status, 404);
  const cancel = await pub("POST", `/student/lessons/${row.bookingId}/cancel`, {}, token);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  const [slot] = await db.select().from(publishedSlots).where(eq(publishedSlots.id, open.body.slots[0].id));
  assert.equal(slot.status, "OPEN");

  // The parent signs in with their own email and sees the same student.
  assert.equal((await pub("POST", "/student/logout", {}, token)).status, 200);
  assert.equal((await pub("GET", "/student/enrollments", undefined, token)).status, 401, "signed out");
});

test("teens book a pair lesson slot; the second teen takes the free seat", async () => {
  const made = await call("admin", "POST", "/slots/publish", { locationId: s.loc1, componentType: "BTW_PAIR", fromDate: day(4), toDate: day(4) });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.durationMin, 120);
  assert.equal(made.body.created, 2, "08-10 and 10-12");
  const a = (await slotsFor()).slots.find((x: any) => x.componentType === "BTW_PAIR");
  const first = await call("studentA", "POST", `/student/slots/${a.id}/book`, { enrollmentId: s.enrollmentA });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const seat = (await slotsFor("studentB", s.enrollmentB)).slots.find((x: any) => x.id === a.id);
  assert.equal(seat.kind, "PAIR_SEAT");
  const second = await call("studentB", "POST", `/student/slots/${a.id}/book`, { enrollmentId: s.enrollmentB });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(second.body.sessionId, first.body.sessionId);
  assert.ok(!(await slotsFor("studentB", s.enrollmentB)).slots.some((x: any) => x.id === a.id), "full now");
});

test("settings validate the booking limits", async () => {
  assert.equal((await call("admin", "PATCH", "", { studentBookAheadDays: -1 })).status, 400);
  assert.equal((await call("admin", "PATCH", "", { studentMinNoticeHours: 1.5 })).status, 400);
  const ok = await call("admin", "PATCH", "", { studentBookAheadDays: 21, studentMinNoticeHours: 12, studentMaxFutureBookings: 4 });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.studentBookAheadDays, 21);
});
