// PERMIT-1: a family sends a permit photo and issue date from the storefront
// account; the date counts only once the office confirms it.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-permit1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../db";
import { enrollments, permitSubmissions, sessionChangeEmails as emails, tenantMembers, tenants } from "@shared/schema";
import { permitFiles, sniffImage, parseIssueDate } from "../permits";
import { familyFor } from "../family";
import { buildToday } from "../today";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
const files = new Map<string, Buffer>();
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1)]);

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  return { status: res.status, body: json, res };
}

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("permit1");
  permitFiles.configured = () => true;
  permitFiles.put = async (body) => { const k = `private/permits/00000000-0000-4000-8000-${String(files.size).padStart(12, "0")}`; files.set(k, body); return k; };
  permitFiles.stream = async (key, res) => { res.set("Content-Type", "image/jpeg").set("Cache-Control", "private, no-store").end(files.get(key)); };
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("image type comes from the bytes; dates are checked", () => {
  assert.equal(sniffImage(JPEG), "image/jpeg");
  assert.equal(sniffImage(Buffer.from("<svg onload=alert(1)>")), null);
  assert.equal(parseIssueDate("2026-05-01", "2026-11-30"), "2026-05-01");
  assert.throws(() => parseIssueDate("2027-01-01", "2026-11-30"));
  assert.throws(() => parseIssueDate("05/01/2026", "2026-11-30"));
});

test("storefront: send a permit photo; the office confirms it and the date counts", async () => {
  const [t] = await db.select().from(tenants).where(eq(tenants.id, s.tenantId));
  const email = `${s.user.studentA}@access-test.local`.toLowerCase();
  const json = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${baseUrl}/api/public/tenant/${t.slug}${path}`, {
      method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  assert.equal((await json("POST", "/student/login-code", { email })).status, 200);
  const [sent] = (await db.select().from(emails).where(and(eq(emails.tenantId, s.tenantId), eq(emails.recipientEmail, email))).orderBy(desc(emails.id)))
    .filter((m) => /sign-in code/.test(m.subject));
  const token = (await json("POST", "/student/session", { email, code: /is (\d{6})/.exec(sent.body)![1] })).body.token;
  const upload = async (q: string, body: Buffer, tok: string | undefined = token, type = "image/jpeg") => {
    const res = await fetch(`${baseUrl}/api/public/tenant/${t.slug}/student/permit?${q}`, {
      method: "POST", headers: { "content-type": type, ...(tok ? { "x-student-token": tok } : {}) }, body,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };

  assert.equal((await upload(`enrollmentId=${s.enrollmentA}&issuedAt=2026-05-01`, JPEG, "")).status, 401);
  assert.equal((await upload(`enrollmentId=${s.enrollmentB}&issuedAt=2026-05-01`, JPEG)).status, 404, "not this family's enrollment");
  assert.equal((await upload(`enrollmentId=${s.enrollmentA}&issuedAt=2999-01-01`, JPEG)).status, 400);
  assert.equal((await upload(`enrollmentId=${s.enrollmentA}&issuedAt=2026-05-01`, Buffer.from("<html>hi</html>"))).status, 415);

  const first = await upload(`enrollmentId=${s.enrollmentA}&issuedAt=2026-04-01`, JPEG);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const ok = await upload(`enrollmentId=${s.enrollmentA}&issuedAt=2026-05-01`, JPEG);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.permit.status, "PENDING");
  const rows = await db.select().from(permitSubmissions).where(eq(permitSubmissions.enrollmentId, s.enrollmentA)).orderBy(permitSubmissions.id);
  assert.deepEqual(rows.map((r) => r.status), ["REPLACED", "PENDING"], "a new photo replaces the one waiting");
  const pending = rows[1];

  // Nothing counts yet.
  const [member] = await db.select().from(tenantMembers).where(and(eq(tenantMembers.tenantId, s.tenantId), eq(tenantMembers.userId, s.user.studentA), eq(tenantMembers.role, "student")));
  const [enr] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentA));
  assert.ok(!member?.permitIssuedAt && !enr.permitIssuedAt);
  const fam = await familyFor(s.tenantId, email);
  const mine = fam.children.flatMap((c) => c.enrollments).find((e) => e.id === s.enrollmentA)!;
  assert.equal(mine.permit?.status, "PENDING");
  const step = mine.steps.find((x) => x.key === "PERMIT");
  if (step && step.status !== "done") assert.match(step.detail ?? "", /office is checking/);

  // The office sees it on Today and the profile, and can open the photo.
  const today = await buildToday(s.tenantId, null);
  assert.ok(today.permitsToCheck.some((p) => p.submissionId === pending.id));
  const photo = await fetch(`${baseUrl}/api/tenants/${s.tenantId}/permit-submissions/${pending.id}/photo`, { headers: s.as("admin") });
  assert.equal(photo.status, 200);
  assert.equal(photo.headers.get("cache-control"), "private, no-store");
  assert.equal((await fetch(`${baseUrl}/api/tenants/${s.tenantId}/permit-submissions/${pending.id}/photo`, { headers: s.as("studentA") })).status, 403);
  assert.equal((await call("instructor", "POST", `/permit-submissions/${pending.id}/review`, { decision: "confirm" })).status, 403);

  const confirmed = await call("admin", "POST", `/permit-submissions/${pending.id}/review`, { decision: "confirm", issuedAt: "2026-05-02" });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.status, "CONFIRMED");
  assert.equal((await call("admin", "POST", `/permit-submissions/${pending.id}/review`, { decision: "reject" })).status, 409);
  const [member2] = await db.select().from(tenantMembers).where(and(eq(tenantMembers.tenantId, s.tenantId), eq(tenantMembers.userId, s.user.studentA), eq(tenantMembers.role, "student")));
  const [enr2] = await db.select().from(enrollments).where(eq(enrollments.id, s.enrollmentA));
  assert.equal(member2?.permitIssuedAt ?? enr2.permitIssuedAt, "2026-05-02", "the office's date is saved");

  // A rejected photo goes back to the family with the office's note.
  assert.equal((await upload(`enrollmentId=${s.enrollmentA}&issuedAt=2026-05-01`, JPEG)).status, 201);
  const [waiting] = await db.select().from(permitSubmissions)
    .where(and(eq(permitSubmissions.enrollmentId, s.enrollmentA), eq(permitSubmissions.status, "PENDING")));
  const rejected = await call("admin", "POST", `/permit-submissions/${waiting.id}/review`, { decision: "reject", note: "Too blurry" });
  assert.equal(rejected.status, 200);
  const fam2 = await familyFor(s.tenantId, email);
  const p2 = fam2.children.flatMap((c) => c.enrollments).find((e) => e.id === s.enrollmentA)!.permit;
  assert.equal(p2?.status, "REJECTED");
  assert.equal(p2?.note, "Too blurry");
});
