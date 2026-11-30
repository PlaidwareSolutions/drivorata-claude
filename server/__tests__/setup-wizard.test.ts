// A1 + A2 + A6: the guided setup walks an empty school to bookable, using the
// same API calls the wizard makes; Texas templates create usable programs;
// Simple mode is on for a new school and the owner can turn it off.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-setup";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer, type Server } from "http";
import { AddressInfo } from "net";
import { eq, inArray } from "drizzle-orm";

import { registerRoutes } from "../routes";
import { db } from "../db";
import { users, tenants, tenantMembers, packages } from "@shared/schema";
import { TX_TEMPLATES, templateBody } from "../../client/src/lib/program-templates";

let server: Server;
let baseUrl: string;
let tenantId: number;
const ts = Date.now();
const owner = `setup-owner-${ts}`;
const office = `setup-office-${ts}`;
const head = (id: string) => ({ "Content-Type": "application/json", "x-test-user-id": id, "x-test-user-email": `${id}@setup-test.local` });
const call = async (method: string, path: string, body?: unknown, who = owner) => {
  const res = await fetch(`${baseUrl}/api/tenants/${tenantId}${path}`, { method, headers: head(who), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const steps = async () => Object.fromEntries((await call("GET", "/setup")).body.steps.map((s: any) => [s.key, s.done]));

before(async () => {
  const app = express();
  app.use(express.json());
  server = createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen({ port: 0, host: "127.0.0.1" }, () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const [t] = await db.insert(tenants).values({ name: `Setup School ${ts}`, slug: `setup-school-${ts}`, subscriptionStatus: "active" }).returning();
  tenantId = t.id;
  for (const id of [owner, office]) await db.insert(users).values({ id, email: `${id}@setup-test.local`, firstName: "Set", lastName: "Up" });
  await db.insert(tenantMembers).values([
    { tenantId, userId: owner, role: "tenant_admin", status: "ACTIVE", active: true, profileCompleted: true, firstName: "Sam", lastName: "Owner", phone: "2145550199" },
    { tenantId, userId: office, role: "office_manager", status: "ACTIVE", active: true },
  ]);
});

after(async () => {
  try {
    await db.delete(tenants).where(eq(tenants.id, tenantId));
    await db.delete(users).where(inArray(users.id, [owner, office]));
  } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((r) => server.close(() => r()));
});

test("A6: a new school starts in Simple mode; the owner can show every feature", async () => {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  assert.equal(t.simpleMode, true);
  assert.equal((await call("PATCH", "", { simpleMode: false })).status, 200);
  assert.equal((await call("PATCH", "", { simpleMode: "no" })).status, 400);
  const [after] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
  assert.equal(after.simpleMode, false);
});

test("A1: an empty school has every step to do", async () => {
  assert.deepEqual(await steps(), { school: false, location: false, program: false, instructor: false, vehicle: false, payments: false, publish: false });
});

test("A1: walking the steps marks each one done and ends bookable", async () => {
  assert.equal((await call("PATCH", "", { phone: "2145550100", email: "office@setup-test.local" })).status, 200);
  const loc = await call("POST", "/locations", { name: "Plano", address: "1 Main St", city: "Plano", state: "TX", zip: "75074" });
  assert.equal(loc.status, 201, JSON.stringify(loc.body));
  const teen = TX_TEMPLATES.find((t) => t.key === "teen-drive")!;
  const pkg = await call("POST", "/packages", templateBody(teen, "", 349));
  assert.equal(pkg.status, 201, JSON.stringify(pkg.body));
  assert.equal(pkg.body.price, 34900);
  assert.equal(pkg.body.driveHoursRequired, 14);
  // "I teach lessons myself": the owner adds the instructor role to themself.
  const me = await call("POST", "/members/invite", { email: `${owner}@setup-test.local`, role: "instructor", locationScope: "ALL", instructorType: "BOTH" });
  assert.equal(me.status, 201, JSON.stringify(me.body));
  // The owner's finished profile carries over: no "Complete your profile" stop.
  assert.equal(me.body.profileCompleted, true);
  assert.equal(me.body.firstName, "Sam");
  for (const day of [1, 2, 3, 4, 5]) {
    const r = await call("POST", "/availability", { instructorId: owner, locationId: loc.body.id, dayOfWeek: day, startTime: "09:00", endTime: "17:00", type: "BOTH" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  assert.equal((await call("POST", "/vehicles", { name: "White Corolla", plate: null, locationId: loc.body.id })).status, 201);
  assert.equal((await call("PUT", "/payment-settings", { cashEnabled: true })).status, 200);
  const d = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const pub = await call("POST", "/slots/publish", { locationId: loc.body.id, componentType: "BTW_PRACTICE", fromDate: d(1), toDate: d(14), dryRun: false });
  assert.equal(pub.status, 201, JSON.stringify(pub.body));
  assert.ok(pub.body.created > 0);
  assert.deepEqual(await steps(), { school: true, location: true, program: true, instructor: true, vehicle: true, payments: true, publish: true });
});

test("A2: every Texas template creates a program with its hours", async () => {
  for (const t of TX_TEMPLATES) {
    const r = await call("POST", "/packages", templateBody(t, `${t.title} ${ts}`, 100));
    assert.equal(r.status, 201, `${t.key}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.classroomHoursRequired, t.program.classroomHoursRequired);
    assert.equal(r.body.driveHoursRequired, t.program.driveHoursRequired);
    assert.equal(r.body.kind, t.program.kind);
    for (const [i, c] of t.components.entries()) {
      const cr = await call("POST", `/packages/${r.body.id}/components`, { ...c, sortOrder: i });
      assert.equal(cr.status, 201, `${t.key} component: ${JSON.stringify(cr.body)}`);
    }
  }
  assert.ok(TX_TEMPLATES.some((t) => t.components.some((c) => c.type === "ROAD_TEST")), "a road test template exists");
  const rows = await db.select().from(packages).where(eq(packages.tenantId, tenantId));
  assert.equal(rows.length, TX_TEMPLATES.length + 1);
  // A classroom template still needs a class group.
  assert.equal((await call("GET", "/setup")).body.needsClassGroup, true);
});

test("A1: office managers see setup progress too", async () => {
  assert.equal((await call("GET", "/setup", undefined, office)).status, 200);
});
