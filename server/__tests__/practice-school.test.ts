// PRACTICE-1: a school's practice school copies its setup, fills the office's
// queues with made-up students, never emails them, and starts over on Reset
// keeping its id, address, API keys and staff.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-practice";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, eq, like } from "drizzle-orm";
import { db } from "../db";
import {
  enrollments, guardians, locations, permitSubmissions, publishedSlots, scheduleOfferings, tenantApiKeys, tenantMembers,
  tenantPaymentSettings, tenants, users,
} from "@shared/schema";
import { buildToday } from "../today";
import { familyFor } from "../family";
import { sendEmail } from "../email-service";
import { permitFiles } from "../permits";
import { startServer, seedSchool, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
let practiceId = 0;

const post = (path: string, who: Parameters<School["as"]>[0]) => fetch(`${baseUrl}${path}`, { method: "POST", headers: s.as(who) });
const get = (path: string, who: Parameters<School["as"]>[0]) => fetch(`${baseUrl}${path}`, { headers: s.as(who) });

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("practice");
  await db.update(tenants).set({ noShowFeeCents: 4000 }).where(eq(tenants.id, s.tenantId));
  await db.insert(tenantPaymentSettings).values({
    tenantId: s.tenantId, authnetEnabled: true, authnetMode: "production", authnetApiLoginId: "LIVE-LOGIN", authnetTransactionKey: "LIVE-KEY", cardProvider: "AUTHORIZE_NET",
  } as any);
  // Permit photos go to a store the test can see.
  permitFiles.configured = () => true;
  permitFiles.put = async () => "private/permits/00000000-0000-4000-8000-000000000001";
});

after(async () => {
  try {
    if (practiceId) {
      await db.delete(scheduleOfferings).where(eq(scheduleOfferings.tenantId, practiceId));
      await db.delete(tenants).where(eq(tenants.id, practiceId));
    }
    await db.delete(users).where(like(users.email, `practice.${practiceId}.%`));
    await s.cleanup();
  } catch (e) {
    console.error("teardown error:", e);
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("only an owner can make the practice school", async () => {
  assert.equal((await post(`/api/tenants/${s.tenantId}/practice`, "office")).status, 403);
  assert.equal((await post(`/api/tenants/${s.tenantId}/practice`, "instructor")).status, 403);
});

test("the owner makes it once; it copies the school and keeps live card keys out", async () => {
  const res = await post(`/api/tenants/${s.tenantId}/practice`, "admin");
  assert.equal(res.status, 201, await res.clone().text());
  const body = await res.json();
  practiceId = body.practice.id;
  assert.match(body.practice.slug, /-practice$/);

  const again = await post(`/api/tenants/${s.tenantId}/practice`, "admin");
  assert.equal(again.status, 200);
  assert.equal((await again.json()).practice.id, practiceId, "one practice school per school");

  const [t] = await db.select().from(tenants).where(eq(tenants.id, practiceId));
  assert.equal(t.practiceOfTenantId, s.tenantId);
  assert.equal(t.noShowFeeCents, 4000, "settings come along");

  const names = (await db.select().from(locations).where(eq(locations.tenantId, practiceId))).map((l) => l.name).sort();
  assert.deepEqual(names, ["Frisco", "Plano"]);

  const [pay] = await db.select().from(tenantPaymentSettings).where(eq(tenantPaymentSettings.tenantId, practiceId));
  assert.equal(pay.cashEnabled, true);
  assert.notEqual(pay.authnetTransactionKey, "LIVE-KEY", "live keys never reach a practice school");
  assert.equal(pay.authnetEnabled, false);

  const staff = await db.select().from(tenantMembers).where(eq(tenantMembers.tenantId, practiceId));
  assert.ok(staff.some((m) => m.userId === s.user.admin && m.role === "tenant_admin"), "the owner can switch to it");
  assert.ok(staff.some((m) => m.userId === s.user.office), "office staff too");
  assert.ok(!staff.some((m) => m.userId === s.user.instructor), "real instructors stay out");

  const info = await (await get(`/api/tenants/${s.tenantId}/practice`, "admin")).json();
  assert.equal(info.practice.id, practiceId);
  const pinfo = await (await get(`/api/tenants/${practiceId}/practice`, "admin")).json();
  assert.equal(pinfo.isPractice, true);
  assert.equal(pinfo.source.id, s.tenantId);
});

test("every office queue has someone in it", async () => {
  const today = await buildToday(practiceId, null);
  assert.ok(today.approvals.length >= 1, "waiting for approval");
  assert.ok(today.cash.length >= 1, "cash to confirm");
  assert.ok(today.noShowFees.length >= 1, "no-show fee to decide");
  assert.equal(today.noShowFees[0].amountCents, 4000, "the school's own fee");
  assert.ok(today.permitsToCheck.length >= 1, "permit to check");
  assert.ok(today.roadTestReady.length >= 1, JSON.stringify(today.roadTestReady));
  assert.ok(today.needsLesson.length >= 1, "hours left, nothing booked");
  assert.ok(today.sessions.length >= 1, "a lesson today");
  assert.ok(today.setup.every((st) => st.done), JSON.stringify(today.setup.filter((st) => !st.done)));

  const slots = await db.select().from(publishedSlots).where(eq(publishedSlots.tenantId, practiceId));
  assert.ok(slots.length >= 20, "open times families can book");
});

test("the sibling parent sees two children, one balance, a pair lesson and a note", async () => {
  const [g] = await db.select().from(guardians).where(and(eq(guardians.tenantId, practiceId), eq(guardians.name, "Karen Patel")));
  const fam = await familyFor(practiceId, g.email!);
  assert.deepEqual(fam.children.map((c) => c.firstName).sort(), ["Aria", "Rohan"]);
  const aria = fam.children.find((c) => c.firstName === "Aria")!;
  assert.ok(aria.enrollments[0].nextLesson, "the pair lesson tomorrow");
  assert.match(aria.enrollments[0].lastNote?.text ?? "", /lane changes/);
});

test("made-up people are never emailed", async () => {
  const [e] = await db.select().from(enrollments).where(eq(enrollments.tenantId, practiceId)).limit(1);
  const r = await sendEmail({ tenantId: practiceId, to: e.email, subject: "x", body: "y" } as any);
  assert.equal(r.status, "skipped_unsubscribed");
});

test("reset starts over and keeps the id, address, keys and staff", async () => {
  const [before] = await db.select().from(tenants).where(eq(tenants.id, practiceId));
  await db.insert(tenantApiKeys).values({ tenantId: practiceId, name: "Practice storefront", keyHash: "h", keyPrefix: "drv_pr" });
  // A tester's own enrollment, made while practising.
  await db.insert(enrollments).values({ tenantId: practiceId, firstName: "Tess", lastName: "Ter", email: "tester@example.com", status: "confirmed" } as any);
  const firstRun = (await db.select().from(enrollments).where(eq(enrollments.tenantId, practiceId))).map((e) => e.id);

  assert.equal((await post(`/api/tenants/${s.tenantId}/practice/reset`, "admin")).status, 400, "the real school can't be reset");
  const res = await post(`/api/tenants/${practiceId}/practice/reset`, "office");
  assert.equal(res.status, 200, await res.clone().text());

  const [after] = await db.select().from(tenants).where(eq(tenants.id, practiceId));
  assert.equal(after.slug, before.slug);
  assert.equal(after.practiceOfTenantId, s.tenantId);
  assert.equal((await db.select().from(tenantApiKeys).where(eq(tenantApiKeys.tenantId, practiceId))).length, 1, "keys kept");
  const staff = await db.select().from(tenantMembers).where(eq(tenantMembers.tenantId, practiceId));
  assert.ok(staff.some((m) => m.userId === s.user.admin && m.role === "tenant_admin"), "owner kept");

  const now = await db.select().from(enrollments).where(eq(enrollments.tenantId, practiceId));
  assert.equal(now.length, firstRun.length - 1, "made-up students back, the tester's enrollment gone");
  assert.ok(now.every((e) => !firstRun.includes(e.id)));
  assert.equal((await db.select().from(permitSubmissions).where(eq(permitSubmissions.tenantId, practiceId))).length, 1);

  const src = await db.select().from(enrollments).where(eq(enrollments.tenantId, s.tenantId));
  assert.equal(src.length, 3, "the real school is untouched");
});
