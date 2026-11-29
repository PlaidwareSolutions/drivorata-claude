import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { storage } from "../storage";
import { ROLE_GROUPS, requireTenantRole } from "../auth/tenant-access";
import { filterToScope, inScope, scopeFor } from "../auth/location-scope";
import { extractObjectPath, objectStorage } from "../object-storage";
import { parseStudentKey, resolveStudentKey } from "../lib/student-key";
import { FORM_SOURCES, formValues, isValidSource } from "./sources";
import { MAX_TEMPLATE_BYTES, fillTemplate, inspectTemplate, mergeDocuments } from "./fill";

// DOC-1: admins upload the school's PDF forms, map their fields to student
// data, and print them filled from the student's profile.

/** Template bytes from object storage. Exported so tests can stand in for R2. */
export const templateFiles = {
  async read(fileUrl: string): Promise<Uint8Array | null> {
    const path = extractObjectPath(fileUrl);
    if (!path) return null;
    try {
      const obj = await objectStorage.readObject(path, MAX_TEMPLATE_BYTES);
      return obj ? new Uint8Array(obj.buffer) : null;
    } catch (err) {
      console.error("[Forms] could not read template:", err);
      return null;
    }
  },
};

const mappingSchema = z.object({
  pdfField: z.string().min(1).max(200).optional(),
  page: z.number().int().min(0).max(200).optional(),
  x: z.number().min(0).max(5000).optional(),
  y: z.number().min(0).max(5000).optional(),
  size: z.number().min(4).max(48).optional(),
  maxWidth: z.number().min(1).max(5000).optional(),
  source: z.string().min(1).max(500).refine(isValidSource, "Unknown data source"),
}).refine((m) => !!m.pdfField || (m.x != null && m.y != null), "Give a PDF field name, or x and y");

const templateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  fileUrl: z.string().min(1).max(500),
  fields: z.array(mappingSchema).max(500).optional(),
  packageIds: z.array(z.number().int().positive()).max(200).optional(),
  journeyStep: z.string().max(60).nullable().optional(),
  active: z.boolean().optional(),
});

export function registerFormRoutes(app: Express, isAuthenticated: RequestHandler) {
  const base = "/api/tenants/:tenantId";

  const loadPdf = async (fileUrl: string) => {
    const bytes = await templateFiles.read(fileUrl);
    if (!bytes) return { error: "The PDF couldn't be read. Upload it again." } as const;
    try {
      return { bytes, inspection: await inspectTemplate(bytes) } as const;
    } catch {
      return { error: "That file isn't a PDF we can read." } as const;
    }
  };

  app.get(`${base}/form-sources`, isAuthenticated, async (req: any, res) => {
    if (!(await requireTenantRole(req, res, parseInt(req.params.tenantId), ROLE_GROUPS.ADMIN))) return;
    res.json({ sources: FORM_SOURCES });
  });

  app.get(`${base}/form-templates`, isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      res.json(await storage.listFormTemplates(tenantId, { includeInactive: req.query.all === "1" }));
    } catch (err) {
      res.status(500).json({ message: "Failed to load forms" });
    }
  });

  app.post(`${base}/form-templates`, isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const parsed = templateSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid form", errors: parsed.error.errors });
      const fileUrl = extractObjectPath(parsed.data.fileUrl);
      if (!fileUrl) return res.status(400).json({ message: "Upload the PDF first" });
      const pdf = await loadPdf(fileUrl);
      if ("error" in pdf) return res.status(400).json({ message: pdf.error });
      const created = await storage.createFormTemplate({
        tenantId, name: parsed.data.name, description: parsed.data.description ?? null, fileUrl,
        fields: parsed.data.fields ?? [], packageIds: parsed.data.packageIds ?? [], journeyStep: parsed.data.journeyStep ?? null,
        createdBy: access.userId,
      });
      res.status(201).json({ ...created, inspection: pdf.inspection });
    } catch (err) {
      console.error("Failed to add form:", err);
      res.status(500).json({ message: "Failed to add form" });
    }
  });

  app.get(`${base}/form-templates/:id`, isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const t = await storage.getFormTemplate(parseInt(req.params.id), tenantId);
      if (!t) return res.status(404).json({ message: "Form not found" });
      const pdf = await loadPdf(t.fileUrl);
      res.json({ ...t, inspection: "error" in pdf ? null : pdf.inspection, fileProblem: "error" in pdf ? pdf.error : null });
    } catch (err) {
      res.status(500).json({ message: "Failed to load form" });
    }
  });

  app.patch(`${base}/form-templates/:id`, isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const parsed = templateSchema.partial().safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid form", errors: parsed.error.errors });
      const data: any = { ...parsed.data };
      if (data.fileUrl !== undefined) {
        data.fileUrl = extractObjectPath(data.fileUrl);
        if (!data.fileUrl) return res.status(400).json({ message: "Upload the PDF first" });
        const pdf = await loadPdf(data.fileUrl);
        if ("error" in pdf) return res.status(400).json({ message: pdf.error });
      }
      const updated = await storage.updateFormTemplate(parseInt(req.params.id), tenantId, data);
      if (!updated) return res.status(404).json({ message: "Form not found" });
      res.json(updated);
    } catch (err) {
      res.status(500).json({ message: "Failed to save form" });
    }
  });

  // Try a mapping on a sample enrollment without recording anything.
  app.post(`${base}/form-templates/:id/preview`, isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const t = await storage.getFormTemplate(parseInt(req.params.id), tenantId);
      if (!t) return res.status(404).json({ message: "Form not found" });
      const enrollment = await storage.getEnrollmentById(Number(req.body?.enrollmentId), tenantId);
      if (!enrollment || !inScope(await scopeFor(req, tenantId), enrollment.locationId)) return res.status(404).json({ message: "Enrollment not found" });
      const bytes = await templateFiles.read(t.fileUrl);
      if (!bytes) return res.status(400).json({ message: "The PDF couldn't be read. Upload it again." });
      const values = (await formValues(tenantId, enrollment.id))!;
      const { doc, problems } = await fillTemplate(bytes, t.fields, values);
      if (req.query.format === "json") return res.json({ values, problems });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="preview.pdf"`);
      res.setHeader("X-Form-Problems", String(problems.length));
      res.send(Buffer.from(await doc.save()));
    } catch (err) {
      console.error("Failed to preview form:", err);
      res.status(500).json({ message: "Failed to preview form" });
    }
  });

  /** Forms offered for an enrollment: active, and either for any package or this one. */
  const offeredFor = async (tenantId: number, packageId: number | null) =>
    (await storage.listFormTemplates(tenantId)).filter((t) => t.packageIds.length === 0 || (packageId != null && t.packageIds.includes(packageId)));

  // Profile: the forms for this student's enrollments, and what was printed.
  app.get(`${base}/students/:key/forms`, isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const key = await resolveStudentKey(parseStudentKey(String(req.params.key)), (id) => storage.getStudent(tenantId, id));
      if (!key) return res.status(404).json({ message: "Student not found" });
      const account = key.userId ? await storage.getUser(key.userId) : undefined;
      const rows = filterToScope(await scopeFor(req, tenantId), await storage.getStudentEnrollments(tenantId, { userId: key.userId, email: key.email ?? account?.email ?? null, studentId: key.studentId }));
      const offered: Record<number, Array<{ id: number; name: string; journeyStep: string | null }>> = {};
      for (const e of rows) offered[e.id] = (await offeredFor(tenantId, e.packageId)).map((t) => ({ id: t.id, name: t.name, journeyStep: t.journeyStep }));
      res.json({ offered, history: await storage.listFormGenerations(tenantId, rows.map((e) => e.id)) });
    } catch (err) {
      res.status(500).json({ message: "Failed to load forms" });
    }
  });

  // "Print forms": one filled PDF from one or more templates; recorded.
  app.post(`${base}/enrollments/:id/forms`, isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const enrollment = await storage.getEnrollmentById(parseInt(req.params.id), tenantId);
      if (!enrollment || !inScope(await scopeFor(req, tenantId), enrollment.locationId)) return res.status(404).json({ message: "Enrollment not found" });
      const ids = z.array(z.number().int().positive()).min(1).max(20).safeParse(req.body?.templateIds);
      if (!ids.success) return res.status(400).json({ message: "Pick at least one form" });
      const templates = [];
      for (const id of ids.data) {
        const t = await storage.getFormTemplate(id, tenantId);
        if (!t || !t.active) return res.status(404).json({ message: `Form ${id} not found` });
        templates.push(t);
      }
      const values = (await formValues(tenantId, enrollment.id))!;
      const docs = [];
      const problems: Array<{ form: string; field: string; message: string }> = [];
      for (const t of templates) {
        const bytes = await templateFiles.read(t.fileUrl);
        if (!bytes) return res.status(400).json({ message: `"${t.name}" couldn't be read. Upload it again.` });
        const filled = await fillTemplate(bytes, t.fields, values);
        docs.push(filled.doc);
        problems.push(...filled.problems.map((p) => ({ form: t.name, ...p })));
      }
      const pdf = await mergeDocuments(docs);
      const gen = await storage.createFormGeneration({
        tenantId, enrollmentId: enrollment.id, templateIds: templates.map((t) => t.id), templateNames: templates.map((t) => t.name),
        generatedBy: access.userId,
      });
      const fileName = `${enrollment.lastName}-${enrollment.firstName}-forms.pdf`.replace(/[^A-Za-z0-9._-]+/g, "_");
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${fileName}"`);
      res.setHeader("X-Form-Generation-Id", String(gen.id));
      res.setHeader("X-Form-Problems", String(problems.length));
      res.send(Buffer.from(pdf));
    } catch (err) {
      console.error("Failed to fill forms:", err);
      res.status(500).json({ message: "Failed to fill forms" });
    }
  });

  // Attach (or clear) the signed scan of a printed form.
  app.put(`${base}/form-generations/:id/signed`, isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const gen = await storage.getFormGeneration(parseInt(req.params.id), tenantId);
      const enrollment = gen ? await storage.getEnrollmentById(gen.enrollmentId, tenantId) : undefined;
      if (!gen || !enrollment || !inScope(await scopeFor(req, tenantId), enrollment.locationId)) return res.status(404).json({ message: "Not found" });
      const raw = req.body?.fileUrl;
      const fileUrl = raw === null ? null : extractObjectPath(String(raw ?? ""));
      if (raw !== null && !fileUrl) return res.status(400).json({ message: "Upload the scan first" });
      res.json(await storage.setFormGenerationSigned(gen.id, tenantId, fileUrl, access.userId));
    } catch (err) {
      res.status(500).json({ message: "Failed to save the signed copy" });
    }
  });
}
