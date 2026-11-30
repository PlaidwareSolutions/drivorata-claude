import { familyFor } from "../family";
import type { Express, RequestHandler } from "express";
import crypto from "crypto";
import { and, desc, eq, gt, gte, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { publishedSlots, studentPortalTokens, type Enrollment } from "@shared/schema";
import { storage } from "../storage";
import { ROLE_GROUPS, canActOnEnrollment, requireTenantRole } from "../auth/tenant-access";
import { inScope, scopeFor } from "../auth/location-scope";
import { chargeLateChange, isLateChange } from "../lib/fees";
import { getClientIp } from "../lib/request";
import { SLOT_TYPES, SlotError, bookSlot, enrollmentsForEmail, lessonsFor, publishSlots, releaseSlotForSession, studentSlots, studentSlotsFor } from "./service";
import { notifyParents, type ParentNotice } from "../lib/parent-notify";

// SCH-4 routes: the office publishes slots; students book them in the admin
// SPA's student portal or, signed in with an emailed code, on the storefront
// (`/api/public/tenant/:slug/student/*`, see docs/headless-api.md §5).

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const YMD = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const publishSchema = z.object({
  locationId: z.number().int().positive(),
  instructorIds: z.array(z.string().min(1)).max(50).optional(),
  componentType: z.enum(SLOT_TYPES),
  fromDate: YMD,
  toDate: YMD,
  durationMin: z.number().int().min(30).max(480).optional(),
  days: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  earliest: HHMM.optional(),
  latest: HHMM.optional(),
  dryRun: z.boolean().optional(),
});

const singleSchema = z.object({
  locationId: z.number().int().positive(),
  instructorId: z.string().min(1),
  componentType: z.enum(SLOT_TYPES),
  startAt: z.coerce.date(),
  endAt: z.coerce.date(),
}).refine((b) => b.endAt > b.startAt, { message: "endAt must be after startAt", path: ["endAt"] });

function sendError(res: any, err: unknown, fallback: string) {
  if (err instanceof SlotError) return res.status(err.status).json({ message: err.message, code: err.code });
  console.error(`[Slots] ${fallback}:`, err);
  return res.status(500).json({ message: fallback });
}

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const CODE_MINUTES = 15;
const TOKEN_DAYS = 30;
const MAX_CODES_PER_HOUR = 5;
const MAX_ATTEMPTS = 5;

/** The storefront student's email, from X-Student-Token. */
export async function studentFromToken(tenantId: number, token: string | undefined): Promise<string | null> {
  if (!token || token.length < 20 || token.length > 200) return null;
  const [row] = await db.select().from(studentPortalTokens).where(and(
    eq(studentPortalTokens.tokenHash, sha(token)),
    eq(studentPortalTokens.tenantId, tenantId),
    isNull(studentPortalTokens.revokedAt),
    gt(studentPortalTokens.tokenExpiresAt, new Date()),
  ));
  return row?.email ?? null;
}

export function registerSlotRoutes(app: Express, isAuthenticated: RequestHandler, requireApiKey: RequestHandler) {
  // ===== Office: publish and manage slots =====

  app.get("/api/tenants/:tenantId/slots", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const from = req.query.from ? new Date(String(req.query.from)) : new Date();
      const to = req.query.to ? new Date(String(req.query.to)) : new Date(from.getTime() + 14 * 86400000);
      if (isNaN(from.getTime()) || isNaN(to.getTime())) return res.status(400).json({ message: "Invalid from/to" });
      const scope = await scopeFor(req, tenantId);
      const locationId = req.query.locationId ? Number(req.query.locationId) : null;
      const rows = (await db.select().from(publishedSlots).where(and(
        eq(publishedSlots.tenantId, tenantId),
        inArray(publishedSlots.status, req.query.status === "all" ? ["OPEN", "BOOKED", "WITHDRAWN"] : ["OPEN", "BOOKED"]),
        gte(publishedSlots.startAt, from),
        lt(publishedSlots.startAt, to),
      )).orderBy(publishedSlots.startAt))
        .filter((s) => inScope(scope, s.locationId) && (!locationId || s.locationId === locationId));
      const members = await storage.getTenantMembers(tenantId);
      const name = (id: string) => {
        const m = members.find((x) => x.userId === id && x.role === "instructor") ?? members.find((x) => x.userId === id);
        return m ? [m.firstName || m.user?.firstName, m.lastName || m.user?.lastName].filter(Boolean).join(" ") || id : id;
      };
      res.json(rows.map((s) => ({ ...s, instructorName: name(s.instructorId) })));
    } catch (err) {
      sendError(res, err, "Failed to load slots");
    }
  });

  app.post("/api/tenants/:tenantId/slots/publish", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const parsed = publishSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      const location = await storage.getLocation(parsed.data.locationId);
      if (!location || location.tenantId !== tenantId) return res.status(404).json({ message: "Location not found" });
      if (!inScope(await scopeFor(req, tenantId), location.id)) return res.status(403).json({ message: "That location is outside your access" });
      const tenant = await storage.getTenant(tenantId);
      const durationMin = parsed.data.durationMin
        ?? (parsed.data.componentType === "BTW_PAIR" ? tenant?.pairLessonMinutes ?? 120 : 60);
      const result = await publishSlots(tenantId, { ...parsed.data, durationMin, actorUserId: access.userId });
      res.status(parsed.data.dryRun ? 200 : 201).json({ ...result, durationMin });
    } catch (err) {
      sendError(res, err, "Failed to publish slots");
    }
  });

  app.post("/api/tenants/:tenantId/slots", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const parsed = singleSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      const b = parsed.data;
      const location = await storage.getLocation(b.locationId);
      if (!location || location.tenantId !== tenantId) return res.status(404).json({ message: "Location not found" });
      if (!inScope(await scopeFor(req, tenantId), location.id)) return res.status(403).json({ message: "That location is outside your access" });
      if (b.startAt < new Date()) return res.status(400).json({ message: "That time has passed" });
      const clash = await db.select().from(publishedSlots).where(and(
        eq(publishedSlots.tenantId, tenantId), eq(publishedSlots.instructorId, b.instructorId),
        inArray(publishedSlots.status, ["OPEN", "BOOKED"]), lt(publishedSlots.startAt, b.endAt), gt(publishedSlots.endAt, b.startAt),
      ));
      if (clash.length) return res.status(409).json({ message: "This instructor already has a slot then" });
      const [slot] = await db.insert(publishedSlots).values({ tenantId, ...b, status: "OPEN", createdBy: access.userId }).returning();
      res.status(201).json(slot);
    } catch (err) {
      sendError(res, err, "Failed to add slot");
    }
  });

  // Take open slots back to office-only. Booked ones stay; cancel the lesson instead.
  app.post("/api/tenants/:tenantId/slots/withdraw", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const ids = z.array(z.number().int().positive()).min(1).max(1000).safeParse(req.body?.ids);
      if (!ids.success) return res.status(400).json({ message: "ids is required" });
      const scope = await scopeFor(req, tenantId);
      const rows = (await db.select().from(publishedSlots).where(and(eq(publishedSlots.tenantId, tenantId), inArray(publishedSlots.id, ids.data))))
        .filter((s) => s.status === "OPEN" && inScope(scope, s.locationId));
      if (rows.length) {
        await db.update(publishedSlots).set({ status: "WITHDRAWN" })
          .where(and(inArray(publishedSlots.id, rows.map((s) => s.id)), eq(publishedSlots.status, "OPEN")));
      }
      res.json({ withdrawn: rows.length });
    } catch (err) {
      sendError(res, err, "Failed to withdraw slots");
    }
  });

  // ===== Student portal (admin SPA) =====

  const ownEnrollment = async (req: any, res: any, tenantId: number, enrollmentId: number): Promise<Enrollment | null> => {
    const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
    if (!access) return null;
    const enrollment = Number.isInteger(enrollmentId) ? await storage.getEnrollmentById(enrollmentId, tenantId) : undefined;
    if (!enrollment || !canActOnEnrollment(access, enrollment)) {
      res.status(404).json({ message: "Enrollment not found" });
      return null;
    }
    return enrollment;
  };

  app.get("/api/tenants/:tenantId/student/slots", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollment = await ownEnrollment(req, res, tenantId, Number(req.query.enrollmentId));
      if (!enrollment) return;
      res.json(await studentSlotsFor(tenantId, enrollment, Number(req.query.rescheduleBookingId) || undefined));
    } catch (err) {
      sendError(res, err, "Failed to load open times");
    }
  });

  app.post("/api/tenants/:tenantId/student/slots/:id/book", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollment = await ownEnrollment(req, res, tenantId, Number(req.body?.enrollmentId));
      if (!enrollment) return;
      const reschedule = req.body?.rescheduleBookingId ? Number(req.body.rescheduleBookingId) : undefined;
      const booked = await bookSlot(tenantId, parseInt(req.params.id), enrollment, req.user.claims.sub, { rescheduleBookingId: reschedule });
      await tellParents(tenantId, enrollment, reschedule ? "moved" : "booked", booked.sessionId, booked.bookingId, req.user.claims.email ?? null);
      res.status(201).json(booked);
    } catch (err) {
      sendError(res, err, "Failed to book");
    }
  });

  // FAM-3: parents hear about lessons a student books, moves or cancels.
  async function tellParents(tenantId: number, enrollment: Enrollment, kind: ParentNotice, sessionId: number, bookingId: number | null, actorEmail: string | null) {
    try {
      const session = await storage.getScheduleSession(sessionId, tenantId);
      if (!session) return;
      await notifyParents({ tenantId, enrollment, kind, startAt: session.startAt, locationId: session.locationId ?? null, actorEmail, sessionId, bookingId });
    } catch (err) {
      console.error("[FAM-3] parent notice failed:", err);
    }
  }

  // ===== Storefront: sign in with an emailed code =====

  const tenantOf = async (req: any, res: any) => {
    const tenant = await storage.getTenantBySlug(req.params.slug);
    if (!tenant || !tenant.active) {
      res.status(404).json({ message: "School not found" });
      return null;
    }
    return tenant;
  };

  app.post("/api/public/tenant/:slug/student/login-code", requireApiKey, async (req: any, res) => {
    try {
      const tenant = await tenantOf(req, res);
      if (!tenant) return;
      const email = z.string().trim().toLowerCase().email().max(254).safeParse(req.body?.email);
      if (!email.success) return res.status(400).json({ message: "Enter a valid email address", code: "INVALID_EMAIL" });
      // Same answer whether or not the email is known, so it can't be used to look people up.
      const ok = { sent: true, expiresInMinutes: CODE_MINUTES };
      const recent = await db.select().from(studentPortalTokens).where(and(
        eq(studentPortalTokens.tenantId, tenant.id), eq(studentPortalTokens.email, email.data),
        gt(studentPortalTokens.createdAt, new Date(Date.now() - 3600000)),
      ));
      if (recent.length >= MAX_CODES_PER_HOUR) return res.json(ok);
      if ((await enrollmentsForEmail(tenant.id, email.data)).length === 0) return res.json(ok);
      const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
      await db.insert(studentPortalTokens).values({
        tenantId: tenant.id, email: email.data, codeHash: sha(`${tenant.id}:${email.data}:${code}`),
        codeExpiresAt: new Date(Date.now() + CODE_MINUTES * 60000),
      });
      const { sendEmail } = await import("../email-service");
      await sendEmail({
        tenantId: tenant.id,
        to: email.data,
        subject: `${tenant.name}: your sign-in code`,
        body: `Your code to sign in and book lessons with ${tenant.name} is ${code}.\n\nIt works for ${CODE_MINUTES} minutes. If you didn't ask for it, you can ignore this email.`,
      });
      console.log(`[Slots] sign-in code sent for tenant ${tenant.id} from ${getClientIp(req)}`);
      res.json(ok);
    } catch (err) {
      sendError(res, err, "Failed to send the code");
    }
  });

  app.post("/api/public/tenant/:slug/student/session", requireApiKey, async (req: any, res) => {
    try {
      const tenant = await tenantOf(req, res);
      if (!tenant) return;
      const email = String(req.body?.email ?? "").trim().toLowerCase();
      const code = String(req.body?.code ?? "").trim();
      const refuse = () => res.status(401).json({ message: "That code didn't work. Ask for a new one.", code: "INVALID_CODE" });
      if (!email || !/^\d{6}$/.test(code)) return refuse();
      const [row] = await db.select().from(studentPortalTokens).where(and(
        eq(studentPortalTokens.tenantId, tenant.id), eq(studentPortalTokens.email, email),
        isNull(studentPortalTokens.tokenHash), isNull(studentPortalTokens.revokedAt),
        gt(studentPortalTokens.codeExpiresAt, new Date()),
      )).orderBy(desc(studentPortalTokens.createdAt)).limit(1);
      if (!row || row.attempts >= MAX_ATTEMPTS) return refuse();
      if (row.codeHash !== sha(`${tenant.id}:${email}:${code}`)) {
        await db.update(studentPortalTokens).set({ attempts: row.attempts + 1 }).where(eq(studentPortalTokens.id, row.id));
        return refuse();
      }
      const token = crypto.randomBytes(32).toString("base64url");
      const expiresAt = new Date(Date.now() + TOKEN_DAYS * 86400000);
      await db.update(studentPortalTokens).set({ tokenHash: sha(token), tokenExpiresAt: expiresAt, codeExpiresAt: new Date() })
        .where(eq(studentPortalTokens.id, row.id));
      res.json({ token, expiresAt: expiresAt.toISOString(), email });
    } catch (err) {
      sendError(res, err, "Failed to sign in");
    }
  });

  /** Signed-in storefront student: the email and the enrollments it may act for. */
  const storefrontStudent = async (req: any, res: any) => {
    const tenant = await tenantOf(req, res);
    if (!tenant) return null;
    const email = await studentFromToken(tenant.id, req.headers["x-student-token"] as string | undefined);
    if (!email) {
      res.status(401).json({ message: "Sign in again.", code: "STUDENT_SIGN_IN_REQUIRED" });
      return null;
    }
    return { tenant, email, enrollments: await enrollmentsForEmail(tenant.id, email) };
  };

  app.post("/api/public/tenant/:slug/student/logout", requireApiKey, async (req: any, res) => {
    try {
      const tenant = await tenantOf(req, res);
      if (!tenant) return;
      const token = String(req.headers["x-student-token"] ?? "");
      if (token) {
        await db.update(studentPortalTokens).set({ revokedAt: new Date() })
          .where(and(eq(studentPortalTokens.tenantId, tenant.id), eq(studentPortalTokens.tokenHash, sha(token))));
      }
      res.json({ signedOut: true });
    } catch (err) {
      sendError(res, err, "Failed to sign out");
    }
  });

  app.get("/api/public/tenant/:slug/student/enrollments", requireApiKey, async (req: any, res) => {
    try {
      const me = await storefrontStudent(req, res);
      if (!me) return;
      const packages = new Map((await storage.getPackages(me.tenant.id)).map((p) => [p.id, p.name]));
      const out = [];
      for (const e of me.enrollments.filter((x) => !["cancelled", "refunded"].includes(x.status ?? ""))) {
        const outstanding = await storage.getOutstandingComponents(e.id, me.tenant.id);
        out.push({
          id: e.id, status: e.status, studentFirstName: e.firstName, studentLastName: e.lastName, locationId: e.locationId,
          packageName: e.packageId ? packages.get(e.packageId) ?? null : null,
          hours: outstanding.components.map((c) => ({ type: c.type, required: c.requiredHours, booked: c.bookedHours, attended: c.attendedHours, remaining: c.remainingHours })),
        });
      }
      res.json({ email: me.email, enrollments: out });
    } catch (err) {
      sendError(res, err, "Failed to load enrollments");
    }
  });

  // FAM-2: the family view: each child's step, next lesson, instructor note,
  // hours left, one balance and what needs the family's attention.
  app.get("/api/public/tenant/:slug/student/family", requireApiKey, async (req: any, res) => {
    try {
      const me = await storefrontStudent(req, res);
      if (!me) return;
      res.json(await familyFor(me.tenant.id, me.email));
    } catch (err) {
      sendError(res, err, "Failed to load your family");
    }
  });

  const mine = (me: { enrollments: Enrollment[] }, id: unknown) => me.enrollments.find((e) => e.id === Number(id));

  app.get("/api/public/tenant/:slug/student/slots", requireApiKey, async (req: any, res) => {
    try {
      const me = await storefrontStudent(req, res);
      if (!me) return;
      const enrollment = mine(me, req.query.enrollmentId);
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      res.json(await studentSlotsFor(me.tenant.id, enrollment, Number(req.query.rescheduleBookingId) || undefined));
    } catch (err) {
      sendError(res, err, "Failed to load open times");
    }
  });

  app.post("/api/public/tenant/:slug/student/slots/:id/book", requireApiKey, async (req: any, res) => {
    try {
      const me = await storefrontStudent(req, res);
      if (!me) return;
      const enrollment = mine(me, req.body?.enrollmentId);
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      const reschedule = req.body?.rescheduleBookingId ? Number(req.body.rescheduleBookingId) : undefined;
      const actor = enrollment.userId ?? `storefront:${me.email}`;
      const booked = await bookSlot(me.tenant.id, parseInt(req.params.id), enrollment, actor, { rescheduleBookingId: reschedule });
      await tellParents(me.tenant.id, enrollment, reschedule ? "moved" : "booked", booked.sessionId, booked.bookingId, me.email);
      res.status(201).json(booked);
    } catch (err) {
      sendError(res, err, "Failed to book");
    }
  });

  app.get("/api/public/tenant/:slug/student/lessons", requireApiKey, async (req: any, res) => {
    try {
      const me = await storefrontStudent(req, res);
      if (!me) return;
      res.json({ lessons: await lessonsFor(me.tenant.id, me.enrollments.map((e) => e.id)) });
    } catch (err) {
      sendError(res, err, "Failed to load lessons");
    }
  });

  app.post("/api/public/tenant/:slug/student/lessons/:bookingId/cancel", requireApiKey, async (req: any, res) => {
    try {
      const me = await storefrontStudent(req, res);
      if (!me) return;
      const booking = await storage.getBooking(parseInt(req.params.bookingId), me.tenant.id);
      if (!booking || !mine(me, booking.enrollmentId)) return res.status(404).json({ message: "Lesson not found" });
      if (booking.status !== "BOOKED") return res.status(400).json({ message: "This lesson can't be cancelled" });
      const session = await storage.getScheduleSession(booking.sessionId, me.tenant.id);
      if (!session || new Date(session.startAt) <= new Date()) return res.status(400).json({ message: "This lesson has already started" });
      const result = await storage.cancelBookingAtomic({
        tenantId: me.tenant.id, bookingId: booking.id, reason: req.body?.reason ? String(req.body.reason).slice(0, 500) : "Cancelled online",
        windowHours: me.tenant.cancellationWindowHours ?? 24,
      });
      if (!result.ok) return res.status(400).json({ message: "This lesson can't be cancelled" });
      const enrollment = mine(me, booking.enrollmentId)!;
      const fee = isLateChange(me.tenant, session.startAt)
        ? await chargeLateChange(me.tenant, booking, "LATE_CANCEL", enrollment.userId ?? `storefront:${me.email}`)
        : null;
      await releaseSlotForSession(me.tenant.id, session.id);
      await tellParents(me.tenant.id, enrollment, "cancelled", session.id, booking.id, me.email);
      res.json({ cancelled: true, creditRestored: result.creditRestored, fee });
    } catch (err) {
      sendError(res, err, "Failed to cancel");
    }
  });
}
