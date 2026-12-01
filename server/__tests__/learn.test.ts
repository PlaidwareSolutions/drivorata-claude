// C: the Learn library. Each staff member ticks off lessons; progress made in
// the practice school counts for the real school; the owner sees the team.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-learn";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer, type Server } from "http";
import { AddressInfo } from "net";
import { eq, inArray } from "drizzle-orm";

import { registerRoutes } from "../routes";
import { db } from "../db";
import { users, tenants, tenantMembers } from "@shared/schema";

let server: Server;
let baseUrl: string;
let schoolId: number;
let practiceId: number;
const ts = Date.now();
const owner = `learn-owner-${ts}`;
const teacher = `learn-teacher-${ts}`;
const head = (id: string) => ({ "Content-Type": "application/json", "x-test-user-id": id, "x-test-user-email": `${id}@learn-test.local` });
const call = async (method: string, tenantId: number, path: string, body?: unknown, who = owner) => {
  const res = await fetch(`${baseUrl}/api/tenants/${tenantId}${path}`, { method, headers: head(who), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

before(async () => {
  const app = express();
  app.use(express.json());
  server = createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((r) => server.listen({ port: 0, host: "127.0.0.1" }, () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const [s] = await db.insert(tenants).values({ name: `Learn School ${ts}`, slug: `learn-school-${ts}`, subscriptionStatus: "active" }).returning();
  schoolId = s.id;
  const [p] = await db.insert(tenants).values({ name: `Learn Practice ${ts}`, slug: `learn-practice-${ts}`, subscriptionStatus: "active", practiceOfTenantId: schoolId }).returning();
  practiceId = p.id;
  for (const id of [owner, teacher]) await db.insert(users).values({ id, email: `${id}@learn-test.local`, firstName: "Le", lastName: "Arn" });
  await db.insert(tenantMembers).values([
    { tenantId: schoolId, userId: owner, role: "tenant_admin", status: "ACTIVE", active: true, profileCompleted: true, firstName: "Olivia", lastName: "Owner" },
    { tenantId: schoolId, userId: teacher, role: "instructor", status: "ACTIVE", active: true, profileCompleted: true, firstName: "Ian", lastName: "Teach" },
    { tenantId: practiceId, userId: owner, role: "tenant_admin", status: "ACTIVE", active: true, profileCompleted: true },
  ]);
});

after(async () => {
  try {
    await db.delete(tenants).where(inArray(tenants.id, [practiceId, schoolId]));
    await db.delete(users).where(inArray(users.id, [owner, teacher]));
  } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((r) => server.close(() => r()));
});

test("a new person has nothing done and is told where their practice school is", async () => {
  const me = await call("GET", schoolId, "/learn");
  assert.equal(me.status, 200);
  assert.deepEqual(me.body, { done: [], practiceTenantId: practiceId, inPractice: false });
  const t = await call("GET", schoolId, "/learn", undefined, teacher);
  assert.equal(t.body.practiceTenantId, null, "not a member of the practice school");
});

test("ticking a lesson saves it; unknown lessons are refused; unticking removes it", async () => {
  assert.equal((await call("POST", schoolId, "/learn", { lessonKey: "add-program", done: true })).status, 200);
  assert.equal((await call("POST", schoolId, "/learn", { lessonKey: "add-program", done: true })).status, 200, "twice is fine");
  assert.equal((await call("POST", schoolId, "/learn", { lessonKey: "not-a-lesson", done: true })).status, 400);
  assert.equal((await call("POST", schoolId, "/learn", { lessonKey: "add-program", done: true, extra: 1 })).status, 400);
  assert.deepEqual((await call("GET", schoolId, "/learn")).body.done, ["add-program"]);
  await call("POST", schoolId, "/learn", { lessonKey: "add-program", done: false });
  assert.deepEqual((await call("GET", schoolId, "/learn")).body.done, []);
});

test("progress made in the practice school counts for the real school", async () => {
  assert.equal((await call("POST", practiceId, "/learn", { lessonKey: "publish-times", done: true })).status, 200);
  const inPractice = await call("GET", practiceId, "/learn");
  assert.deepEqual(inPractice.body, { done: ["publish-times"], practiceTenantId: practiceId, inPractice: true });
  assert.deepEqual((await call("GET", schoolId, "/learn")).body.done, ["publish-times"]);
});

test("the owner sees the team's progress; an instructor can't", async () => {
  await call("POST", schoolId, "/learn", { lessonKey: "my-day", done: true }, teacher);
  const team = await call("GET", schoolId, "/learn/team");
  assert.equal(team.status, 200);
  const byId = Object.fromEntries(team.body.map((p: any) => [p.userId, p]));
  assert.deepEqual(byId[teacher], { userId: teacher, name: "Ian Teach", roles: ["instructor"], done: ["my-day"] });
  assert.deepEqual(byId[owner].done, ["publish-times"]);
  assert.equal((await call("GET", schoolId, "/learn/team", undefined, teacher)).status, 403);
});
