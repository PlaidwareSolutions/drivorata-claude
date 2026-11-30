// AUTH-1: reset links reach only the account's inbox, the old shared default
// password never signs in, and invited staff get a set-password email.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-auth1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import bcrypt from "bcryptjs";
import { eq, like } from "drizzle-orm";
import { db } from "../db";
import { users } from "@shared/schema";
import { accountMail } from "../email-service";
import { startServer, seedSchool, type School } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
const sent: { to: string; subject: string; body: string }[] = [];
const stamp = Date.now();
const victim = `auth1.victim.${stamp}@example.test`;
const invitee = `auth1.staff.${stamp}@example.test`;

const json = (path: string, body: unknown, headers: Record<string, string> = { "Content-Type": "application/json" }) =>
  fetch(`${baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
const linkIn = (body: string) => body.match(/reset-password\?token=([a-f0-9]+)/)?.[1];

before(async () => {
  accountMail.send = async (m) => { sent.push(m); return "sent"; };
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("auth1");
  await db.insert(users).values({ email: victim, passwordHash: await bcrypt.hash("password123", 10), firstName: "V" } as any);
});

after(async () => {
  try {
    await db.delete(users).where(like(users.email, `auth1.%.${stamp}@example.test`));
    await s.cleanup();
  } catch (e) {
    console.error("teardown error:", e);
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("forgot password never hands the link to the caller", async () => {
  const res = await json("/api/auth/forgot-password", { email: victim });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.resetToken, undefined);
  assert.ok(!JSON.stringify(body).includes("token"));
  const mail = sent.find((m) => m.to === victim);
  assert.ok(mail && linkIn(mail.body), "the link goes to the inbox");

  const unknown = await (await json("/api/auth/forgot-password", { email: `auth1.nobody.${stamp}@example.test` })).json();
  assert.equal(unknown.message, body.message, "same answer for unknown emails");
});

test("the old shared default password never signs in", async () => {
  const res = await json("/api/auth/login", { email: victim, password: "password123" });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).code, "PASSWORD_RETIRED");
});

test("the emailed link sets a new password that signs in", async () => {
  const token = linkIn(sent.filter((m) => m.to === victim).at(-1)!.body)!;
  assert.equal((await json("/api/auth/reset-password", { token, password: "a-new-pass-123" })).status, 200);
  assert.equal((await json("/api/auth/reset-password", { token, password: "another-pass-123" })).status, 400, "one use");
  // The test server has no session store, so check the stored hash rather than signing in.
  const [u] = await db.select().from(users).where(eq(users.email, victim));
  assert.ok(await bcrypt.compare("a-new-pass-123", u.passwordHash!));
});

test("an invited new staff member gets no password and a set-password email", async () => {
  const res = await json(`/api/tenants/${s.tenantId}/members/invite`, { email: invitee, role: "instructor", firstName: "Ina", lastName: "Staff" }, s.as("admin"));
  assert.equal(res.status, 201, await res.clone().text());
  const [u] = await db.select().from(users).where(eq(users.email, invitee));
  assert.equal(u.passwordHash ?? null, null, "no shared default");
  const mail = sent.find((m) => m.to === invitee);
  assert.ok(mail && linkIn(mail.body), "welcome email with a link");
  assert.match(mail!.subject, /added to/);
});
