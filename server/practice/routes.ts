// PRACTICE-1: the office side of practice schools. A school's owner makes its
// practice school from Settings > School and can start it over at any time.

import type { Express, RequestHandler, Response } from "express";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { tenants } from "@shared/schema";
import { ROLE_GROUPS, requireTenantRole } from "../auth/tenant-access";
import { PracticeError, createPracticeSchool, practiceFor, resetPracticeSchool } from "./practice-school";

const OWNER = ["platform_admin", "tenant_admin"] as const;

function fail(res: Response, err: unknown, what: string) {
  if (err instanceof PracticeError) return res.status(err.status).json({ message: err.message });
  console.error(`[practice] ${what} failed:`, err);
  return res.status(500).json({ message: `Couldn't ${what} the practice school. Try again.` });
}

const brief = (t: { id: number; name: string; slug: string }) => ({ id: t.id, name: t.name, slug: t.slug });

export function registerPracticeRoutes(app: Express, isAuthenticated: RequestHandler) {
  // Is this a practice school, and does this school have one?
  app.get("/api/tenants/:tenantId/practice", isAuthenticated, async (req: any, res) => {
    const tenantId = parseInt(req.params.tenantId);
    if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
    const [t] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    if (!t) return res.status(404).json({ message: "School not found" });
    if (t.practiceOfTenantId) {
      const [src] = await db.select().from(tenants).where(eq(tenants.id, t.practiceOfTenantId));
      return res.json({ isPractice: true, source: src ? brief(src) : null, practice: null });
    }
    const p = await practiceFor(t.id);
    res.json({ isPractice: false, source: null, practice: p ? brief(p) : null });
  });

  // Make this school's practice school (owners only). Returns the existing one if made already.
  app.post("/api/tenants/:tenantId/practice", isAuthenticated, async (req: any, res) => {
    const tenantId = parseInt(req.params.tenantId);
    if (!(await requireTenantRole(req, res, tenantId, OWNER))) return;
    try {
      const { tenant, created } = await createPracticeSchool(tenantId, req.user.claims.sub);
      res.status(created ? 201 : 200).json({ practice: brief(tenant), created });
    } catch (err) {
      fail(res, err, "make");
    }
  });

  // Start the practice school over (owners and office staff of the practice school).
  app.post("/api/tenants/:tenantId/practice/reset", isAuthenticated, async (req: any, res) => {
    const tenantId = parseInt(req.params.tenantId);
    if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
    try {
      const t = await resetPracticeSchool(tenantId, req.user.claims.sub);
      res.json({ practice: brief(t) });
    } catch (err) {
      fail(res, err, "reset");
    }
  });
}
