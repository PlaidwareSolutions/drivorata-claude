// C: the Learn library's progress. Each staff member ticks off lessons; the
// owner sees the team. Progress in a practice school counts for the real
// school it copies, so practising and learning add up in one place.

import type { Express, RequestHandler } from "express";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { tenantMembers, tenants, trainingProgress, users } from "@shared/schema";
import { ALL_LESSON_KEYS } from "@shared/courses";
import { ROLE_GROUPS, requireTenantRole } from "../auth/tenant-access";
import { practiceFor } from "../practice/practice-school";

/** The real school for a school or its practice copy. */
async function realSchool(tenantId: number): Promise<number> {
  const [t] = await db.select({ id: tenants.id, of: tenants.practiceOfTenantId }).from(tenants).where(eq(tenants.id, tenantId));
  return t?.of ?? tenantId;
}

const markSchema = z.object({ lessonKey: z.string().refine((k) => ALL_LESSON_KEYS.includes(k), "Unknown lesson"), done: z.boolean() }).strict();

export function registerLearnRoutes(app: Express, isAuthenticated: RequestHandler) {
  // My finished lessons, and where my practice school is (if I belong to it).
  app.get("/api/tenants/:tenantId/learn", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const school = await realSchool(tenantId);
      const rows = await db.select({ k: trainingProgress.lessonKey }).from(trainingProgress)
        .where(and(eq(trainingProgress.tenantId, school), eq(trainingProgress.userId, access.userId)));
      const practice = school === tenantId ? await practiceFor(school) : null;
      let practiceId: number | null = school === tenantId ? null : tenantId;
      if (practice) {
        const [m] = await db.select({ id: tenantMembers.id }).from(tenantMembers)
          .where(and(eq(tenantMembers.tenantId, practice.id), eq(tenantMembers.userId, access.userId), eq(tenantMembers.active, true)));
        if (m) practiceId = practice.id;
      }
      res.json({ done: rows.map((r) => r.k), practiceTenantId: practiceId, inPractice: school !== tenantId });
    } catch (err) {
      console.error("[learn] load failed:", err);
      res.status(500).json({ message: "Couldn't load your lessons" });
    }
  });

  app.post("/api/tenants/:tenantId/learn", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const parsed = markSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: parsed.error.errors[0]?.message ?? "Invalid data" });
      const school = await realSchool(tenantId);
      const { lessonKey, done } = parsed.data;
      if (done) {
        await db.insert(trainingProgress).values({ tenantId: school, userId: access.userId, lessonKey }).onConflictDoNothing();
      } else {
        await db.delete(trainingProgress).where(and(eq(trainingProgress.tenantId, school), eq(trainingProgress.userId, access.userId), eq(trainingProgress.lessonKey, lessonKey)));
      }
      res.json({ ok: true });
    } catch (err) {
      console.error("[learn] save failed:", err);
      res.status(500).json({ message: "Couldn't save that" });
    }
  });

  // The owner's view of the team: who finished which lessons.
  app.get("/api/tenants/:tenantId/learn/team", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const school = await realSchool(tenantId);
      const members = await db.select({
        userId: tenantMembers.userId, role: tenantMembers.role, firstName: tenantMembers.firstName, lastName: tenantMembers.lastName,
        uFirst: users.firstName, uLast: users.lastName, email: users.email,
      }).from(tenantMembers).leftJoin(users, eq(users.id, tenantMembers.userId))
        .where(and(eq(tenantMembers.tenantId, school), eq(tenantMembers.active, true), inArray(tenantMembers.role, ["tenant_admin", "office_manager", "instructor"])));
      const done = await db.select({ userId: trainingProgress.userId, k: trainingProgress.lessonKey }).from(trainingProgress).where(eq(trainingProgress.tenantId, school));
      const people = new Map<string, { userId: string; name: string; roles: string[]; done: string[] }>();
      for (const m of members) {
        if (!m.userId) continue;
        const p = people.get(m.userId) ?? {
          userId: m.userId,
          name: [m.firstName || m.uFirst, m.lastName || m.uLast].filter(Boolean).join(" ") || m.email || "Staff member",
          roles: [], done: done.filter((d) => d.userId === m.userId).map((d) => d.k),
        };
        if (!p.roles.includes(m.role)) p.roles.push(m.role);
        people.set(m.userId, p);
      }
      res.json(Array.from(people.values()).sort((a, b) => a.name.localeCompare(b.name)));
    } catch (err) {
      console.error("[learn] team failed:", err);
      res.status(500).json({ message: "Couldn't load your team's progress" });
    }
  });
}
