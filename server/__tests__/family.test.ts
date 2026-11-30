// FAM-1 / FAM-2: a family signs in on the storefront and sees each child,
// one balance and what needs them. A guardian linked to a student (MOD-2)
// sees that student even when the enrollment names another parent.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fam";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../db";
import { bookings, enrollments, packageComponents, scheduleSessions, sessionChangeEmails as emails, studentCharges, tenants } from "@shared/schema";
import { ensureGuardian, linkGuardian } from "../lib/guardians";
import { ensureStudent } from "../lib/students";
import { startServer, seedSchool, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let slug: string;
let parentEmail: string;

async function pub(method: string, path: string, body?: unknown, token?: string) {
  const res = await fetch(`${baseUrl}/api/public/tenant/${slug}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-student-token": token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : null };
}

async function signIn(raw: string): Promise<string> {
  const email = raw.toLowerCase();
  assert.equal((await pub("POST", "/student/login-code", { email })).status, 200);
  const [m] = (await db.select().from(emails).where(and(eq(emails.tenantId, s.tenantId), eq(emails.recipientEmail, email))).orderBy(desc(emails.id)))
    .filter((x) => /sign-in code/.test(x.subject));
  assert.ok(m, "a code was emailed");
  const code = /is (\d{6})/.exec(m.body)![1];
  const session = await pub("POST", "/student/session", { email, code });
  assert.equal(session.status, 200);
  return session.body.token;
}

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("fam");
  const [t] = await db.select().from(tenants).where(eq(tenants.id, s.tenantId));
  slug = t.slug;
  parentEmail = `${s.user.parentA}@access-test.local`;

  // Fixture enrollments predate MOD-1 hooks: give them student records.
  for (const id of [s.enrollmentA, s.enrollmentB]) {
    const [e] = await db.select().from(enrollments).where(eq(enrollments.id, id));
    const studentId = await ensureStudent(s.tenantId, e);
    await db.update(enrollments).set({ studentId }).where(eq(enrollments.id, id));
  }
  // Bob's enrollment names no parent, but the parent is linked as his guardian.
  const [bob] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentB));
  const g = await ensureGuardian(s.tenantId, { name: "Pat A", email: parentEmail });
  await linkGuardian(bob.studentId!, g!);

  // Ann had a lesson yesterday with a note, owes a no-show fee and has one booked tomorrow.
  const hour = 3600_000;
  const [past] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "BTW_PRACTICE", capacity: 1, bookedCount: 1,
    startAt: new Date(Date.now() - 24 * hour), endAt: new Date(Date.now() - 23 * hour),
  } as any).returning();
  const [next] = await db.insert(scheduleSessions).values({
    tenantId: s.tenantId, locationId: s.loc1, instructorId: s.user.instructor, type: "BTW_PRACTICE", capacity: 1, bookedCount: 1,
    startAt: new Date(Date.now() + 24 * hour), endAt: new Date(Date.now() + 25 * hour),
  } as any).returning();
  const [pb] = await db.insert(bookings).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, sessionId: past.id, status: "ATTENDED", creditType: "DRIVE", creditAmount: 1, instructorNote: "Great parking. Next: highway." } as any).returning();
  await db.insert(bookings).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, sessionId: next.id, status: "BOOKED", creditType: "DRIVE", creditAmount: 1 } as any);
  await db.insert(studentCharges).values({ tenantId: s.tenantId, enrollmentId: s.enrollmentA, bookingId: pb.id, type: "NO_SHOW", amountCents: 2500, status: "OWED" } as any);
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("signed out families get 401", async () => {
  assert.equal((await pub("GET", "/student/family")).status, 401);
});

test("a parent sees both children: one as typed parent, one as linked guardian", async () => {
  const token = await signIn(parentEmail);
  const fam = await pub("GET", "/student/family", undefined, token);
  assert.equal(fam.status, 200, JSON.stringify(fam.body));
  assert.equal(fam.body.isGuardian, true);
  assert.deepEqual(fam.body.children.map((c: any) => c.firstName).sort(), ["Ann", "Bob"]);
  const ann = fam.body.children.find((c: any) => c.firstName === "Ann");
  assert.equal(ann.isYou, false);
  assert.equal(ann.owedCents, 2500, "price paid, the no-show fee is owed");
  const e = ann.enrollments[0];
  assert.equal(e.lastNote.text, "Great parking. Next: highway.");
  assert.ok(e.nextLesson, "the booked lesson tomorrow");
  assert.equal(e.hoursLeft.drive, 10);
  assert.equal(fam.body.balanceCents, 2500);
  assert.ok(fam.body.needsYou.some((n: any) => n.kind === "pay" && /Ann/.test(n.text)));

  // The guardian link also opens Bob's enrollments for booking.
  const list = await pub("GET", "/student/enrollments", undefined, token);
  assert.ok(list.body.enrollments.some((x: any) => x.id === s.enrollmentB), "Bob's enrollment is reachable");
});

test("each program lists every journey step, and road test eligibility when it has a road test", async () => {
  const token = await signIn(parentEmail);
  const before = (await pub("GET", "/student/family", undefined, token)).body;
  const e0 = before.children.find((c: any) => c.firstName === "Ann").enrollments[0];
  assert.ok(e0.steps.length > 0);
  assert.equal(e0.steps.length, e0.step.total);
  assert.ok(e0.steps.filter((st: any) => st.status === "now").length <= 1);
  assert.ok(e0.steps.every((st: any) => typeof st.label === "string" && !("href" in st)));
  assert.equal(e0.roadTest, null, "no road test in this program yet");

  const [pc] = await db.insert(packageComponents).values({ tenantId: s.tenantId, packageId: s.packageId, type: "ROAD_TEST", hours: 1 } as any).returning();
  try {
    const fam = (await pub("GET", "/student/family", undefined, token)).body;
    const rt = fam.children.find((c: any) => c.firstName === "Ann").enrollments[0].roadTest;
    assert.ok(rt, JSON.stringify(fam.children[0].enrollments[0]));
    assert.equal(rt.eligible, false);
    assert.ok(rt.outstanding.length > 0);
    assert.ok("eligibleFrom" in rt && "amountOwedCents" in rt);
  } finally {
    await db.delete(packageComponents).where(eq(packageComponents.id, pc.id));
  }
});

test("a student sees only themselves", async () => {
  const token = await signIn(`${s.user.studentB}@access-test.local`);
  const fam = await pub("GET", "/student/family", undefined, token);
  assert.equal(fam.status, 200);
  assert.equal(fam.body.isGuardian, false);
  assert.deepEqual(fam.body.children.map((c: any) => [c.firstName, c.isYou]), [["Bob", true]]);
});

test("the school's journey steps, as worded for the public program pages", async () => {
  await db.update(tenants).set({ journeyConfig: { TEEN: { PERMIT: { label: "Get your permit" }, ROAD_TEST_ELIGIBLE: { hidden: true } } } as any }).where(eq(tenants.id, s.tenantId));
  try {
    const r = await pub("GET", "/journey-steps");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const teen = r.body.TEEN.map((x: any) => x.key);
    assert.ok(teen.includes("PERMIT") && !teen.includes("ROAD_TEST_ELIGIBLE"));
    assert.equal(r.body.TEEN.find((x: any) => x.key === "PERMIT").label, "Get your permit");
    assert.ok(r.body.ADULT.length > 0);
  } finally {
    await db.update(tenants).set({ journeyConfig: null } as any).where(eq(tenants.id, s.tenantId));
  }
});
