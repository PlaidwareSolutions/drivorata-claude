// DOC-1: fill the school's PDF forms from student data.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-doc1";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "http";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { db } from "../db";
import { enrollments, tenantMembers } from "@shared/schema";
import { and } from "drizzle-orm";
import { templateFiles } from "../forms/routes";
import { fillTemplate, fitSize } from "../forms/fill";
import { formValues, usDate } from "../forms/sources";
import { startServer, seedSchool, type School, type FixtureUser } from "./fixtures/school-fixture";

let server: Server;
let baseUrl: string;
let s: School;
const files = new Map<string, Uint8Array>();
const url = () => `/objects/uploads/${randomUUID()}`;

/** A letter-size AcroForm like a state form: name, DOB, permit, a teen checkbox. */
async function acroForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  const add = (name: string, x: number, y: number, width: number) => form.createTextField(name).addToPage(page, { x, y, width, height: 16 });
  add("StudentName", 72, 700, 90);
  add("DOB", 300, 700, 100);
  add("Permit", 72, 660, 120);
  add("Instructor", 72, 620, 200);
  form.createCheckBox("Teen").addToPage(page, { x: 300, y: 660, width: 12, height: 12 });
  return doc.save();
}
async function flatForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

async function call(who: FixtureUser, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}/api/tenants/${s.tenantId}${path}`, {
    method, headers: s.as(who), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get("content-type") ?? "";
  const json = type.includes("json") ? await res.json() : null;
  const pdf = type.includes("pdf") ? new Uint8Array(await res.arrayBuffer()) : null;
  return { status: res.status, body: json, pdf, headers: res.headers };
}

let acroUrl: string;
let flatUrl: string;

before(async () => {
  ({ server, baseUrl } = await startServer());
  s = await seedSchool("doc1");
  templateFiles.read = async (u: string) => files.get(u) ?? null;
  acroUrl = url();
  flatUrl = url();
  files.set(acroUrl, await acroForm());
  files.set(flatUrl, await flatForm());
  await db.update(enrollments).set({ firstName: "Annabelle-Christina", lastName: "Montgomery-Vasquez", dateOfBirth: "2009-03-10" } as any).where(eq(enrollments.id, s.enrollmentA));
  await db.update(tenantMembers).set({ permitNumber: "TX-12345678", permitIssuedAt: "2026-05-01" } as any)
    .where(and(eq(tenantMembers.tenantId, s.tenantId), eq(tenantMembers.userId, s.user.studentA)));
});

after(async () => {
  try { await s.cleanup(); } catch (e) { console.error("teardown error:", e); }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const mapping = [
  { pdfField: "StudentName", source: "student.fullName" },
  { pdfField: "DOB", source: "student.dateOfBirth" },
  { pdfField: "Permit", source: "permit.number" },
  { pdfField: "Teen", source: "student.isTeen" },
  { pdfField: "Instructor", source: "literal:Office copy" },
];

test("values come from the student's records, in US date format", async () => {
  const v = (await formValues(s.tenantId, s.enrollmentA, new Date("2026-11-29T12:00:00Z")))!;
  assert.equal(v["student.fullName"], "Annabelle-Christina Montgomery-Vasquez");
  assert.equal(v["student.dateOfBirth"], "03/10/2009");
  assert.equal(v["student.age"], "17");
  assert.equal(v["student.isTeen"], "true");
  assert.equal(v["permit.number"], "TX-12345678");
  assert.equal(v["permit.issuedAt"], "05/01/2026");
  assert.equal(v["location.name"], "Plano");
  assert.match(v["location.address"], /Plano, TX 75023/);
  assert.equal(v["dates.today"], "11/29/2026");
  assert.equal(usDate(null), "");
});

test("AcroForm fields fill, long text shrinks to fit, checkboxes tick", async () => {
  const v = (await formValues(s.tenantId, s.enrollmentA))!;
  const { doc, problems } = await fillTemplate(files.get(acroUrl)!, [...mapping, { pdfField: "Nope", source: "student.email" }], v, { flatten: false });
  assert.deepEqual(problems.map((p) => p.field), ["Nope"]);
  const form = doc.getForm();
  assert.equal(form.getTextField("StudentName").getText(), "Annabelle-Christina Montgomery-Vasquez");
  assert.equal(form.getTextField("DOB").getText(), "03/10/2009");
  assert.equal(form.getCheckBox("Teen").isChecked(), true);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = fitSize(font, "Annabelle-Christina Montgomery-Vasquez", 10, 86);
  assert.ok(size < 10 && size >= 6, `shrunk to ${size}`);
  assert.equal(fitSize(font, "Ann", 10, 86), 10);
});

test("admins upload and map a form; bad files and sources are refused", async () => {
  assert.equal((await call("admin", "POST", "/form-templates", { name: "X", fileUrl: "https://evil.test/x.pdf" })).status, 400);
  assert.equal((await call("admin", "POST", "/form-templates", { name: "X", fileUrl: url() })).status, 400, "not uploaded");
  const junk = url();
  files.set(junk, new TextEncoder().encode("not a pdf"));
  assert.equal((await call("admin", "POST", "/form-templates", { name: "X", fileUrl: junk })).status, 400);
  assert.equal((await call("admin", "POST", "/form-templates", { name: "X", fileUrl: acroUrl, fields: [{ pdfField: "DOB", source: "student.ssn" }] })).status, 400);
  assert.equal((await call("admin", "POST", "/form-templates", { name: "X", fileUrl: acroUrl, fields: [{ source: "student.email" }] })).status, 400, "needs a field or a position");
  assert.equal((await call("instructor", "GET", "/form-templates")).status, 403);
  assert.equal((await call("studentA", "POST", "/form-templates", { name: "X", fileUrl: acroUrl })).status, 403);

  const made = await call("admin", "POST", "/form-templates", { name: "Permit application", fileUrl: acroUrl, fields: mapping });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(made.body.inspection.fields.map((f: any) => f.name).sort(), ["DOB", "Instructor", "Permit", "StudentName", "Teen"]);
  assert.deepEqual(made.body.inspection.pages, [{ width: 612, height: 792 }]);
  assert.equal(made.body.inspection.fields.find((f: any) => f.name === "Teen").type, "checkbox");

  const sources = await call("office", "GET", "/form-sources");
  assert.ok(sources.body.sources.some((x: any) => x.key === "permit.number"));
});

test("print forms: one merged, flattened letter PDF; recorded; signed scan attached", async () => {
  const list = await call("admin", "GET", "/form-templates");
  const permitForm = list.body.find((t: any) => t.name === "Permit application");
  const flat = await call("admin", "POST", "/form-templates", {
    name: "Certificate cover", fileUrl: flatUrl, packageIds: [s.packageId],
    fields: [{ page: 0, x: 72, y: 720, size: 14, source: "student.fullName" }, { page: 3, x: 1, y: 1, source: "school.name" }],
  });
  assert.equal(flat.status, 201, JSON.stringify(flat.body));
  const other = await call("admin", "POST", "/form-templates", { name: "Other package only", fileUrl: flatUrl, packageIds: [999999] });

  const offered = await call("admin", "GET", `/students/${s.user.studentA}/forms`);
  const names = offered.body.offered[s.enrollmentA].map((t: any) => t.name);
  assert.ok(names.includes("Permit application") && names.includes("Certificate cover"));
  assert.ok(!names.includes("Other package only"), "tied to another package");

  const printed = await call("office", "POST", `/enrollments/${s.enrollmentA}/forms`, { templateIds: [permitForm.id, flat.body.id] });
  assert.equal(printed.status, 200, JSON.stringify(printed.body));
  assert.ok(printed.pdf, "a PDF came back");
  assert.equal(printed.headers.get("x-form-problems"), "1", "the off-page position is reported, not fatal");
  const out = await PDFDocument.load(printed.pdf!);
  assert.equal(out.getPageCount(), 2);
  assert.deepEqual(out.getPages().map((p) => [p.getWidth(), p.getHeight()]), [[612, 792], [612, 792]]);
  assert.equal(out.getForm().getFields().length, 0, "flattened");

  const history = (await call("admin", "GET", `/students/${s.user.studentA}/forms`)).body.history;
  assert.equal(history.length, 1);
  assert.deepEqual(history[0].templateNames, ["Permit application", "Certificate cover"]);
  assert.equal(history[0].generatedBy, s.user.office);

  const scan = url();
  assert.equal((await call("admin", "PUT", `/form-generations/${history[0].id}/signed`, { fileUrl: "nope" })).status, 400);
  const signed = await call("admin", "PUT", `/form-generations/${history[0].id}/signed`, { fileUrl: scan });
  assert.equal(signed.status, 200);
  assert.equal(signed.body.signedFileUrl, scan);

  // Scope and refusals.
  assert.equal((await call("officeLoc1", "POST", `/enrollments/${s.enrollmentLoc2}/forms`, { templateIds: [permitForm.id] })).status, 404);
  assert.equal((await call("instructor", "POST", `/enrollments/${s.enrollmentA}/forms`, { templateIds: [permitForm.id] })).status, 403);
  assert.equal((await call("admin", "POST", `/enrollments/${s.enrollmentA}/forms`, { templateIds: [] })).status, 400);
  await call("admin", "PATCH", `/form-templates/${other.body.id}`, { active: false });
  assert.equal((await call("admin", "POST", `/enrollments/${s.enrollmentA}/forms`, { templateIds: [other.body.id] })).status, 404);

  const preview = await call("admin", "POST", `/form-templates/${permitForm.id}/preview?format=json`, { enrollmentId: s.enrollmentA });
  assert.equal(preview.body.values["permit.number"], "TX-12345678");
  assert.equal((await call("admin", "GET", `/students/${s.user.studentA}/forms`)).body.history.length, 1, "preview isn't recorded");
});
