// PERMIT-1: storefront upload and office review routes (see ../permits.ts).
// Kept apart from permits.ts, which family.ts imports, to avoid an import cycle with slots.

import express, { type Express, type RequestHandler } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import { permitSubmissions, type PermitSubmission } from "@shared/schema";
import { ObjectNotFoundError, StorageNotConfiguredError } from "./object-storage/service";
import { enrollmentsForEmail } from "./slots/service";
import { studentFromToken } from "./slots/routes";
import { ROLE_GROUPS, requireTenantRole } from "./auth/tenant-access";
import { filterToScope, scopeFor } from "./auth/location-scope";
import { MAX_PERMIT_BYTES, PermitError, officePermit, permitFiles, publicPermit, reviewPermit, submitPermit } from "./permits";

const sendError = (res: any, err: unknown, fallback: string) => {
  if (err instanceof PermitError) return res.status(err.status).json({ message: err.message, code: err.code });
  if (err instanceof StorageNotConfiguredError) return res.status(503).json({ message: "Photo uploads aren't available right now.", code: "UPLOADS_NOT_CONFIGURED" });
  console.error(`[Permits] ${fallback}:`, err);
  return res.status(500).json({ message: fallback });
};

/** Office access to one submission, within the caller's locations. */
async function officeRow(req: any, res: any): Promise<{ tenantId: number; userId: string; row: PermitSubmission } | null> {
  const tenantId = parseInt(req.params.tenantId);
  const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
  if (!access) return null;
  const id = Number(req.params.id);
  const [row] = Number.isInteger(id) ? await db.select().from(permitSubmissions).where(and(eq(permitSubmissions.tenantId, tenantId), eq(permitSubmissions.id, id))) : [];
  const enrollment = row ? await storage.getEnrollmentById(row.enrollmentId, tenantId) : undefined;
  if (!row || !enrollment || filterToScope(await scopeFor(req, tenantId), [enrollment]).length === 0) {
    res.status(404).json({ message: "Not found" });
    return null;
  }
  return { tenantId, userId: access.userId, row };
}

export function registerPermitRoutes(app: Express, isAuthenticated: RequestHandler, requireApiKey: RequestHandler) {
  const raw = express.raw({ type: ["image/jpeg", "image/png", "image/webp", "application/octet-stream"], limit: MAX_PERMIT_BYTES });

  // Storefront: the photo is the request body; enrollmentId and issuedAt are query params.
  app.post("/api/public/tenant/:slug/student/permit", requireApiKey, (req, res, next) => {
    raw(req, res, (err?: any) => {
      if (err?.type === "entity.too.large") return res.status(413).json({ message: "The photo is too large. Try a smaller one.", code: "PHOTO_TOO_LARGE" });
      if (err) return next(err);
      next();
    });
  }, async (req: any, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const email = await studentFromToken(tenant.id, req.headers["x-student-token"] as string | undefined);
      if (!email) return res.status(401).json({ message: "Sign in again.", code: "STUDENT_SIGN_IN_REQUIRED" });
      const enrollment = (await enrollmentsForEmail(tenant.id, email)).find((e) => e.id === Number(req.query.enrollmentId));
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const row = await submitPermit(tenant.id, email, enrollment, req.query.issuedAt, body);
      res.status(201).json({ permit: publicPermit(row) });
    } catch (err) {
      sendError(res, err, "Could not send the permit");
    }
  });

  app.get("/api/tenants/:tenantId/permit-submissions/:id/photo", isAuthenticated, async (req: any, res) => {
    try {
      const me = await officeRow(req, res);
      if (!me) return;
      await permitFiles.stream(me.row.fileKey, res);
    } catch (err) {
      if (err instanceof ObjectNotFoundError) return res.status(404).json({ message: "Photo not found" });
      sendError(res, err, "Could not load the photo");
    }
  });

  app.post("/api/tenants/:tenantId/permit-submissions/:id/review", isAuthenticated, async (req: any, res) => {
    try {
      const me = await officeRow(req, res);
      if (!me) return;
      const row = await reviewPermit(me.tenantId, me.row.id, me.userId, {
        decision: req.body?.decision, issuedAt: req.body?.issuedAt, note: req.body?.note,
      });
      res.json(officePermit(row));
    } catch (err) {
      sendError(res, err, "Could not save");
    }
  });
}
