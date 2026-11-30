// LOCK-1: a suspended school (and its practice school) is locked out of the
// office, the instructor app and the storefront API; platform staff are not.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-school-lock";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import bcrypt from "bcryptjs";
import { createServer, type Server } from "http";
import { AddressInfo } from "net";
import { eq, inArray } from "drizzle-orm";

import { registerRoutes } from "../routes";
import { db } from "../db";
import { users, tenants, tenantMembers, platformMembers, tenantApiKeys } from "@shared/schema";
import { isSchoolLocked } from "../auth/school-lock";

let server: Server;
let baseUrl: string;
let schoolId: number;
let practiceId: number;
let otherId: number;
const ts = Date.now();
const slug = `lock-school-${ts}`;
const practiceSlug = `lock-practice-${ts}`;
const otherSlug = `lock-other-${ts}`;
const apiKey = `drv_live_lock${ts}abcdefghijklmnop`;

const ids = {
  platform: `lock-platform-${ts}`,
  admin: `lock-admin-${ts}`,
  instructor: `lock-instructor-${ts}`,
};

const as = (who: keyof typeof ids) => ({
  "Content-Type": "application/json",
  "x-test-user-id": ids[who],
  "x-test-user-email": `${ids[who]}@lock-test.local`,
});

async function get(path: string, who: keyof typeof ids) {
  return fetch(`${baseUrl}${path}`, { headers: as(who) });
}

async function setStatus(tenantId: number, status: string) {
  const res = await fetch(`${baseUrl}/api/platform/tenants/${tenantId}/billing`, {
    method: "PATCH",
    headers: as("platform"),
    body: JSON.stringify({ subscriptionStatus: status }),
  });
  assert.equal(res.status, 200, await res.clone().text());
}

before(async () => {
  const app = express();
  app.use(express.json());
  server = createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen({ port: 0, host: "127.0.0.1" }, () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const [school] = await db.insert(tenants).values({ name: `Lock School ${ts}`, slug, subscriptionStatus: "active" }).returning();
  schoolId = school.id;
  const [practice] = await db.insert(tenants).values({ name: `Lock Practice ${ts}`, slug: practiceSlug, subscriptionStatus: "active", practiceOfTenantId: schoolId }).returning();
  practiceId = practice.id;
  const [other] = await db.insert(tenants).values({ name: `Lock Other ${ts}`, slug: otherSlug, subscriptionStatus: "active" }).returning();
  otherId = other.id;

  for (const id of Object.values(ids)) {
    await db.insert(users).values({ id, email: `${id}@lock-test.local`, firstName: "Lock", lastName: "Test" });
  }
  await db.insert(platformMembers).values({ userId: ids.platform, role: "admin", active: true });
  for (const tenantId of [schoolId, practiceId, otherId]) {
    await db.insert(tenantMembers).values([
      { tenantId, userId: ids.admin, role: "tenant_admin", status: "ACTIVE", active: true },
      { tenantId, userId: ids.instructor, role: "instructor", status: "ACTIVE", active: true },
    ]);
  }
  await db.insert(tenantApiKeys).values({
    tenantId: schoolId, name: "lock", keyPrefix: apiKey.substring(0, 16), keyHash: await bcrypt.hash(apiKey, 4),
  });
});

after(async () => {
  try {
    await db.delete(tenants).where(inArray(tenants.id, [practiceId, schoolId, otherId]));
    await db.delete(platformMembers).where(eq(platformMembers.userId, ids.platform));
    await db.delete(users).where(inArray(users.id, Object.values(ids)));
  } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("isSchoolLocked follows the real school", () => {
  assert.equal(isSchoolLocked({ subscriptionStatus: "active" }), false);
  assert.equal(isSchoolLocked({ subscriptionStatus: "suspended" }), true);
  assert.equal(isSchoolLocked({ subscriptionStatus: "active" }, { subscriptionStatus: "suspended" }), true);
  assert.equal(isSchoolLocked({ subscriptionStatus: "canceled" }), false);
});

test("an active school works as before", async () => {
  assert.equal((await get(`/api/tenants/${schoolId}/locations`, "admin")).status, 200);
  assert.equal((await get(`/api/tenants/${schoolId}/instructor/my-day`, "instructor")).status, 200);
  const pub = await fetch(`${baseUrl}/api/public/tenant/${slug}`, { headers: { Authorization: `Bearer ${apiKey}` } });
  assert.equal(pub.status, 200, await pub.clone().text());
});

test("suspending locks office, instructor app, storefront and the practice school", async () => {
  await setStatus(schoolId, "suspended");
  try {
    const office = await get(`/api/tenants/${schoolId}/locations`, "admin");
    assert.equal(office.status, 403);
    assert.equal((await office.json()).code, "SCHOOL_SUSPENDED");

    const write = await fetch(`${baseUrl}/api/tenants/${schoolId}/locations`, {
      method: "POST", headers: as("admin"), body: JSON.stringify({ name: "Nope" }),
    });
    assert.equal(write.status, 403);

    assert.equal((await get(`/api/tenants/${schoolId}/instructor/my-day`, "instructor")).status, 403);
    assert.equal((await get(`/api/tenants/${practiceId}/locations`, "admin")).status, 403, "practice school locked too");

    // Storefront: by key and by slug.
    const keyed = await fetch(`${baseUrl}/api/public/tenant/${slug}`, { headers: { Authorization: `Bearer ${apiKey}` } });
    assert.equal(keyed.status, 403);
    assert.equal((await keyed.json()).code, "SCHOOL_SUSPENDED");
    assert.equal((await fetch(`${baseUrl}/api/public/me`, { headers: { Authorization: `Bearer ${apiKey}` } })).status, 403);
    assert.equal((await fetch(`${baseUrl}/api/public/tenant/${practiceSlug}/locations`)).status, 403);

    // The office can still read the school record to draw the lock screen.
    const rec = await get(`/api/tenants/${schoolId}`, "admin");
    assert.equal(rec.status, 200);
    assert.equal((await rec.json()).schoolLocked, true);
    const list = (await (await get(`/api/tenants`, "admin")).json()) as any[];
    const byId = new Map(list.map((m) => [m.tenant.id, m.schoolLocked]));
    assert.equal(byId.get(schoolId), true);
    assert.equal(byId.get(practiceId), true);
    assert.equal(byId.get(otherId), false);

    // Other schools are untouched.
    assert.equal((await get(`/api/tenants/${otherId}/locations`, "admin")).status, 200);
    assert.equal((await fetch(`${baseUrl}/api/public/tenant/${otherSlug}/locations`)).status, 200);

    // Platform staff still get in.
    assert.equal((await get(`/api/tenants/${schoolId}/locations`, "platform")).status, 200);
    const pt = await get(`/api/platform/tenants/${practiceId}`, "platform");
    assert.equal((await pt.json()).schoolLocked, true);
  } finally {
    await setStatus(schoolId, "active");
  }

  // Reactivated: everything is back.
  assert.equal((await get(`/api/tenants/${schoolId}/locations`, "admin")).status, 200);
  assert.equal((await get(`/api/tenants/${practiceId}/locations`, "admin")).status, 200);
  const pub = await fetch(`${baseUrl}/api/public/tenant/${slug}`, { headers: { Authorization: `Bearer ${apiKey}` } });
  assert.equal(pub.status, 200);
});

test("suspending only the practice school locks it but not the real school", async () => {
  await db.update(tenants).set({ subscriptionStatus: "suspended" }).where(eq(tenants.id, practiceId));
  try {
    assert.equal((await get(`/api/tenants/${practiceId}/locations`, "admin")).status, 403);
    assert.equal((await get(`/api/tenants/${schoolId}/locations`, "admin")).status, 200);
  } finally {
    await db.update(tenants).set({ subscriptionStatus: "active" }).where(eq(tenants.id, practiceId));
  }
});
