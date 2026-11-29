process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-platform-create-school";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

// TEN-1: platform admins create a school from Platform > Tenants.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer, type Server } from "http";
import { AddressInfo } from "net";
import { eq, inArray, like } from "drizzle-orm";

import { registerRoutes } from "../routes";
import { db } from "../db";
import { users, tenants, tenantMembers, platformMembers } from "@shared/schema";

let server: Server;
let baseUrl: string;
const ts = Date.now();
const slugBase = `pcs-${ts}`;
const userIds = { admin: `pcs-admin-${ts}`, support: `pcs-support-${ts}`, plain: `pcs-plain-${ts}` };

const headers = (who: keyof typeof userIds) => ({
  "Content-Type": "application/json",
  "x-test-user-id": userIds[who],
  "x-test-user-email": `${userIds[who]}@pcs-test.local`,
});

const post = (who: keyof typeof userIds, body: unknown) =>
  fetch(`${baseUrl}/api/platform/tenants`, { method: "POST", headers: headers(who), body: JSON.stringify(body) });

before(async () => {
  const app = express();
  app.use(express.json());
  server = createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen({ port: 0, host: "127.0.0.1" }, () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const id of Object.values(userIds)) {
    await db.insert(users).values({ id, email: `${id}@pcs-test.local`, firstName: "T", lastName: "T" });
  }
  await db.insert(platformMembers).values([
    { userId: userIds.admin, role: "admin", active: true },
    { userId: userIds.support, role: "support", active: true },
  ]);
});

after(async () => {
  try {
    const made = await db.select({ id: tenants.id }).from(tenants).where(like(tenants.slug, `${slugBase}%`));
    if (made.length) {
      const ids = made.map((t) => t.id);
      await db.delete(tenantMembers).where(inArray(tenantMembers.tenantId, ids));
      await db.delete(tenants).where(inArray(tenants.id, ids));
    }
    await db.delete(platformMembers).where(inArray(platformMembers.userId, Object.values(userIds)));
    await db.delete(users).where(inArray(users.id, Object.values(userIds)));
  } catch (e) {
    console.error("teardown error:", e);
  }
  await new Promise<void>((r) => server.close(() => r()));
});

test("platform admin creates a school with an invited school admin", async () => {
  const res = await post("admin", {
    name: "Test Driving School",
    slug: `${slugBase}-a`,
    email: "office@example.com",
    phone: "972-555-0100",
    adminEmail: "Owner@Example.com",
  });
  assert.equal(res.status, 201, await res.clone().text());
  const tenant = await res.json();
  assert.equal(tenant.slug, `${slugBase}-a`);
  assert.equal(tenant.email, "office@example.com");

  const members = await db.select().from(tenantMembers).where(eq(tenantMembers.tenantId, tenant.id));
  assert.equal(members.length, 1, "only the invited admin; platform staff are not added as members");
  assert.equal(members[0].role, "tenant_admin");
  assert.equal(members[0].status, "INVITED");
  assert.equal(members[0].emailInvited, "owner@example.com");
  assert.equal(members[0].userId, null);

  const listed = await (await fetch(`${baseUrl}/api/platform/tenants`, { headers: headers("admin") })).json();
  assert.ok(listed.some((t: any) => t.id === tenant.id), "new school appears in the platform list");
});

test("without an admin email the school has no members", async () => {
  const res = await post("admin", { name: "No Admin School", slug: `${slugBase}-b` });
  assert.equal(res.status, 201, await res.clone().text());
  const tenant = await res.json();
  const members = await db.select().from(tenantMembers).where(eq(tenantMembers.tenantId, tenant.id));
  assert.equal(members.length, 0);
});

test("a taken slug is refused with 409", async () => {
  const res = await post("admin", { name: "Duplicate", slug: `${slugBase}-a` });
  assert.equal(res.status, 409);
});

test("bad slug and missing name are refused with 400", async () => {
  assert.equal((await post("admin", { name: "Bad Slug", slug: "Has Spaces!" })).status, 400);
  assert.equal((await post("admin", { slug: `${slugBase}-c` })).status, 400);
  assert.equal((await post("admin", { name: "Bad Email", slug: `${slugBase}-d`, adminEmail: "not-an-email" })).status, 400);
});

test("platform support and non-platform users cannot create schools", async () => {
  assert.equal((await post("support", { name: "Support Try", slug: `${slugBase}-e` })).status, 403);
  assert.equal((await post("plain", { name: "Plain Try", slug: `${slugBase}-f` })).status, 403);
  const made = await db.select().from(tenants).where(inArray(tenants.slug, [`${slugBase}-e`, `${slugBase}-f`]));
  assert.equal(made.length, 0);
});
