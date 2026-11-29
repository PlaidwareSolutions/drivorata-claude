// STU-2: journeys through the API: who sees them, overrides, step emails.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-stu2";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { auditEvents, bookings, enrollments, packageComponents, sessionChangeEmails as emails, tenants } from "@shared/schema";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json };
}
const stepEmails = async () => (await db.select().from(emails)
  .where(and(eq(emails.tenantId, s.tenantId), eq(emails.kind, "customer_journey_step"))));

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("stu2");
  await db.update(tenants).set({ requireEnrollmentApproval: true } as any).where(eq(tenants.id, s.tenantId));
  await db.insert(packageComponents).values([
    { tenantId: s.tenantId, packageId: s.packageId, type: "IN_CLASS", hours: 1 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_PRACTICE", hours: 2 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "BTW_OBSERVATION", hours: 2 },
    { tenantId: s.tenantId, packageId: s.packageId, type: "ROAD_TEST", hours: 1 },
  ] as any);
  // Paid, approved (confirmed), a 16-year-old, classroom attended (booking A).
  await db.update(bookings).set({ status: "ATTENDED", componentType: "IN_CLASS" } as any).where(eq(bookings.id, s.bookingA));
  await db.update(enrollments).set({ dateOfBirth: "2010-06-01" } as any).where(eq(enrollments.id, s.enrollmentA));
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("the teen, their parent and the office see step 4 of 8; others don't", async () => {
  const mine = await call("studentA", "GET", "/student/journeys");
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const j = mine.body.journeys.find((x: any) => x.enrollmentId === s.enrollmentA);
  assert.equal(j.summary, "Step 4 of 8: Upload your learner permit");
  assert.equal(j.packageName, "Teen");
  assert.equal(j.steps[0].override, undefined, "students don't see who overrode what");

  const parent = await call("parentA", "GET", "/student/journeys");
  assert.ok(parent.body.journeys.some((x: any) => x.enrollmentId === s.enrollmentA));
  assert.equal((await call("studentB", "GET", `/enrollments/${s.enrollmentA}/journey`)).status, 404);
  assert.equal((await call("officeLoc1", "GET", `/enrollments/${s.enrollmentLoc2}/journey`)).status, 404);
  assert.equal((await call("office", "GET", `/enrollments/${s.enrollmentA}/journey`)).body.current, 4);

  const profile = await call("admin", "GET", `/students/${s.user.studentA}/detail`);
  assert.equal(profile.body.journeys[s.enrollmentA].summary, "Step 4 of 8: Upload your learner permit");
});

test("entering the permit moves the journey on and, when the school opts in, emails the step", async () => {
  await call("admin", "PATCH", "", { journeyEmails: true });
  await call("studentA", "GET", "/student/journeys"); // records where things stand
  const before = (await stepEmails()).length;

  const saved = await call("studentA", "PATCH", "/my-profile", { firstName: "Student", lastName: "A", permitIssuedAt: "2026-09-01" });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await call("studentA", "PATCH", "/my-profile", { firstName: "Student", lastName: "A", permitIssuedAt: "2099-01-01" })).status, 400);
  const profile = await call("studentA", "GET", "/my-profile");
  assert.equal(profile.body.permitIssuedAt, "2026-09-01");

  const j = (await call("studentA", "GET", `/enrollments/${s.enrollmentA}/journey`)).body;
  assert.equal(j.summary, "Step 5 of 8: Book your next driving lesson");
  const sent = await stepEmails();
  assert.deepEqual(sent.slice(before).map((m) => m.recipientEmail.split("-")[1]).sort(), ["parentA", "studentA"], "the student and parent, once each");
  assert.match(sent[sent.length - 1].body, /completed "Learner permit"/);
  assert.match(sent[sent.length - 1].body, /Step 5 of 8: Book your next driving lesson/);

  // Looking again sends nothing new.
  await call("studentA", "GET", "/student/journeys");
  assert.equal((await stepEmails()).length, sent.length);
});

test("an admin overrides a step with a note; clearing it goes back to the records", async () => {
  const path = `/enrollments/${s.enrollmentA}/journey/DRIVING`;
  assert.equal((await call("admin", "PUT", path, { done: true })).status, 400, "a note is required");
  assert.equal((await call("office", "PUT", `/enrollments/${s.enrollmentA}/journey/NOPE`, { done: true, note: "x" })).status, 400);
  assert.equal((await call("instructor", "PUT", path, { done: true, note: "x" })).status, 403);
  assert.equal((await call("studentA", "PUT", path, { done: true, note: "x" })).status, 403);

  const o = await call("office", "PUT", path, { done: true, note: "Hours done at a previous school" });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  assert.equal(o.body.current, 6);
  assert.equal(o.body.steps[4].override.note, "Hours done at a previous school");
  const audit = await db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, s.tenantId), eq(auditEvents.action, "journey_step_override")));
  assert.equal(audit.length, 1);

  const cleared = await call("admin", "PUT", path, { done: null });
  assert.equal(cleared.body.current, 5);
});

test("a school rewords steps in settings; bad wording is refused", async () => {
  assert.equal((await call("admin", "PATCH", "", { journeyConfig: { TEEN: { NOPE: { label: "x" } } } })).status, 400);
  assert.equal((await call("admin", "PATCH", "", { journeyEmails: "yes" })).status, 400);
  const ok = await call("admin", "PATCH", "", { journeyConfig: { TEEN: { DRIVING: { action: "Call us to book a drive" } } } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await call("studentA", "GET", `/enrollments/${s.enrollmentA}/journey`)).body.summary, "Step 5 of 8: Call us to book a drive");
});

test("an instructor sees the journey without what's owed", async () => {
  await db.update(tenants).set({ journeyConfig: null } as any).where(eq(tenants.id, s.tenantId));
  const { storage } = await import("../storage");
  await storage.createCharge({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, type: "MANUAL", amountCents: 2500, description: "t" });
  await call("admin", "PUT", `/enrollments/${s.enrollmentA}/journey/DRIVING`, { done: true, note: "ok" });
  await call("admin", "PUT", `/enrollments/${s.enrollmentA}/journey/ROAD_TEST_ELIGIBLE`, { done: false, note: "Waiting on paperwork" });
  const office = (await call("admin", "GET", `/enrollments/${s.enrollmentA}/journey`)).body;
  assert.equal(office.current, 6);
  const instr = await call("instructor", "GET", `/enrollments/${s.enrollmentA}/journey`);
  assert.equal(instr.status, 200, JSON.stringify(instr.body));
  assert.ok(!/\$|owe/i.test(JSON.stringify(instr.body.steps.map((x: any) => [x.detail, x.action]))), JSON.stringify(instr.body.steps[5]));
});
