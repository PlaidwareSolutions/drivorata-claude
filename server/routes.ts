import type { Express, Request, Response, NextFunction } from "express";
import { createServer, type Server } from "http";
import { storage, getRolePriority } from "./storage";
import { setupAuth, isAuthenticated, registerAuthRoutes } from "./auth";
import {
  ROLE_GROUPS,
  requireTenantRole,
  getTenantAccess,
  canActOnEnrollment,
  ownsEnrollment,
  stripEnrollmentMoney,
  stripPackageMoney,
} from "./auth/tenant-access";
import { expandAvailabilityWindows, formatSessionTime } from "./lib/availability";
import { suggestSlots } from "./lib/slot-suggestions";
import { purposeProblem } from "@shared/vehicles";
import { checkDrivingDrop, checkPairJoin, loadDrivingResources, studentBusy, vehiclesFor } from "./scheduling/driving";
import { schoolLockGuard, publicSchoolLockGuard, getSchoolLock, getSchoolLocks, STOREFRONT_LOCK_MESSAGE, sendStorefrontLocked } from "./auth/school-lock";
import { locationScopeGuard, scopeFor, filterToScope, inScope, allowedLocationIds } from "./auth/location-scope";
import { getClientIp, getRequestBaseUrl, platformBaseUrl } from "./lib/request";
import { syncPortalHostname } from "./cloudflare/portal-hostnames";
import { registerObjectStorageRoutes, objectStorage, extractObjectPath } from "./object-storage";
import {
  insertTenantSchema,
  insertLocationSchema,
  insertPackageSchema,
  insertPackageComponentSchema,
  insertScheduleOfferingSchema,
  insertOfferingWaitlistSchema,
  insertTenantThemeSchema,
  insertEnrollmentSchema,
  insertVehicleSchema,
  insertInstructorAvailabilitySchema,
  insertScheduleSessionSchema,
  insertBookingSchema,
  insertPromotionSchema,
  insertTenantAnnouncementSchema,
  insertTestimonialSchema,
  type InsertTestimonial,
  insertFaqSchema,
  insertOnlineCourseSchema,
  tenants,
  enrollments,
  carts,
  tenantMembers,
  locations,
  packages,
  vehicles,
  scheduleSessions,
  bookings,
  payments,
  platformMembers,
  tenantApiKeys,
  users,
  type InsertPayment,
  type InsertEnrollment,
  type Cart,
  type InsertScheduleSession,
  type Payment,
} from "@shared/schema";
import bcrypt from "bcryptjs";
import { z } from "zod";
import crypto from "crypto";
import { buildOccurrences, checkAvailabilityCoverage } from "@shared/recurrence";
import {
  computeServiceFeeCents,
  isServiceFeeProvider,
  MAX_SERVICE_FEE_BPS,
  MAX_SERVICE_FEE_FLAT_CENTS,
} from "@shared/service-fee";
import { derivePackageChannels } from "@shared/schema";
import {
  CartCheckoutError,
  CartCheckoutErrorCode,
  cartCheckoutErrorBody,
  type CartCheckoutErrorBody,
} from "@shared/api-errors";
import { db } from "./db";
import { eq, and, or, gte, count, desc, sql, inArray, isNull, type SQL } from "drizzle-orm";
import { purgePreviewData } from "./demo-data";
import { affiliates as affiliatesTable, sessionActivityLog } from "@shared/schema";
import { createStripeCheckoutSession, testStripeConnection } from "./payments/stripe-adapter";
import { createPayPalOrder, capturePayPalOrder, testPayPalConnection } from "./payments/paypal-adapter";
import { handleResendWebhook } from "./resend-webhook";
import { handleStripeWebhook } from "./payments/stripe-webhook";
import { checkUnconfirmedPayments, recoverPayment, RecoveryError } from "./payments/payment-recovery";
import { describePurchase, purchaseItem } from "./payments/checkout-reference";
import { buildClassSchedule } from "./class-schedule";
import { getCheckoutStatus } from "./payments/checkout-status";
import { cardProviderReady, preferredCardProvider, startCardCheckout } from "./payments/card-checkout";
import { authnetMode, testAuthnetConnection } from "./payments/authorizenet-adapter";
import { handleAuthnetWebhook, redirectAuthnetReturn, renderAuthnetPayPage } from "./payments/authorizenet-checkout";
import { RefundError, refundEnrollment } from "./payments/refund";
import { handleInboundEmailWebhook } from "./inbound-email-webhook";
import { activateEnrollment, activateCart, confirmEnrollmentManually, approveEnrollment } from "./payments/activation-service";
import { sendEnrollmentReceived, sendEnrollmentReceivedForCart, sendPaymentReceived, fireAndForget, sendChargeNotice, TEMPLATE_DEFS, type EnrollmentEmailKey } from "./enrollment-emails";
import { recordCashForCharges, recordCashForBalance } from "./payments/complete-payment";
import type { StudentCharge } from "@shared/schema";
import { classDateLines, loadEnrollmentContext } from "./enrollment-context";
import { chargeLateChange, feesBlock, isLateChange, onAttendanceChange } from "./lib/fees";
import { eligibilityFor, roadTestBlock, rulesFor, toYmd } from "./lib/road-test";
import { buildToday, setupWizard } from "./today";
import { buildMyDay } from "./my-day";
import { listStudents } from "./students-list";
import { moneySummary } from "./money";
import { notifyParents, parentEmailsFor } from "./lib/parent-notify";
import { DEFAULT_STEPS, journeyFor, syncJourney, syncJourneySoon, STEP_KEYS } from "./lib/journey";
import { latestPermitSubmissions, officePermit, savePermitIssuedAt } from "./permits";
import { registerPracticeRoutes } from "./practice/routes";
import { registerLearnRoutes } from "./learn/routes";
import { registerPermitRoutes } from "./permit-routes";
import { groupStudents, parseStudentKey, resolveStudentKey } from "./lib/student-key";
import { guardiansForStudent } from "./lib/guardians";
import { emailWelcomeLink } from "./auth/password-links";
import { sendAdminEnrollmentNotification, sendCheckoutOwnerNotification } from "./admin-enrollment-notifications";
import { sendAdminContactNotification, sendContactConfirmationToSender, sendContactReplyEmail } from "./contact-message-notifications";
import { getEffectiveSender } from "./email-service";
import { insertTenantEmailTemplateSchema } from "@shared/schema";
import { registerPlatformRoutes } from "./platform-routes";
import { registerFormRoutes } from "./forms/routes";
import { registerSlotRoutes } from "./slots/routes";
import { offersFor, registerShopRoutes } from "./shop/add-ons";
import { ChargeError, registerStorefrontChargeRoutes, startChargesCheckout, programBalanceCents } from "./shop/charges";
import { releaseSlotForSession } from "./slots/service";
import {
  generateEnrollmentPurchasePDF,
  type PdfEnrollment,
  type PdfPayment,
  type PdfPackageSnapshot,
  type PdfCartCustomerSnapshot,
} from "./enrollment-pdf";
import {
  runStaleCreditRemindersForTenant,
  sendStaleCreditReminderForEnrollment,
  DEFAULT_INTERVAL_DAYS,
} from "./stale-credit-reminders";
import {
  runCartRemindersForTenant,
  sendCartReminderManual,
  verifyUnsubscribeToken,
  buildResumeUrl,
  DEFAULT_STAGE1_HOURS as CART_REMINDER_DEFAULT_STAGE1,
  DEFAULT_STAGE2_HOURS as CART_REMINDER_DEFAULT_STAGE2,
} from "./cart-reminders";
import swaggerUi from "swagger-ui-express";
import { openApiSpec } from "./openapi";
import { normalizePromoCode, priceLines, promoCodeError, promoCodeExists, promotionMetadata, paymentPromotion } from "./lib/promotions";

declare global {
  namespace Express {
    interface Request {
      tenantId?: number;
      userRole?: string;
      user?: { claims: { sub: string; email?: string } };
      apiKeyTenantId?: number;
    }
  }
}

// Normalize a request-body `locationPriceOverrides` map into a Map<locationId, cents|null>.
// Accepts: `{ "12": 9900, "13": null }` or `{ "12": "99.00" }` (dollars string converted by caller).
// Non-finite/negative values are dropped — the caller treats missing entries as "no override".
function parseLocationPriceOverrides(input: unknown): Map<number, number | null> {
  const out = new Map<number, number | null>();
  if (!input || typeof input !== "object") return out;
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const lid = Number(k);
    if (!Number.isFinite(lid) || lid <= 0) continue;
    if (v === null || v === undefined || v === "") {
      out.set(lid, null);
      continue;
    }
    const cents = Number(v);
    if (!Number.isFinite(cents) || cents < 0) continue;
    out.set(lid, Math.round(cents));
  }
  return out;
}

// Send a standardized cart/checkout 400 with a stable `code` and the existing
// human-readable `message`. Headless integrators branch on `code`.
function sendCartCheckoutError(
  res: Response,
  code: CartCheckoutErrorCode,
  message?: string,
  details?: Record<string, unknown>,
): Response {
  return res.status(400).json(cartCheckoutErrorBody(code, message, details));
}

// FIX-6
const AWAITING_APPROVAL_MESSAGE = "This enrollment is waiting for the school's approval. Lessons can be booked once it's approved.";

function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.userRole || !roles.includes(req.userRole)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    next();
  };
}

async function resolveTenantMiddleware(req: Request, res: Response, next: NextFunction) {
  const tenantIdHeader = req.headers["x-tenant-id"];
  if (tenantIdHeader) {
    const val = Array.isArray(tenantIdHeader) ? tenantIdHeader[0] : tenantIdHeader;
    req.tenantId = parseInt(val, 10);
  }
  next();
}

async function loadUserRole(req: Request, res: Response, next: NextFunction) {
  const user = req.user as any;
  if (user?.claims?.sub && req.tenantId) {
    const member = await storage.getTenantMember(req.tenantId, user.claims.sub);
    if (member) {
      req.userRole = member.role;
    }
  }
  next();
}

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const schedulingPreferencesSchema = z.object({
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  earliest: HHMM.optional(),
  latest: HHMM.optional(),
});

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  await setupAuth(app);
  registerAuthRoutes(app);
  // LOCK-1: suspended schools (and their practice schools) are locked out.
  // Mounted before every module that registers school or storefront routes.
  app.use("/api/tenants/:tenantId", schoolLockGuard);
  app.use("/api/public/tenant/:slug", publicSchoolLockGuard);
  registerObjectStorageRoutes(app, { requireAuth: isAuthenticated });
  registerPlatformRoutes(app);
  registerFormRoutes(app, isAuthenticated);
  registerSlotRoutes(app, isAuthenticated, requireApiKey);
  registerShopRoutes(app, isAuthenticated, requireApiKey);
  registerStorefrontChargeRoutes(app, requireApiKey);
  registerPermitRoutes(app, isAuthenticated, requireApiKey);
  registerPracticeRoutes(app, isAuthenticated);
  registerLearnRoutes(app, isAuthenticated);

  async function requireAffiliate(req: any, res: Response, next: NextFunction) {
    const userId = req.user?.claims?.sub;
    if (!userId) return res.status(401).json({ message: "Unauthorized" });
    const affiliate = await storage.getAffiliateByUserId(userId);
    if (!affiliate || affiliate.status !== "active") {
      return res.status(403).json({ message: "Active affiliate account required" });
    }
    req.affiliate = affiliate;
    next();
  }

  app.get("/api/affiliate/dashboard", isAuthenticated, requireAffiliate, async (req: any, res) => {
    try {
      const affiliate = req.affiliate;
      const stats = await storage.getAffiliateStats(affiliate.id);
      const settings = await storage.getMarketingProgramSettings();

      let effectiveRate = settings.recurringDefaultRate;
      let effectiveUpfront = settings.hybridDefaultUpfrontCents;
      let effectiveHybridRate = settings.hybridDefaultRecurringRate;
      let effectiveWholesale = settings.resellerDefaultWholesaleCents;

      if (affiliate.recurringRate !== null) effectiveRate = affiliate.recurringRate;
      if (affiliate.hybridUpfrontCents !== null) effectiveUpfront = affiliate.hybridUpfrontCents;
      if (affiliate.hybridRecurringRate !== null) effectiveHybridRate = affiliate.hybridRecurringRate;
      if (affiliate.resellerWholesaleCents !== null) effectiveWholesale = affiliate.resellerWholesaleCents;

      if (affiliate.tier === "silver") effectiveRate = affiliate.recurringRate ?? settings.tierSilverBonusRate;
      if (affiliate.tier === "gold") effectiveRate = affiliate.recurringRate ?? settings.tierGoldBonusRate;

      res.json({
        code: affiliate.code,
        referralLink: `${platformBaseUrl()}/?ref=${affiliate.code}`,
        commissionModel: affiliate.commissionModel,
        tier: affiliate.tier,
        activeSchools: stats.activeSchools,
        totalSchools: stats.totalReferrals,
        totalEarnedCents: stats.totalEarnedCents,
        pendingPayoutCents: stats.pendingCents,
        approvedPayoutCents: stats.approvedCents,
        recurringRate: effectiveRate,
        hybridUpfrontCents: effectiveUpfront,
        hybridRecurringRate: effectiveHybridRate,
        resellerWholesaleCents: effectiveWholesale,
        tierSilverThreshold: settings.tierSilverThreshold,
        tierGoldThreshold: settings.tierGoldThreshold,
      });
    } catch (error) {
      console.error("Error fetching affiliate dashboard:", error);
      res.status(500).json({ message: "Failed to fetch dashboard" });
    }
  });

  app.get("/api/affiliate/referrals", isAuthenticated, requireAffiliate, async (req: any, res) => {
    try {
      const referrals = await storage.getReferralsByAffiliate(req.affiliate.id);
      res.json(referrals);
    } catch (error) {
      console.error("Error fetching affiliate referrals:", error);
      res.status(500).json({ message: "Failed to fetch referrals" });
    }
  });

  app.get("/api/affiliate/commissions", isAuthenticated, requireAffiliate, async (req: any, res) => {
    try {
      const commissions = await storage.getCommissionsByAffiliate(req.affiliate.id, {
        status: req.query.status as string | undefined,
        period: req.query.period as string | undefined,
      });

      const enriched = await Promise.all(commissions.map(async (comm) => {
        let invoiceId: number | null = null;
        let invoiceAmountCents: number | null = null;
        let tenantName: string | null = null;

        const invoiceMatch = comm.description?.match(/Invoice #(\d+)/);
        if (invoiceMatch) {
          invoiceId = parseInt(invoiceMatch[1], 10);
          const invoice = await storage.getInvoice(invoiceId);
          if (invoice) {
            invoiceAmountCents = invoice.amountCents;
            const tenant = await storage.getTenant(invoice.tenantId);
            tenantName = tenant?.name || null;
          }
        }

        if (!tenantName && comm.referralId) {
          try {
            const referrals = await storage.getReferralsByAffiliate(req.affiliate.id);
            const ref = referrals.find(r => r.id === comm.referralId);
            if (ref) tenantName = ref.tenantName;
          } catch {}
        }

        return {
          ...comm,
          invoiceId,
          invoiceAmountCents,
          tenantName,
        };
      }));

      res.json(enriched);
    } catch (error) {
      console.error("Error fetching affiliate commissions:", error);
      res.status(500).json({ message: "Failed to fetch commissions" });
    }
  });

  app.get("/api/affiliate/payouts", isAuthenticated, requireAffiliate, async (req: any, res) => {
    try {
      const payouts = await storage.getPayoutsByAffiliate(req.affiliate.id);
      res.json(payouts);
    } catch (error) {
      console.error("Error fetching affiliate payouts:", error);
      res.status(500).json({ message: "Failed to fetch payouts" });
    }
  });

  // Serve the long-form headless-api integrator guide so the in-app
  // Reference Guide and external integrators can link directly to it.
  // MUST be registered before the /api/docs swagger-ui mount below, which
  // is an app.use() that catches all /api/docs/* subpaths.
  app.get("/api/headless-guide.md", async (_req, res) => {
    try {
      const fs = await import("fs/promises");
      const path = await import("path");
      const docPath = path.resolve(process.cwd(), "docs", "headless-api.md");
      const md = await fs.readFile(docPath, "utf-8");
      res.type("text/markdown; charset=utf-8").send(md);
    } catch (err) {
      res.status(404).type("text/plain").send("Headless API guide not found");
    }
  });

  app.use("/api/docs", swaggerUi.serve, swaggerUi.setup(openApiSpec, {
    customSiteTitle: "Drivorata API Docs",
    customCss: ".swagger-ui .topbar { display: none }",
  }));

  app.get("/api/docs.json", (_req, res) => {
    res.json(openApiSpec);
  });

  app.use("/api", resolveTenantMiddleware, loadUserRole);
  // SEC-4: staff limited to some locations can't open or change rows at
  // other locations, whatever the route (list routes filter separately).
  app.use("/api/tenants/:tenantId", locationScopeGuard);

  app.get("/api/tenants", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const memberships = await storage.getUserTenants(userId);
      const grouped = new Map<number, typeof memberships[0] & { roles: string[] }>();
      for (const m of memberships) {
        const existing = grouped.get(m.tenant.id);
        if (existing) {
          existing.roles.push(m.role);
          if (getRolePriority(m.role) < getRolePriority(existing.role)) {
            existing.role = m.role;
            Object.assign(existing, m, { tenant: existing.tenant, roles: existing.roles });
          }
        } else {
          grouped.set(m.tenant.id, { ...m, roles: [m.role] });
        }
      }
      // LOCK-1: tell the office which schools are suspended.
      const rows = Array.from(grouped.values());
      const locks = await getSchoolLocks(rows.map((r) => r.tenant.id));
      res.json(rows.map((r) => ({ ...r, schoolLocked: locks.get(r.tenant.id) === true })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch tenants" });
    }
  });

  app.post("/api/tenants", isAuthenticated, async (req: any, res) => {
    try {
      const data = insertTenantSchema.parse(req.body);
      if (data.slug) {
        const existing = await storage.getTenantBySlug(data.slug);
        if (existing) {
          return res.status(409).json({ message: "This URL slug is already taken. Please choose a different one." });
        }
      }
      const tenant = await storage.createTenant(data);
      await storage.createTenantMember({
        tenantId: tenant.id,
        userId: req.user.claims.sub,
        emailInvited: req.user.claims.email || null,
        role: "tenant_admin",
        status: "ACTIVE",
        locationScope: "ALL",
        profileCompleted: true,
        joinedAt: new Date(),
        active: true,
      });
      res.status(201).json(tenant);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      res.status(500).json({ message: "Failed to create tenant" });
    }
  });

  app.get("/api/tenants/check-slug", isAuthenticated, async (req: any, res) => {
    try {
      const slug = (req.query.slug as string || "").toLowerCase().trim();
      const excludeId = req.query.excludeId ? parseInt(req.query.excludeId as string) : null;
      if (!slug) return res.status(400).json({ message: "slug is required" });
      const existing = await storage.getTenantBySlug(slug);
      const available = !existing || (excludeId !== null && existing.id === excludeId);
      res.json({ slug, available });
    } catch {
      res.status(500).json({ message: "Failed to check slug" });
    }
  });

  app.get("/api/tenants/:id", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id as string);
      const userId = req.user.claims.sub;
      const access = await getTenantAccess(id, userId);
      if (!access) {
        const [pm] = await db.select().from(platformMembers).where(and(eq(platformMembers.userId, userId), eq(platformMembers.active, true)));
        if (!pm) return res.status(403).json({ message: "Forbidden" });
      }
      const tenant = await storage.getTenant(id);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      res.json({ ...tenant, schoolLocked: (await getSchoolLock(id)).locked });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch tenant" });
    }
  });

  app.get("/api/tenants/:tenantId/dashboard-stats", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;

      const access = await getTenantAccess(tenantId, userId);
      const [pmResult] = await db.select().from(platformMembers).where(and(eq(platformMembers.userId, userId), eq(platformMembers.active, true)));
      if (!access && !pmResult) {
        return res.status(403).json({ message: "Access denied" });
      }
      // School-wide numbers (revenue, recent enrollees' names and emails,
      // member counts) are for admins only. Instructors and students get
      // just their own `instructor` / `student` sections (SEC-1).
      const schoolWide = !!pmResult || !!access?.isAdmin;

      const now = new Date();
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(now.getDate() - 30);
      const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const todayEnd = new Date(todayStart);
      todayEnd.setDate(todayEnd.getDate() + 1);
      const weekEnd = new Date(todayStart);
      weekEnd.setDate(weekEnd.getDate() + 7);

      const locationId = req.query.locationId ? parseInt(req.query.locationId as string) : null;
      // SEC-4: a location-scoped office manager's counts cover only their locations.
      const scope = access ? allowedLocationIds(access) : null;
      if (locationId && !inScope(scope, locationId)) {
        return res.status(403).json({ message: "That location is outside your access" });
      }
      const scopeIds = !locationId && scope ? Array.from(scope) : null;
      const locCond = (col: any): SQL | undefined => {
        if (locationId) return eq(col, locationId);
        if (!scopeIds) return undefined;
        return scopeIds.length > 0 ? or(inArray(col, scopeIds), isNull(col)) : isNull(col);
      };
      const locFilter = locCond(enrollments.locationId);
      const sessLocFilter = locCond(scheduleSessions.locationId);
      const vehLocFilter = locCond(vehicles.locationId);

      const enrollWhere = locFilter
        ? and(eq(enrollments.tenantId, tenantId), locFilter)
        : eq(enrollments.tenantId, tenantId);

      const sessWhere = sessLocFilter
        ? and(eq(scheduleSessions.tenantId, tenantId), sessLocFilter)
        : eq(scheduleSessions.tenantId, tenantId);

      const [enrollmentCount] = await db.select({ count: count() }).from(enrollments).where(enrollWhere);
      const [memberCount] = await db.select({ count: count() }).from(tenantMembers).where(eq(tenantMembers.tenantId, tenantId));
      const [locationCount] = await db.select({ count: count() }).from(locations).where(
        scope ? and(eq(locations.tenantId, tenantId), inArray(locations.id, scope.size ? Array.from(scope) : [-1])) : eq(locations.tenantId, tenantId)
      );
      const [packageCount] = await db.select({ count: count() }).from(packages).where(eq(packages.tenantId, tenantId));
      const [vehicleCount] = await db.select({ count: count() }).from(vehicles).where(
        vehLocFilter ? and(eq(vehicles.tenantId, tenantId), vehLocFilter) : eq(vehicles.tenantId, tenantId)
      );
      const [sessionCount] = await db.select({ count: count() }).from(scheduleSessions).where(sessWhere);

      const bookingCountQuery = sessLocFilter
        ? db.select({ count: count() })
            .from(bookings)
            .innerJoin(scheduleSessions, eq(bookings.sessionId, scheduleSessions.id))
            .where(and(eq(bookings.tenantId, tenantId), sessLocFilter))
        : db.select({ count: count() })
            .from(bookings)
            .where(eq(bookings.tenantId, tenantId));
      const [bookingCount] = await bookingCountQuery;

      const enrollmentsByStatus = await db
        .select({ status: enrollments.status, count: count() })
        .from(enrollments)
        .where(enrollWhere)
        .groupBy(enrollments.status);

      const [recentEnrollments] = await db
        .select({ count: count() })
        .from(enrollments)
        .where(and(enrollWhere!, gte(enrollments.createdAt, thirtyDaysAgo)));

      const revenueResult = await db
        .select({ total: sql<string>`COALESCE(SUM(${payments.amountCents}), 0)` })
        .from(payments)
        .innerJoin(enrollments, eq(payments.enrollmentId, enrollments.id))
        .where(and(
          eq(payments.tenantId, tenantId),
          eq(payments.status, "COMPLETED" as any),
          ...(locFilter ? [locFilter] : [])
        ));
      const totalRevenue = parseInt(revenueResult[0]?.total || "0", 10);

      const [todaySessions] = await db
        .select({ count: count() })
        .from(scheduleSessions)
        .where(and(
          sessWhere!,
          gte(scheduleSessions.startAt, todayStart),
          sql`${scheduleSessions.startAt} < ${todayEnd}`
        ));

      const [weekSessions] = await db
        .select({ count: count() })
        .from(scheduleSessions)
        .where(and(
          sessWhere!,
          gte(scheduleSessions.startAt, todayStart),
          sql`${scheduleSessions.startAt} < ${weekEnd}`
        ));

      const upcomingSessions = await db
        .select({
          id: scheduleSessions.id,
          type: scheduleSessions.type,
          startAt: scheduleSessions.startAt,
          endAt: scheduleSessions.endAt,
          capacity: scheduleSessions.capacity,
          bookedCount: scheduleSessions.bookedCount,
          status: scheduleSessions.status,
          locationId: scheduleSessions.locationId,
          instructorId: scheduleSessions.instructorId,
        })
        .from(scheduleSessions)
        .where(and(
          sessWhere!,
          gte(scheduleSessions.startAt, todayStart),
          sql`${scheduleSessions.status} != 'CANCELLED'`
        ))
        .orderBy(scheduleSessions.startAt)
        .limit(10);

      const recentEnrollmentsList = await db
        .select({
          id: enrollments.id,
          firstName: enrollments.firstName,
          lastName: enrollments.lastName,
          email: enrollments.email,
          status: enrollments.status,
          createdAt: enrollments.createdAt,
          packageId: enrollments.packageId,
        })
        .from(enrollments)
        .where(enrollWhere)
        .orderBy(desc(enrollments.createdAt))
        .limit(10);

      const enrollmentsByMonth = await db
        .select({
          month: sql<string>`to_char(${enrollments.createdAt}, 'YYYY-MM')`,
          count: count(),
        })
        .from(enrollments)
        .where(and(enrollWhere!, gte(enrollments.createdAt, sql`NOW() - INTERVAL '6 months'`)))
        .groupBy(sql`to_char(${enrollments.createdAt}, 'YYYY-MM')`)
        .orderBy(sql`to_char(${enrollments.createdAt}, 'YYYY-MM')`);

      const instrSessWhere = sessLocFilter
        ? and(eq(scheduleSessions.tenantId, tenantId), eq(scheduleSessions.instructorId, userId), sessLocFilter)
        : and(eq(scheduleSessions.tenantId, tenantId), eq(scheduleSessions.instructorId, userId));

      const [myUpcomingSessionsCount] = await db
        .select({ count: count() })
        .from(scheduleSessions)
        .where(and(
          instrSessWhere!,
          gte(scheduleSessions.startAt, todayStart),
          sql`${scheduleSessions.status} != 'CANCELLED'`
        ));

      const [myTodaySessions] = await db
        .select({ count: count() })
        .from(scheduleSessions)
        .where(and(
          instrSessWhere!,
          gte(scheduleSessions.startAt, todayStart),
          sql`${scheduleSessions.startAt} < ${todayEnd}`
        ));

      const myUpcomingSessions = await db
        .select({
          id: scheduleSessions.id,
          type: scheduleSessions.type,
          startAt: scheduleSessions.startAt,
          endAt: scheduleSessions.endAt,
          capacity: scheduleSessions.capacity,
          bookedCount: scheduleSessions.bookedCount,
          status: scheduleSessions.status,
          locationId: scheduleSessions.locationId,
        })
        .from(scheduleSessions)
        .where(and(
          instrSessWhere!,
          gte(scheduleSessions.startAt, todayStart),
          sql`${scheduleSessions.status} != 'CANCELLED'`
        ))
        .orderBy(scheduleSessions.startAt)
        .limit(10);

      const myBookings = await db
        .select({
          id: bookings.id,
          status: bookings.status,
          sessionId: bookings.sessionId,
          createdAt: bookings.createdAt,
        })
        .from(bookings)
        .innerJoin(scheduleSessions, eq(bookings.sessionId, scheduleSessions.id))
        .where(and(
          eq(bookings.tenantId, tenantId),
          eq(bookings.userId, userId),
          eq(bookings.status, "BOOKED"),
          gte(scheduleSessions.startAt, todayStart),
          ...(sessLocFilter ? [sessLocFilter] : [])
        ))
        .orderBy(scheduleSessions.startAt)
        .limit(10);

      const myEnrollments = await db
        .select({
          id: enrollments.id,
          status: enrollments.status,
          packageId: enrollments.packageId,
        })
        .from(enrollments)
        .where(and(
          eq(enrollments.tenantId, tenantId),
          eq(enrollments.userId, userId),
          ...(locFilter ? [locFilter] : [])
        ));
      // MOD-4: hours left from the ledger.
      const myBalances = await storage.getCreditBalances(myEnrollments.map((e) => e.id));
      const myEnrollmentsWithHours = myEnrollments.map((e) => ({ ...e, hoursLeft: myBalances.get(e.id) ?? { classroom: 0, drive: 0 } }));

      return res.json({
        totalEnrollments: schoolWide ? enrollmentCount.count : 0,
        totalMembers: schoolWide ? memberCount.count : 0,
        totalLocations: schoolWide ? locationCount.count : 0,
        totalPackages: schoolWide ? packageCount.count : 0,
        totalVehicles: schoolWide ? vehicleCount.count : 0,
        totalSessions: schoolWide ? sessionCount.count : 0,
        totalBookings: schoolWide ? bookingCount.count : 0,
        enrollmentsByStatus: schoolWide ? enrollmentsByStatus : [],
        recentEnrollmentsCount: schoolWide ? recentEnrollments.count : 0,
        totalRevenue: schoolWide ? totalRevenue : 0,
        todaySessions: schoolWide ? todaySessions.count : 0,
        weekSessions: schoolWide ? weekSessions.count : 0,
        upcomingSessions: schoolWide ? upcomingSessions : [],
        recentEnrollmentsList: schoolWide ? recentEnrollmentsList : [],
        enrollmentsByMonth: schoolWide ? enrollmentsByMonth : [],
        instructor: {
          myUpcomingSessionsCount: myUpcomingSessionsCount.count,
          myTodaySessions: myTodaySessions.count,
          myUpcomingSessions,
        },
        student: {
          myBookings,
          myEnrollments: myEnrollmentsWithHours,
        },
      });
    } catch (error) {
      console.error("Dashboard stats error:", error);
      return res.status(500).json({ message: "Failed to fetch dashboard stats" });
    }
  });

  app.get("/api/tenants/:id/slug-change-check", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id);
      const userId = req.user.claims.sub;
      const member = await storage.getTenantMember(id, userId);
      const [pmResult] = await db.select().from(platformMembers).where(and(eq(platformMembers.userId, userId), eq(platformMembers.active, true)));
      const isTenantAdmin = member && ["tenant_admin", "platform_admin"].includes(member.role);
      const isPlatformAdmin = pmResult && pmResult.role === "admin";
      if (!isTenantAdmin && !isPlatformAdmin) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const activePayments = await db.select({ id: payments.id, status: payments.status })
        .from(payments)
        .where(and(eq(payments.tenantId, id), inArray(payments.status, ["CREATED", "PENDING"])));
      const apiKeys = await db.select({ id: tenantApiKeys.id })
        .from(tenantApiKeys)
        .where(and(eq(tenantApiKeys.tenantId, id), isNull(tenantApiKeys.revokedAt)));
      res.json({
        activePaymentCount: activePayments.length,
        activeApiKeyCount: apiKeys.length,
        warnings: [
          ...(activePayments.length > 0 ? [`${activePayments.length} active payment session(s) may have checkout URLs with the current slug. Changing the slug could break payment redirects.`] : []),
          ...(apiKeys.length > 0 ? [`${apiKeys.length} active API key(s) exist. External integrations using the current slug in their URLs will need to be updated.`] : []),
        ],
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to check slug change safety" });
    }
  });

  app.patch("/api/tenants/:id", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id);
      const userId = req.user.claims.sub;
      const member = await storage.getTenantMember(id, userId);
      const [pmResult] = await db.select().from(platformMembers).where(and(eq(platformMembers.userId, userId), eq(platformMembers.active, true)));
      const isTenantAdmin = member && ["tenant_admin", "platform_admin"].includes(member.role);
      const isPlatformAdmin = pmResult && pmResult.role === "admin";
      if (!isTenantAdmin && !isPlatformAdmin) {
        return res.status(403).json({ message: "Forbidden" });
      }
      // STU-3: road test rules, merged over what's stored.
      if (req.body.roadTestRules !== undefined && req.body.roadTestRules !== null) {
        const parsedRules = z.object({
          enforce: z.boolean(), requireHours: z.boolean(), blockOnOwed: z.boolean(),
          minAge: z.number().int().min(0).max(99),
          permitDaysUnder18: z.number().int().min(0).max(1000),
          permitDaysAdult: z.number().int().min(0).max(1000),
        }).partial().strict().safeParse(req.body.roadTestRules);
        if (!parsedRules.success) return res.status(400).json({ message: "Invalid road test rules", errors: parsedRules.error.errors });
        req.body.roadTestRules = { ...((await storage.getTenant(id))?.roadTestRules ?? {}), ...parsedRules.data };
      }
      // STU-2: journey wording per audience and step; the step-done emails toggle.
      if (req.body.journeyConfig !== undefined && req.body.journeyConfig !== null) {
        const text = z.object({ label: z.string().trim().max(80).optional(), action: z.string().trim().max(200).optional(), hidden: z.boolean().optional() }).strict();
        const steps = z.record(z.enum(STEP_KEYS as [string, ...string[]]), text);
        const parsedJourney = z.object({ TEEN: steps.optional(), ADULT: steps.optional() }).strict().safeParse(req.body.journeyConfig);
        if (!parsedJourney.success) return res.status(400).json({ message: "Invalid journey wording", errors: parsedJourney.error.errors });
        req.body.journeyConfig = parsedJourney.data;
      }
      // SCH-4: limits on students booking themselves.
      for (const [k, max] of [["studentBookAheadDays", 365], ["studentMinNoticeHours", 720], ["studentMaxFutureBookings", 50]] as const) {
        if (req.body[k] === undefined) continue;
        const v = Number(req.body[k]);
        if (!Number.isInteger(v) || v < 0 || v > max) return res.status(400).json({ message: `${k} must be a whole number from 0 to ${max}` });
        req.body[k] = v;
      }
      if (req.body.journeyEmails !== undefined && typeof req.body.journeyEmails !== "boolean") {
        return res.status(400).json({ message: "journeyEmails must be true or false" });
      }
      // FEE-1 settings
      for (const k of ["noShowFeeCents", "lateChangeFeeCents"] as const) {
        if (req.body[k] === undefined) continue;
        const v = Number(req.body[k]);
        if (!Number.isInteger(v) || v < 0 || v > 100_000) return res.status(400).json({ message: "Fees must be between $0 and $1,000." });
        req.body[k] = v;
      }
      if (req.body.lateChangeWindowHours !== undefined && req.body.lateChangeWindowHours !== null) {
        const v = Number(req.body.lateChangeWindowHours);
        if (!Number.isInteger(v) || v < 0 || v > 336) return res.status(400).json({ message: "The late-change window must be 0 to 336 hours." });
        req.body.lateChangeWindowHours = v;
      }
      for (const k of ["noShowForfeitsHours", "feesBlockBooking", "simpleMode"] as const) {
        if (req.body[k] !== undefined && typeof req.body[k] !== "boolean") return res.status(400).json({ message: `${k} must be true or false` });
      }
      if (req.body.pairLessonMinutes !== undefined) {
        const m = Number(req.body.pairLessonMinutes);
        if (!Number.isInteger(m) || m < 30 || m > 480 || m % 15 !== 0) {
          return res.status(400).json({ message: "Pair lesson length must be 30 to 480 minutes, in 15-minute steps." });
        }
        req.body.pairLessonMinutes = m;
      }
      if (req.body.slug) {
        const slug = req.body.slug.toLowerCase().trim();
        if (!/^[a-z0-9-]+$/.test(slug) || slug.length < 2) {
          return res.status(400).json({ message: "Invalid slug format. Use only lowercase letters, numbers, and hyphens." });
        }
        req.body.slug = slug;
        const existing = await storage.getTenantBySlug(slug);
        if (existing && existing.id !== id) {
          return res.status(409).json({ message: "This URL slug is already taken. Please choose a different one." });
        }
        const currentTenant = await storage.getTenant(id);
        if (currentTenant && currentTenant.slug !== slug) {
          const activePayments = await db.select({ id: payments.id })
            .from(payments)
            .where(and(eq(payments.tenantId, id), inArray(payments.status, ["CREATED", "PENDING"])));
          const apiKeys = await db.select({ id: tenantApiKeys.id })
            .from(tenantApiKeys)
            .where(and(eq(tenantApiKeys.tenantId, id), isNull(tenantApiKeys.revokedAt)));
          const warnings = [];
          if (activePayments.length > 0) warnings.push(`${activePayments.length} active payment(s)`);
          if (apiKeys.length > 0) warnings.push(`${apiKeys.length} active API key(s)`);
          if (warnings.length > 0 && !req.body.confirmSlugChange) {
            return res.status(422).json({
              message: "Slug change requires confirmation due to active integrations",
              warnings,
              requiresConfirmation: true,
            });
          }
        }
      }
      // Domain verification state is server-controlled. It is only ever set by
      // POST /domain/check after a successful DNS TXT lookup, because it now
      // drives Cloudflare custom-hostname creation — a tenant admin who could
      // PATCH `domainVerified: true` with an arbitrary `customDomain` could make
      // the platform request certificates for a domain they do not own.
      const {
        confirmSlugChange: _confirm,
        portalHostnameId: _phId,
        portalHostnameStatus: _phStatus,
        portalHostnameCheckedAt: _phAt,
        domainVerified: _dv,
        domainVerificationToken: _dvt,
        lastDomainCheck: _ldc,
        ...updateData
      } = req.body;
      const current = await storage.getTenant(id);
      const domainChanged =
        "customDomain" in updateData &&
        (updateData.customDomain || null) !== (current?.customDomain || null);
      if (domainChanged) {
        // A new (or cleared) domain is unverified until re-checked.
        (updateData as Record<string, unknown>).domainVerified = false;
        (updateData as Record<string, unknown>).domainVerificationToken = null;
      }
      const tenant = await storage.updateTenant(id, updateData);
      if (domainChanged) {
        // Domain changed/cleared/unverified: reconcile the portal hostname
        // (deletes a stale Cloudflare custom hostname, never throws).
        await syncPortalHostname(id);
      }
      res.json(tenant);
    } catch (error) {
      res.status(500).json({ message: "Failed to update tenant" });
    }
  });

  app.post("/api/tenants/:id/go-live", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(id, req.user.claims.sub);
      if (!member || member.role !== "tenant_admin") {
        return res.status(403).json({ message: "Only school admins can go live" });
      }
      const tenant = await storage.getTenant(id);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      if (!tenant.previewMode) {
        return res.status(400).json({ message: "This school is not in preview mode" });
      }
      await purgePreviewData(id);
      return res.json({ success: true, message: "You're now live! Start by adding your packages and locations." });
    } catch (error) {
      console.error("Go live error:", error);
      return res.status(500).json({ message: "Failed to go live" });
    }
  });

  app.post("/api/tenants/:id/domain/verify", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(id, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const token = crypto.randomBytes(32).toString("hex");
      const tenant = await storage.updateTenant(id, {
        domainVerificationToken: token,
      });
      res.json({
        token,
        instructions: `Add a TXT record with value "driveSchool-verify=${token}" to your domain's DNS settings.`,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to initiate domain verification" });
    }
  });

  app.post("/api/tenants/:id/domain/check", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(id, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const tenant = await storage.getTenant(id);
      if (!tenant?.customDomain || !tenant?.domainVerificationToken) {
        return res.status(400).json({ message: "No domain or verification token configured", status: "no_domain" });
      }
      const expectedRecord = `driveSchool-verify=${tenant.domainVerificationToken}`;
      const domain = tenant.customDomain.replace(/^www\./, "");
      const now = new Date();
      try {
        const { promises: dnsPromises } = await import("dns");
        const records = await dnsPromises.resolveTxt(domain);
        const flatRecords = records.map((r: string[]) => r.join(""));
        const found = flatRecords.some((r: string) => r === expectedRecord);
        if (found && !tenant.domainVerified) {
          await storage.updateTenant(id, {
            domainVerified: true,
            lastDomainCheck: now,
          });
        }
        if (found) {
          // Verified (now or earlier): make sure portal.<domain> exists in Cloudflare.
          await syncPortalHostname(id);
        }
        if (!(found && !tenant.domainVerified)) {
          await storage.updateTenant(id, {
            lastDomainCheck: now,
          });
        }
        res.json({
          status: found ? "verified" : "not_found",
          domain: tenant.customDomain,
          txtRecordFound: found,
          verified: found,
          lastChecked: now.toISOString(),
          message: found
            ? "DNS TXT record found and domain verified successfully."
            : "DNS TXT record not found yet. DNS propagation can take up to 48 hours.",
        });
      } catch (dnsError: any) {
        await storage.updateTenant(id, { lastDomainCheck: now });
        if (dnsError.code === "ENODATA" || dnsError.code === "ENOTFOUND") {
          res.json({
            status: "not_found",
            domain: tenant.customDomain,
            txtRecordFound: false,
            verified: false,
            lastChecked: now.toISOString(),
            message: "No TXT records found for this domain. Please add the record and wait for DNS propagation.",
          });
        } else {
          res.json({
            status: "error",
            domain: tenant.customDomain,
            txtRecordFound: false,
            verified: false,
            lastChecked: now.toISOString(),
            message: "Could not look up DNS records. Please check the domain name and try again.",
          });
        }
      }
    } catch (error) {
      res.status(500).json({ message: "Failed to check DNS status" });
    }
  });

  app.get("/api/tenants/:id/domain/portal-status", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(id, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const state = await syncPortalHostname(id);
      res.json(state);
    } catch (error) {
      console.error("Portal hostname status error:", error);
      res.status(500).json({ message: "Failed to load portal hostname status" });
    }
  });

  app.get("/api/tenants/:tenantId/theme", isAuthenticated, async (req, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId as string);
      const theme = await storage.getTenantTheme(tenantId);
      res.json(theme || {});
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch theme" });
    }
  });

  app.put("/api/tenants/:tenantId/theme", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const theme = await storage.upsertTenantTheme({ ...req.body, tenantId });
      res.json(theme);
    } catch (error) {
      res.status(500).json({ message: "Failed to update theme" });
    }
  });

  const memberProfileSchema = z.object({
    firstName: z.string().optional().nullable(),
    lastName: z.string().optional().nullable(),
    phone: z.string().optional().nullable(),
    dateOfBirth: z.string().optional().nullable(),
    emergencyContactName: z.string().optional().nullable(),
    emergencyContactPhone: z.string().optional().nullable(),
    instructorType: z.enum(["CLASSROOM", "DRIVE", "BOTH"]).optional().nullable(),
    instructorTypeByLocation: z.record(z.string(), z.enum(["CLASSROOM", "DRIVE", "BOTH"])).optional().nullable(),
    licenseNumber: z.string().optional().nullable(),
    licenseExpiry: z.string().optional().nullable(),
    permitNumber: z.string().optional().nullable(),
    permitExpiry: z.string().optional().nullable(),
  });

  const inviteMemberSchema = z.object({
    email: z.string().email(),
    role: z.enum(["tenant_admin", "office_manager", "instructor", "student", "parent"]),
    locationScope: z.union([z.literal("ALL"), z.array(z.number())]).optional().default("ALL"),
    firstName: z.string().optional().nullable(),
    lastName: z.string().optional().nullable(),
    phone: z.string().optional().nullable(),
    instructorType: z.enum(["CLASSROOM", "DRIVE", "BOTH"]).optional().nullable(),
    instructorTypeByLocation: z.record(z.string(), z.enum(["CLASSROOM", "DRIVE", "BOTH"])).optional().nullable(),
  });

  const updateMemberSchema = z.object({
    role: z.enum(["tenant_admin", "office_manager", "instructor", "student", "parent"]).optional(),
    locationScope: z.union([z.literal("ALL"), z.array(z.number())]).optional(),
  }).merge(memberProfileSchema);

  app.get("/api/tenants/:tenantId/members", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const members = await storage.getTenantMembers(tenantId);
      res.json(members);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch members" });
    }
  });

  app.post("/api/tenants/:tenantId/members/invite", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const parsed = inviteMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const { email, role, locationScope, firstName, lastName, phone, instructorType, instructorTypeByLocation } = parsed.data;
      const existingWithRole = await storage.getTenantMemberByEmailAndRole(tenantId, email, role);
      if (existingWithRole) {
        return res.status(409).json({ message: `A member with this email already has the ${role} role in this school` });
      }
      let existingUser = await storage.getUserByEmail(email);
      if (existingUser) {
        const existingRoles = await storage.getTenantMemberRoles(tenantId, existingUser.id);
        const hasRole = existingRoles.some(m => m.role === role);
        if (hasRole) {
          return res.status(409).json({ message: `This user already has the ${role} role in this school` });
        }
      }
      // AUTH-1: a new person gets no password; they set one from an emailed link.
      let isNewUser = false;
      if (!existingUser) {
        const fullName = [firstName, lastName].filter(Boolean).join(" ") || email.split("@")[0];
        existingUser = await storage.createUserByEmail(email, fullName, phone);
        isNewUser = true;
      }
      const memberData: any = {
        tenantId,
        userId: existingUser.id,
        emailInvited: email,
        role: role as any,
        status: "ACTIVE",
        locationScope: locationScope || "ALL",
        firstName: firstName || null,
        lastName: lastName || null,
        phone: phone || null,
        profileCompleted: false,
        invitedByUserId: actorId,
        invitedAt: new Date(),
        joinedAt: new Date(),
        active: true,
      };
      if (role === "instructor") {
        if (instructorType) memberData.instructorType = instructorType;
        if (instructorTypeByLocation) memberData.instructorTypeByLocation = instructorTypeByLocation;
      }
      // A1: someone who already finished their profile here (an owner who also
      // teaches) keeps it, instead of being sent back to "Complete your profile".
      const done = (await storage.getTenantMemberRoles(tenantId, existingUser.id)).find((m) => m.profileCompleted);
      if (done) {
        for (const k of ["firstName", "lastName", "phone", "dateOfBirth", "emergencyContactName", "emergencyContactPhone"] as const) {
          if (!memberData[k] && done[k]) memberData[k] = done[k];
        }
        memberData.profileCompleted = true;
      }
      const created = await storage.createTenantMember(memberData);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "member_invited",
        targetType: "member",
        targetId: created.id,
        details: {
          email, role, locationScope: locationScope || "ALL",
          ...(role === "instructor" && instructorType ? { instructorType } : {}),
          ...(role === "instructor" && instructorTypeByLocation ? { instructorTypeByLocation } : {}),
        },
      });
      if (isNewUser || !existingUser.passwordHash) {
        const tenant = await storage.getTenant(tenantId);
        await emailWelcomeLink(existingUser, tenant?.name ?? "a driving school", { learnLink: true });
      }
      const memberWithUser = { ...created, user: existingUser || null };
      res.status(201).json(memberWithUser);
    } catch (error) {
      res.status(500).json({ message: "Failed to invite member" });
    }
  });

  app.patch("/api/tenants/:tenantId/members/bulk-update-person", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const schema = z.object({
        memberIds: z.array(z.number()).min(1),
        firstName: z.string().nullable().optional(),
        lastName: z.string().nullable().optional(),
        phone: z.string().nullable().optional(),
        roleScopes: z.array(z.object({
          memberId: z.number(),
          locationScope: z.union([z.literal("ALL"), z.array(z.number())]),
          instructorType: z.enum(["CLASSROOM", "DRIVE", "BOTH"]).nullable().optional(),
          instructorTypeByLocation: z.record(z.string(), z.enum(["CLASSROOM", "DRIVE", "BOTH"])).nullable().optional(),
        })).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const { memberIds, firstName, lastName, phone, roleScopes } = parsed.data;
      const sharedUpdates: any = {};
      if (firstName !== undefined) sharedUpdates.firstName = firstName;
      if (lastName !== undefined) sharedUpdates.lastName = lastName;
      if (phone !== undefined) sharedUpdates.phone = phone;
      for (const mid of memberIds) {
        const target = await storage.getTenantMemberById(mid, tenantId);
        if (!target) continue;
        const perRole = roleScopes?.find(rs => rs.memberId === mid);
        const updates = { ...sharedUpdates };
        if (perRole) {
          updates.locationScope = perRole.locationScope;
          if (target.role === "instructor") {
            if (perRole.instructorType !== undefined) {
              updates.instructorType = perRole.instructorType;
            }
            if (perRole.instructorTypeByLocation !== undefined) {
              updates.instructorTypeByLocation = perRole.instructorTypeByLocation;
            }
          }
        }
        if (Object.keys(updates).length > 0) {
          await storage.updateTenantMember(mid, tenantId, updates);
        }
      }
      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "member_bulk_updated",
        targetType: "member",
        targetId: memberIds[0],
        details: { memberIds, changes: { firstName, lastName, phone } },
      });
      res.json({ message: "Updated successfully" });
    } catch (error: any) {
      const errMsg = error instanceof Error ? error.message : String(error);
      res.status(500).json({ message: errMsg || "Failed to update member" });
    }
  });

  app.patch("/api/tenants/:tenantId/members/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const memberId = parseInt(req.params.id);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const target = await storage.getTenantMemberById(memberId, tenantId);
      if (!target) {
        return res.status(404).json({ message: "Member not found" });
      }
      const parsed = updateMemberSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const { role, locationScope, firstName, lastName, phone, dateOfBirth, emergencyContactName, emergencyContactPhone, instructorType, instructorTypeByLocation, licenseNumber, licenseExpiry, permitNumber, permitExpiry } = parsed.data;
      if (role && role !== target.role) {
        if (target.role === "tenant_admin") {
          const adminCount = await storage.countTenantAdmins(tenantId);
          if (adminCount <= 1) {
            return res.status(400).json({ message: "Cannot change role of the last admin" });
          }
        }
        if (target.userId) {
          const existingRoles = await storage.getTenantMemberRoles(tenantId, target.userId);
          if (existingRoles.some(m => m.role === role && m.id !== memberId)) {
            return res.status(409).json({ message: `This user already has the ${role} role` });
          }
        }
      }
      const effectiveRole = role || target.role;
      const updateData: any = {};
      if (role) updateData.role = role;
      if (locationScope !== undefined) updateData.locationScope = locationScope;
      if (firstName !== undefined) updateData.firstName = firstName;
      if (lastName !== undefined) updateData.lastName = lastName;
      if (phone !== undefined) updateData.phone = phone;
      if (dateOfBirth !== undefined) updateData.dateOfBirth = dateOfBirth;
      if (emergencyContactName !== undefined) updateData.emergencyContactName = emergencyContactName;
      if (emergencyContactPhone !== undefined) updateData.emergencyContactPhone = emergencyContactPhone;
      if (instructorType !== undefined) updateData.instructorType = effectiveRole === "instructor" ? instructorType : null;
      if (instructorTypeByLocation !== undefined) updateData.instructorTypeByLocation = effectiveRole === "instructor" ? instructorTypeByLocation : null;
      if (licenseNumber !== undefined) updateData.licenseNumber = effectiveRole === "instructor" ? licenseNumber : null;
      if (licenseExpiry !== undefined) updateData.licenseExpiry = effectiveRole === "instructor" ? licenseExpiry : null;
      if (permitNumber !== undefined) updateData.permitNumber = effectiveRole === "student" ? permitNumber : null;
      if (permitExpiry !== undefined) updateData.permitExpiry = effectiveRole === "student" ? permitExpiry : null;
      const updated = await storage.updateTenantMember(memberId, tenantId, updateData);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "member_updated",
        targetType: "member",
        targetId: memberId,
        details: {
          changes: { role: { from: target.role, to: role || target.role }, locationScope: locationScope },
        },
      });
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to update member" });
    }
  });

  app.patch("/api/tenants/:tenantId/members/:id/disable", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const memberId = parseInt(req.params.id);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const target = await storage.getTenantMemberById(memberId, tenantId);
      if (!target) {
        return res.status(404).json({ message: "Member not found" });
      }
      if (target.role === "tenant_admin") {
        const adminCount = await storage.countTenantAdmins(tenantId);
        if (adminCount <= 1) {
          return res.status(400).json({ message: "Cannot disable the last admin" });
        }
      }
      if (target.userId === actorId) {
        return res.status(400).json({ message: "Cannot disable yourself. Ask another admin to do this." });
      }
      const updated = await storage.updateTenantMember(memberId, tenantId, {
        status: "DISABLED",
        active: false,
        disabledAt: new Date(),
      });
      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "member_disabled",
        targetType: "member",
        targetId: memberId,
        details: { role: target.role, email: target.emailInvited },
      });
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to disable member" });
    }
  });

  app.patch("/api/tenants/:tenantId/members/:id/enable", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const memberId = parseInt(req.params.id);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const target = await storage.getTenantMemberById(memberId, tenantId);
      if (!target) {
        return res.status(404).json({ message: "Member not found" });
      }
      const updated = await storage.updateTenantMember(memberId, tenantId, {
        status: "ACTIVE",
        active: true,
        disabledAt: null,
      });
      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "member_enabled",
        targetType: "member",
        targetId: memberId,
        details: { role: target.role, email: target.emailInvited },
      });
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to enable member" });
    }
  });

  app.delete("/api/tenants/:tenantId/members/:id/invite", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const memberId = parseInt(req.params.id);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const target = await storage.getTenantMemberById(memberId, tenantId);
      if (!target || target.status !== "INVITED") {
        return res.status(400).json({ message: "Can only cancel pending invites" });
      }
      await storage.deleteTenantMember(memberId, tenantId);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "invite_cancelled",
        targetType: "member",
        targetId: memberId,
        details: { email: target.emailInvited, role: target.role },
      });
      res.json({ message: "Invite cancelled" });
    } catch (error) {
      res.status(500).json({ message: "Failed to cancel invite" });
    }
  });

  app.patch("/api/tenants/:tenantId/members/:id/resend-invite", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const memberId = parseInt(req.params.id);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const target = await storage.getTenantMemberById(memberId, tenantId);
      if (!target || target.status !== "INVITED") {
        return res.status(400).json({ message: "Can only resend pending invites" });
      }
      const updated = await storage.updateTenantMember(memberId, tenantId, {
        invitedAt: new Date(),
        invitedByUserId: actorId,
      });
      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "invite_resent",
        targetType: "member",
        targetId: memberId,
        details: { email: target.emailInvited, role: target.role },
      });
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to resend invite" });
    }
  });

  // ===== Profile Completion =====
  const profileCompletionSchema = z.object({
    firstName: z.string().min(1, "First name is required"),
    lastName: z.string().min(1, "Last name is required"),
    phone: z.string().optional().nullable(),
    dateOfBirth: z.string().optional().nullable(),
    emergencyContactName: z.string().optional().nullable(),
    emergencyContactPhone: z.string().optional().nullable(),
    instructorType: z.enum(["CLASSROOM", "DRIVE", "BOTH"]).optional().nullable(),
    instructorTypeByLocation: z.record(z.string(), z.enum(["CLASSROOM", "DRIVE", "BOTH"])).optional().nullable(),
    licenseNumber: z.string().optional().nullable(),
    licenseExpiry: z.string().optional().nullable(),
    permitNumber: z.string().optional().nullable(),
    permitExpiry: z.string().optional().nullable(),
    permitIssuedAt: z.string().optional().nullable(),
  });

  app.get("/api/tenants/:tenantId/my-profile", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const allRoles = await storage.getTenantMemberRoles(tenantId, userId);
      if (allRoles.length === 0) return res.status(404).json({ message: "Not a member" });
      const needsCompletion = allRoles.some(m => !m.profileCompleted);
      const roles = allRoles.map(m => m.role);
      const primary = allRoles[0];
      res.json({
        memberships: allRoles,
        roles,
        needsCompletion,
        firstName: primary.firstName,
        lastName: primary.lastName,
        phone: primary.phone,
        dateOfBirth: primary.dateOfBirth,
        emergencyContactName: primary.emergencyContactName,
        emergencyContactPhone: primary.emergencyContactPhone,
        instructorType: allRoles.find(m => m.role === "instructor")?.instructorType || null,
        instructorTypeByLocation: allRoles.find(m => m.role === "instructor")?.instructorTypeByLocation || null,
        licenseNumber: allRoles.find(m => m.role === "instructor")?.licenseNumber || null,
        licenseExpiry: allRoles.find(m => m.role === "instructor")?.licenseExpiry || null,
        permitNumber: allRoles.find(m => m.role === "student")?.permitNumber || null,
        permitExpiry: allRoles.find(m => m.role === "student")?.permitExpiry || null,
        permitIssuedAt: allRoles.find(m => m.role === "student")?.permitIssuedAt || null,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch profile" });
    }
  });

  app.patch("/api/tenants/:tenantId/my-profile", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const allRoles = await storage.getTenantMemberRoles(tenantId, userId);
      if (allRoles.length === 0) return res.status(404).json({ message: "Not a member" });

      const parsed = profileCompletionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const { firstName, lastName, phone, dateOfBirth, emergencyContactName, emergencyContactPhone, instructorType, instructorTypeByLocation, licenseNumber, licenseExpiry, permitNumber, permitExpiry } = parsed.data;
      // STU-2: the student enters their own permit's issue date (left as is when not sent).
      const rawIssued = parsed.data.permitIssuedAt;
      const permitIssuedAt = rawIssued ? toYmd(rawIssued) : null;
      if (rawIssued && (!permitIssuedAt || permitIssuedAt > new Date().toISOString().slice(0, 10))) {
        return res.status(400).json({ message: "Enter the permit's issue date, not in the future" });
      }

      for (const membership of allRoles) {
        const updateData: any = {
          firstName,
          lastName,
          phone: phone || null,
          dateOfBirth: dateOfBirth || null,
          emergencyContactName: emergencyContactName || null,
          emergencyContactPhone: emergencyContactPhone || null,
          profileCompleted: true,
        };
        if (membership.role === "instructor") {
          updateData.instructorType = instructorType || null;
          updateData.instructorTypeByLocation = instructorTypeByLocation || null;
          updateData.licenseNumber = licenseNumber || null;
          updateData.licenseExpiry = licenseExpiry || null;
        }
        if (membership.role === "student") {
          updateData.permitNumber = permitNumber || null;
          updateData.permitExpiry = permitExpiry || null;
          if (rawIssued !== undefined) updateData.permitIssuedAt = permitIssuedAt;
        }
        await storage.updateTenantMember(membership.id, tenantId, updateData);
      }
      if (allRoles.some((m) => m.role === "student")) {
        const mine = await storage.getStudentEnrollments(tenantId, { userId, email: null });
        for (const e of mine) await syncJourney(tenantId, e.id).catch((err) => console.error("journey sync failed:", err));
      }

      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to update profile" });
    }
  });

  // ===== Add Role to Existing Member =====
  app.post("/api/tenants/:tenantId/members/:id/add-role", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const memberId = parseInt(req.params.id);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const target = await storage.getTenantMemberById(memberId, tenantId);
      if (!target) {
        return res.status(404).json({ message: "Member not found" });
      }
      const addRoleSchema = z.object({
        role: z.enum(["tenant_admin", "office_manager", "instructor", "student", "parent"]),
        locationScope: z.union([z.literal("ALL"), z.array(z.number())]).optional().default("ALL"),
        instructorType: z.enum(["CLASSROOM", "DRIVE", "BOTH"]).optional().nullable(),
        instructorTypeByLocation: z.record(z.string(), z.enum(["CLASSROOM", "DRIVE", "BOTH"])).optional().nullable(),
      });
      const parsed = addRoleSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const { role, locationScope, instructorType, instructorTypeByLocation } = parsed.data;

      const userId = target.userId;
      const email = target.emailInvited;
      if (userId) {
        const existingRoles = await storage.getTenantMemberRoles(tenantId, userId);
        if (existingRoles.some(m => m.role === role)) {
          return res.status(409).json({ message: `This member already has the ${role} role` });
        }
      } else if (email) {
        const existingWithRole = await storage.getTenantMemberByEmailAndRole(tenantId, email, role);
        if (existingWithRole) {
          return res.status(409).json({ message: `This member already has the ${role} role` });
        }
      }

      const memberData: any = {
        tenantId,
        userId: target.userId || null,
        emailInvited: email || null,
        role: role as any,
        status: target.status,
        locationScope: locationScope || "ALL",
        firstName: target.firstName,
        lastName: target.lastName,
        phone: target.phone,
        profileCompleted: target.profileCompleted,
        invitedByUserId: actorId,
        invitedAt: new Date(),
        joinedAt: target.joinedAt,
        active: target.active,
      };
      if (role === "instructor") {
        if (instructorType) memberData.instructorType = instructorType;
        if (instructorTypeByLocation) memberData.instructorTypeByLocation = instructorTypeByLocation;
      }

      const created = await storage.createTenantMember(memberData);

      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "role_added",
        targetType: "member",
        targetId: created.id,
        details: { role, existingMemberId: memberId },
      });

      res.status(201).json(created);
    } catch (error) {
      res.status(500).json({ message: "Failed to add role" });
    }
  });

  app.delete("/api/tenants/:tenantId/members/:id/role", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const memberId = parseInt(req.params.id);
      const actorId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, actorId);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const target = await storage.getTenantMemberById(memberId, tenantId);
      if (!target) {
        return res.status(404).json({ message: "Member not found" });
      }
      if (target.role === "tenant_admin") {
        const adminCount = await storage.countTenantAdmins(tenantId);
        if (adminCount <= 1) {
          return res.status(400).json({ message: "Cannot remove the last admin role" });
        }
      }
      let allRoles: any[] = [];
      if (target.userId) {
        allRoles = await storage.getTenantMemberRoles(tenantId, target.userId);
      } else if (target.emailInvited) {
        allRoles = await storage.getTenantMembersByEmailInvited(tenantId, target.emailInvited);
      }
      if (allRoles.length <= 1) {
        return res.status(400).json({ message: "Cannot remove the only role. Use disable instead." });
      }
      if (target.userId === actorId) {
        const actorRoles = allRoles.filter(m => m.id !== memberId);
        const hasAdmin = actorRoles.some(m => m.role === "tenant_admin" || m.role === "platform_admin");
        if (!hasAdmin) {
          return res.status(400).json({ message: "Cannot remove this role — you would lose admin access" });
        }
      }
      await storage.deleteTenantMember(memberId, tenantId);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: actorId,
        action: "role_removed",
        targetType: "member",
        targetId: memberId,
        details: { role: target.role, userId: target.userId },
      });
      res.json({ message: "Role removed" });
    } catch (error) {
      res.status(500).json({ message: "Failed to remove role" });
    }
  });

  app.get("/api/tenants/:tenantId/locations", isAuthenticated, async (req, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId as string);
      const locs = await storage.getLocations(tenantId);
      res.json(locs);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch locations" });
    }
  });

  app.post("/api/tenants/:tenantId/locations", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const data = insertLocationSchema.parse({ ...req.body, tenantId });
      const loc = await storage.createLocation(data);
      res.status(201).json(loc);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      res.status(500).json({ message: "Failed to create location" });
    }
  });

  app.patch("/api/tenants/:tenantId/locations/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const loc = await storage.updateLocation(parseInt(req.params.id), tenantId, req.body);
      res.json(loc);
    } catch (error) {
      res.status(500).json({ message: "Failed to update location" });
    }
  });

  app.delete("/api/tenants/:tenantId/locations/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      await storage.deleteLocation(parseInt(req.params.id), tenantId);
      res.json({ message: "Location deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete location" });
    }
  });

  // ===== Phase 2: Vehicles =====

  app.get("/api/tenants/:tenantId/vehicles", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF))) return;
      const list = filterToScope(await scopeFor(req, tenantId), await storage.getVehicles(tenantId));
      res.json(list);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch vehicles" });
    }
  });

  app.post("/api/tenants/:tenantId/vehicles", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const data = insertVehicleSchema.parse({ ...req.body, tenantId });
      const vehicle = await storage.createVehicle(data);
      res.status(201).json(vehicle);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      res.status(500).json({ message: "Failed to create vehicle" });
    }
  });

  app.patch("/api/tenants/:tenantId/vehicles/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const parsed = insertVehicleSchema.partial().omit({ tenantId: true }).safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      const vehicle = await storage.updateVehicle(parseInt(req.params.id), tenantId, parsed.data);
      res.json(vehicle);
    } catch (error) {
      res.status(500).json({ message: "Failed to update vehicle" });
    }
  });

  app.delete("/api/tenants/:tenantId/vehicles/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      await storage.deleteVehicle(parseInt(req.params.id), tenantId);
      res.json({ message: "Vehicle deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete vehicle" });
    }
  });

  // ===== Phase 2: Instructor Availability =====

  // FIX-2: instructors manage their own availability and time off; admins
  // and office managers manage anyone's. With the school setting
  // instructorChangesNeedApproval on, an instructor's own new or edited rows
  // are PENDING (ignored by slot finding and booking checks) until approved.
  const availabilityPatchSchema = z.object({
    instructorId: z.string().min(1).optional(),
    locationId: z.number().int().nullable().optional(),
    dayOfWeek: z.number().int().min(0).max(6).optional(),
    startTime: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
    endTime: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
    type: z.enum(["CLASSROOM", "DRIVE", "BOTH"]).optional(),
  });
  const timeOffSchema = z.object({
    instructorId: z.string().min(1).optional(),
    startAt: z.coerce.date(),
    endAt: z.coerce.date(),
    reason: z.string().max(500).nullable().optional(),
  });

  async function instructorChangeStatus(tenantId: number, isInstructorOnly: boolean): Promise<"ACTIVE" | "PENDING"> {
    if (!isInstructorOnly) return "ACTIVE";
    const tenant = await storage.getTenant(tenantId);
    return tenant?.instructorChangesNeedApproval ? "PENDING" : "ACTIVE";
  }

  app.get("/api/tenants/:tenantId/availability", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      // An instructor sees only their own blocks.
      const instructorId = access.isInstructorOnly ? access.userId : (req.query.instructorId as string | undefined);
      const blocks = filterToScope(
        await scopeFor(req, tenantId),
        await storage.getInstructorAvailability(tenantId, instructorId, { includePending: true }),
      );
      res.json(blocks);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch availability" });
    }
  });

  app.post("/api/tenants/:tenantId/availability", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const body = { ...req.body };
      if (access.isInstructorOnly) {
        if (body.instructorId && body.instructorId !== access.userId) {
          return res.status(403).json({ message: "Instructors can only add their own availability" });
        }
        body.instructorId = access.userId;
      }
      const data = insertInstructorAvailabilitySchema.parse({
        ...body,
        tenantId,
        status: await instructorChangeStatus(tenantId, access.isInstructorOnly),
      });
      const block = await storage.createInstructorAvailability(data);
      res.status(201).json(block);
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid data", errors: error.errors });
      res.status(500).json({ message: "Failed to create availability block" });
    }
  });

  app.patch("/api/tenants/:tenantId/availability/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const id = parseInt(req.params.id);
      const existing = await storage.getInstructorAvailabilityBlock(id, tenantId);
      if (!existing) return res.status(404).json({ message: "Availability block not found" });
      const data: Record<string, unknown> = availabilityPatchSchema.parse(req.body ?? {});
      if (access.isInstructorOnly) {
        if (existing.instructorId !== access.userId) return res.status(403).json({ message: "Forbidden" });
        if (data.instructorId && data.instructorId !== access.userId) return res.status(403).json({ message: "Forbidden" });
        data.status = await instructorChangeStatus(tenantId, true);
      }
      const block = await storage.updateInstructorAvailability(id, tenantId, data as any);
      res.json(block);
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid data", errors: error.errors });
      res.status(500).json({ message: "Failed to update availability block" });
    }
  });

  app.delete("/api/tenants/:tenantId/availability/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const id = parseInt(req.params.id);
      const existing = await storage.getInstructorAvailabilityBlock(id, tenantId);
      if (!existing) return res.status(404).json({ message: "Availability block not found" });
      if (access.isInstructorOnly && existing.instructorId !== access.userId) {
        return res.status(403).json({ message: "Forbidden" });
      }
      await storage.deleteInstructorAvailability(id, tenantId);
      res.json({ message: "Availability block deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete availability block" });
    }
  });

  app.post("/api/tenants/:tenantId/availability/:id/approve", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const id = parseInt(req.params.id);
      if (!(await storage.getInstructorAvailabilityBlock(id, tenantId))) return res.status(404).json({ message: "Availability block not found" });
      res.json(await storage.updateInstructorAvailability(id, tenantId, { status: "ACTIVE" } as any));
    } catch (error) {
      res.status(500).json({ message: "Failed to approve availability block" });
    }
  });

  app.get("/api/tenants/:tenantId/time-off", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const instructorId = access.isInstructorOnly ? access.userId : (req.query.instructorId as string | undefined);
      const from = req.query.from ? new Date(String(req.query.from)) : undefined;
      const to = req.query.to ? new Date(String(req.query.to)) : undefined;
      res.json(await storage.getInstructorTimeOff(tenantId, { instructorId, from, to, includePending: true }));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch time off" });
    }
  });

  app.post("/api/tenants/:tenantId/time-off", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const data = timeOffSchema.parse(req.body ?? {});
      if (access.isInstructorOnly && data.instructorId && data.instructorId !== access.userId) {
        return res.status(403).json({ message: "Instructors can only add their own time off" });
      }
      const instructorId = access.isInstructorOnly ? access.userId : data.instructorId;
      if (!instructorId) return res.status(400).json({ message: "instructorId is required" });
      if (data.endAt <= data.startAt) return res.status(400).json({ message: "endAt must be after startAt" });
      const row = await storage.createInstructorTimeOff({
        tenantId,
        instructorId,
        startAt: data.startAt,
        endAt: data.endAt,
        reason: data.reason ?? null,
        status: await instructorChangeStatus(tenantId, access.isInstructorOnly),
        createdByUserId: access.userId,
      });
      res.status(201).json(row);
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid data", errors: error.errors });
      res.status(500).json({ message: "Failed to create time off" });
    }
  });

  app.patch("/api/tenants/:tenantId/time-off/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const id = parseInt(req.params.id);
      const existing = await storage.getInstructorTimeOffById(id, tenantId);
      if (!existing) return res.status(404).json({ message: "Time off not found" });
      if (access.isInstructorOnly && existing.instructorId !== access.userId) return res.status(403).json({ message: "Forbidden" });
      const data = timeOffSchema.partial().parse(req.body ?? {});
      if (access.isInstructorOnly && data.instructorId && data.instructorId !== access.userId) return res.status(403).json({ message: "Forbidden" });
      const startAt = data.startAt ?? existing.startAt;
      const endAt = data.endAt ?? existing.endAt;
      if (endAt <= startAt) return res.status(400).json({ message: "endAt must be after startAt" });
      const update: Record<string, unknown> = { ...data };
      if (access.isInstructorOnly) update.status = await instructorChangeStatus(tenantId, true);
      res.json(await storage.updateInstructorTimeOff(id, tenantId, update as any));
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid data", errors: error.errors });
      res.status(500).json({ message: "Failed to update time off" });
    }
  });

  app.delete("/api/tenants/:tenantId/time-off/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const id = parseInt(req.params.id);
      const existing = await storage.getInstructorTimeOffById(id, tenantId);
      if (!existing) return res.status(404).json({ message: "Time off not found" });
      if (access.isInstructorOnly && existing.instructorId !== access.userId) return res.status(403).json({ message: "Forbidden" });
      await storage.deleteInstructorTimeOff(id, tenantId);
      res.json({ message: "Time off deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete time off" });
    }
  });

  app.post("/api/tenants/:tenantId/time-off/:id/approve", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const id = parseInt(req.params.id);
      if (!(await storage.getInstructorTimeOffById(id, tenantId))) return res.status(404).json({ message: "Time off not found" });
      res.json(await storage.updateInstructorTimeOff(id, tenantId, { status: "ACTIVE" }));
    } catch (error) {
      res.status(500).json({ message: "Failed to approve time off" });
    }
  });

  // ===== Phase 2: Schedule Sessions =====

  app.get("/api/tenants/:tenantId/sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const filters: any = {};
      if (req.query.type) filters.type = req.query.type;
      if (req.query.instructorId) filters.instructorId = req.query.instructorId;
      // Instructors see only the sessions they teach.
      if (access.isInstructorOnly) filters.instructorId = access.userId;
      if (req.query.locationId) filters.locationId = parseInt(req.query.locationId);
      if (req.query.from) filters.from = new Date(req.query.from);
      if (req.query.to) filters.to = new Date(req.query.to);
      if (req.query.status) filters.status = req.query.status;
      const list = filterToScope(await scopeFor(req, tenantId), await storage.getScheduleSessions(tenantId, filters));
      res.json(list);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch sessions" });
    }
  });

  app.post("/api/tenants/:tenantId/sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const { recurrenceWeeks, ...sessionData } = req.body;
      if (sessionData.startAt) sessionData.startAt = new Date(sessionData.startAt);
      if (sessionData.endAt) sessionData.endAt = new Date(sessionData.endAt);
      const baseData = insertScheduleSessionSchema.parse({ ...sessionData, tenantId });

      if (baseData.type === "DRIVE" && !baseData.vehicleId) {
        return res.status(400).json({ message: "Drive sessions require a vehicle" });
      }
      // SCH-5: the car must be one used for this kind of session.
      if (baseData.vehicleId) {
        const car = await storage.getVehicle(baseData.vehicleId, tenantId);
        if (!car) return res.status(400).json({ message: "Vehicle not found" });
        const wrong = purposeProblem(car, baseData.type);
        if (wrong) return res.status(409).json({ message: wrong, code: "VEHICLE_WRONG_PURPOSE" });
      }

      const weeks = recurrenceWeeks && recurrenceWeeks > 1 ? Math.min(Number(recurrenceWeeks), 52) : 1;
      const occurrences: Array<{ startAt: Date; endAt: Date }> = [];
      for (let w = 0; w < weeks; w++) {
        const start = new Date(baseData.startAt);
        start.setDate(start.getDate() + w * 7);
        const end = new Date(baseData.endAt);
        end.setDate(end.getDate() + w * 7);
        occurrences.push({ startAt: start, endAt: end });
      }

      // SCH-2: check every week, and the vehicle even with no instructor.
      if (baseData.instructorId || baseData.vehicleId) {
        const conflicts: string[] = [];
        for (const occ of occurrences) {
          if (await storage.checkSessionConflict(baseData.instructorId || null, baseData.vehicleId || null, occ.startAt, occ.endAt, undefined, tenantId)) {
            conflicts.push(occ.startAt.toISOString());
          }
        }
        if (conflicts.length > 0) {
          return res.status(409).json({
            message: weeks > 1
              ? `Schedule conflict in ${conflicts.length} of ${weeks} weeks: instructor or vehicle already booked`
              : "Schedule conflict: instructor or vehicle already booked at this time",
            conflicts,
          });
        }
      }

      if (weeks > 1) {
        const groupId = crypto.randomUUID();
        const sessionList = occurrences.map((occ) => ({ ...baseData, startAt: occ.startAt, endAt: occ.endAt, recurrenceGroupId: groupId }));
        const created = await storage.createScheduleSessions(sessionList);
        return res.status(201).json(created);
      }

      const session = await storage.createScheduleSession(baseData);
      res.status(201).json(session);
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid data", errors: error.errors });
      console.error("Failed to create session:", error);
      res.status(500).json({ message: "Failed to create session" });
    }
  });

  app.patch("/api/tenants/:tenantId/sessions/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const sessionId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const existing = await storage.getScheduleSession(sessionId, tenantId);
      if (!existing) return res.status(404).json({ message: "Session not found" });
      if (existing.status === "CANCELLED") return res.status(400).json({ message: "Cannot edit a cancelled session" });
      if (existing.status === "COMPLETED") return res.status(400).json({ message: "Cannot edit a completed session" });

      const hasBookings = existing.bookedCount > 0;
      const updateData: any = {};

      if (hasBookings) {
        if (req.body.notes !== undefined) updateData.notes = req.body.notes;
        if (req.body.capacity !== undefined) {
          const newCap = parseInt(req.body.capacity);
          if (newCap < existing.bookedCount) {
            return res.status(400).json({ message: `Cannot reduce capacity below current bookings (${existing.bookedCount})` });
          }
          updateData.capacity = newCap;
        }
        const restrictedFields = ["type", "instructorId", "locationId", "vehicleId", "startAt", "endAt"];
        const attempted = restrictedFields.filter(f => req.body[f] !== undefined && req.body[f] !== (existing as any)[f]);
        if (attempted.length > 0) {
          return res.status(400).json({
            message: `Cannot change ${attempted.join(", ")} while session has bookings. Cancel bookings first or only modify notes and capacity.`,
            hasBookings: true,
            bookedCount: existing.bookedCount,
          });
        }
      } else {
        if (req.body.type !== undefined) updateData.type = req.body.type;
        if (req.body.instructorId !== undefined) updateData.instructorId = req.body.instructorId;
        if (req.body.locationId !== undefined) updateData.locationId = parseInt(req.body.locationId);
        if (req.body.vehicleId !== undefined) updateData.vehicleId = req.body.vehicleId ? parseInt(req.body.vehicleId) : null;
        if (req.body.startAt !== undefined) updateData.startAt = new Date(req.body.startAt);
        if (req.body.endAt !== undefined) updateData.endAt = new Date(req.body.endAt);
        if (req.body.capacity !== undefined) updateData.capacity = parseInt(req.body.capacity);
        if (req.body.notes !== undefined) updateData.notes = req.body.notes;

        const instructorId = updateData.instructorId || existing.instructorId;
        const vehicleId = updateData.vehicleId !== undefined ? updateData.vehicleId : existing.vehicleId;
        const startAt = updateData.startAt || existing.startAt;
        const endAt = updateData.endAt || existing.endAt;
        if (vehicleId && (updateData.vehicleId !== undefined || updateData.type !== undefined)) {
          const car = await storage.getVehicle(vehicleId, tenantId);
          const wrong = car ? purposeProblem(car, updateData.type ?? existing.type) : "Vehicle not found";
          if (wrong) return res.status(409).json({ message: wrong, code: "VEHICLE_WRONG_PURPOSE" });
        }
        if (instructorId || vehicleId) {
          const conflict = await storage.checkSessionConflict(instructorId || null, vehicleId || null, new Date(startAt), new Date(endAt), sessionId, tenantId);
          if (conflict) {
            return res.status(409).json({ message: "Schedule conflict: instructor or vehicle already booked at this time" });
          }
        }
      }

      if (Object.keys(updateData).length === 0) {
        return res.json(existing);
      }

      const session = await storage.updateScheduleSession(sessionId, tenantId, updateData);
      res.json(session);
    } catch (error: any) {
      console.error("Failed to update session:", error);
      res.status(500).json({ message: "Failed to update session" });
    }
  });

  app.post("/api/tenants/:tenantId/sessions/bulk-assign-instructor", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const bodySchema = z.object({
        sessionIds: z.array(z.number().int().positive()).min(1, "Select at least one session").max(500),
        instructorId: z.string().nullable(),
      });
      const data = bodySchema.parse(req.body);

      const result = await storage.bulkAssignInstructorToSessions(tenantId, data.sessionIds, data.instructorId);

      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "sessions.bulk_assign_instructor",
        targetType: "schedule_session",
        targetId: null,
        details: {
          instructorId: data.instructorId,
          requestedCount: data.sessionIds.length,
          updatedCount: result.updated.length,
          skippedCount: result.skipped.length,
          updatedSessionIds: result.updated.map((s) => s.id),
          skipped: result.skipped,
        },
      });

      res.json({
        updated: result.updated.length,
        skipped: result.skipped,
        updatedSessions: result.updated,
      });
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid data", errors: error.errors });
      console.error("Failed to bulk-assign instructor:", error);
      res.status(500).json({ message: "Failed to bulk-assign instructor" });
    }
  });

  app.post("/api/tenants/:tenantId/sessions/:id/cancel", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const sessionId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const existing = await storage.getScheduleSession(sessionId, tenantId);
      if (!existing) return res.status(404).json({ message: "Session not found" });
      if (existing.status === "CANCELLED") return res.status(400).json({ message: "Session is already cancelled" });

      const sessionBookings = await storage.getSessionBookings(sessionId, tenantId);
      const activeBookings = sessionBookings.filter(b => b.status === "BOOKED");
      let creditsRestored = 0;

      if (activeBookings.length > 0) {
        for (const booking of activeBookings) {
          await storage.updateBooking(booking.id, tenantId, {
            status: "CANCELLED" as any,
            cancelledAt: new Date(),
            cancellationReason: "Session cancelled by admin",
          });

          if (booking.creditType && booking.creditAmount && booking.creditAmount > 0) {
            await storage.createCreditLedgerEntry({
              tenantId,
              enrollmentId: booking.enrollmentId,
              type: booking.creditType as any,
              delta: booking.creditAmount,
              reason: "BOOKING_CANCEL",
              refId: `session-cancel-${sessionId}-booking-${booking.id}`,
              note: "Credits restored due to session cancellation",
            });
            creditsRestored += booking.creditAmount;
          }
        }

        const { sql: sqlTag } = await import("drizzle-orm");
        const { db } = await import("./db");
        const { scheduleSessions: ssTable } = await import("@shared/schema");
        await db.update(ssTable)
          .set({ bookedCount: sqlTag`0` })
          .where(sqlTag`${ssTable.id} = ${sessionId}`);
      }

      const session = await storage.cancelScheduleSession(sessionId, tenantId);
      res.json({
        ...session,
        bookingsCancelled: activeBookings.length,
        creditsRestored,
      });
    } catch (error) {
      console.error("Failed to cancel session:", error);
      res.status(500).json({ message: "Failed to cancel session" });
    }
  });

  // ===== Task #9: BTW/Road-Test office scheduling + cancel-and-reschedule =====

  app.get("/api/tenants/:tenantId/enrollments/:id/components", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const result = await storage.getOutstandingComponents(enrollmentId, tenantId);
      res.json(result);
    } catch (err) {
      console.error("Failed to load components:", err);
      res.status(500).json({ message: "Failed to load components" });
    }
  });

  app.post("/api/tenants/:tenantId/enrollments/:id/btw-sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const { componentType, instructorId, locationId, vehicleId, startAt, endAt, notes, sendConfirmationEmail } = req.body || {};
      if (!componentType || !["BTW_OBSERVATION", "BTW_PRACTICE", "ROAD_TEST"].includes(componentType)) {
        return res.status(400).json({ message: "componentType must be BTW_OBSERVATION, BTW_PRACTICE, or ROAD_TEST" });
      }
      if (!instructorId || !startAt || !endAt) {
        return res.status(400).json({ message: "instructorId, startAt, endAt are required" });
      }
      const startDate = new Date(startAt);
      const endDate = new Date(endAt);
      if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
        return res.status(400).json({ message: "Invalid startAt/endAt" });
      }
      if (endDate <= startDate) {
        return res.status(400).json({ message: "endAt must be after startAt" });
      }
      const blocked = await feesBlock((await storage.getTenant(tenantId))!, enrollmentId);
      if (blocked) return res.status(402).json(blocked);
      if (componentType === "ROAD_TEST") {
        const refusal = await roadTestGate(req, tenantId, enrollmentId, true);
        if (refusal) return res.status(409).json(refusal);
      }
      const result = await storage.createBtwSessionAtomic({
        tenantId,
        enrollmentId,
        componentType,
        instructorId,
        locationId: locationId ? Number(locationId) : null,
        vehicleId: vehicleId ? Number(vehicleId) : null,
        startAt: new Date(startAt),
        endAt: new Date(endAt),
        notes: notes || null,
        actorUserId: req.user.claims.sub,
      });
      if (!result.ok) return res.status(result.gate ? 409 : 400).json(result);
      // FIX-1: show the time in the location's zone, not the server's (UTC).
      const whenText = formatSessionTime(startAt, (await storage.getTimeZoneResolver(tenantId))(locationId ? Number(locationId) : null));
      const enr = await storage.getEnrollmentById(enrollmentId, tenantId);
      if (enr?.userId) {
        await notifyUser(
          enr.userId,
          `${componentType.replace("_", " ")} scheduled`,
          `Your ${componentType.replace("_", " ").toLowerCase()} session is scheduled for ${whenText}.`,
          `/student/sessions`,
        );
      }
      if (sendConfirmationEmail && enr?.email) {
        try {
          const { sendEmail } = await import("./email-service");
          const componentLabel = componentType.replace("_", " ").toLowerCase();
          const subject = `${componentType.replace("_", " ")} confirmation`;
          const body = `Hi ${enr.firstName},\n\nYour ${componentLabel} session is scheduled for ${whenText}.\n\nWe'll see you then.`;
          await sendEmail({
            tenantId,
            to: enr.email,
            recipientUserId: enr.userId || null,
            subject,
            body,
            actorUserId: req.user.claims.sub,
          });
        } catch (err) {
          console.warn("Private lesson confirmation email failed (non-fatal):", err);
        }
      }
      res.json(result);
    } catch (err) {
      console.error("Failed to create BTW session:", err);
      res.status(500).json({ message: "Failed to create BTW session" });
    }
  });

  app.get("/api/tenants/:tenantId/instructors/:id/slots", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const instructorId = req.params.id;
      const from = req.query.from ? new Date(String(req.query.from)) : new Date();
      const to = req.query.to ? new Date(String(req.query.to)) : new Date(from.getTime() + 14 * 86400000);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin", "instructor"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const vehicleId = req.query.vehicleId ? Number(req.query.vehicleId) : null;
      const availability = await storage.getInstructorAvailability(tenantId, instructorId);
      const sessions = await storage.getScheduleSessions(tenantId, { instructorId, from, to });
      type BusyBlock = { source: "instructor" | "vehicle" | "time_off"; startAt: Date | string; endAt: Date | string };
      const busy: BusyBlock[] = sessions
        .filter((s) => s.status !== "CANCELLED")
        .map((s) => ({ source: "instructor", startAt: s.startAt, endAt: s.endAt }));
      if (vehicleId) {
        const vehicleSessions = await storage.getScheduleSessions(tenantId, { from, to });
        for (const s of vehicleSessions) {
          if (s.vehicleId === vehicleId && s.status !== "CANCELLED" && s.instructorId !== instructorId) {
            busy.push({ source: "vehicle", startAt: s.startAt, endAt: s.endAt });
          }
        }
        // SCH-2: servicing blocks make the car busy.
        for (const b of await storage.getVehicleBlocks(tenantId, { vehicleId, from, to })) {
          busy.push({ source: "vehicle", startAt: b.startAt, endAt: b.endAt });
        }
      }
      // FIX-1: expand blocks in each block's location time zone (DST-safe).
      const tzFor = await storage.getTimeZoneResolver(tenantId);
      // FIX-2: approved time off is busy.
      for (const t of await storage.getInstructorTimeOff(tenantId, { instructorId, from, to })) {
        busy.push({ source: "time_off", startAt: t.startAt, endAt: t.endAt });
      }
      const windows = expandAvailabilityWindows(availability, from, to, tzFor)
        .map((w) => ({ startAt: w.startAt.toISOString(), endAt: w.endAt.toISOString() }));
      res.json({ windows, busy });
    } catch (err) {
      console.error("Failed to load slots:", err);
      res.status(500).json({ message: "Failed to load slots" });
    }
  });

  // SCH-2: open slots where an instructor who teaches this at the location,
  // an active car there and the student are all free. Soonest first.
  const suggestionsQuery = z.object({
    locationId: z.coerce.number().int().positive().optional(),
    enrollmentId: z.coerce.number().int().positive().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    durationMin: z.coerce.number().int().min(15).max(480).default(60),
    stepMin: z.coerce.number().int().refine((n) => [15, 30, 60].includes(n), "15, 30 or 60").default(15),
    componentType: z.enum(["BTW_PRACTICE", "BTW_OBSERVATION", "ROAD_TEST", "BTW_PAIR"]).default("BTW_PRACTICE"),
    instructorId: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(50),
    // SCH-5: "best" ranks the student's previous instructor and lessons next
    // to the instructor's others first; "soonest" is plain time order.
    order: z.enum(["best", "soonest"]).default("best"),
    days: z.string().regex(/^[0-6](,[0-6])*$/).optional(),
    earliest: HHMM.optional(),
    latest: HHMM.optional(),
  });

  app.get("/api/tenants/:tenantId/scheduling/suggestions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const parsed = suggestionsQuery.safeParse(req.query);
      if (!parsed.success) return res.status(400).json({ message: "Invalid query", errors: parsed.error.errors });
      const q = parsed.data;
      const scope = await scopeFor(req, tenantId);

      let enrollment: Awaited<ReturnType<typeof storage.getEnrollmentById>> | undefined;
      let remainingHours: number | null = null;
      if (q.enrollmentId) {
        enrollment = await storage.getEnrollmentById(q.enrollmentId, tenantId);
        if (!enrollment || !inScope(scope, enrollment.locationId)) return res.status(404).json({ message: "Enrollment not found" });
        const outstanding = await storage.getOutstandingComponents(enrollment.id, tenantId);
        remainingHours = outstanding.components.find((c) => c.type === q.componentType)?.remainingHours ?? 0;
      }
      const locationId = q.locationId ?? enrollment?.locationId ?? null;
      if (!locationId) return res.status(400).json({ message: "locationId is required" });
      if (!inScope(scope, locationId)) return res.status(403).json({ message: "That location is outside your access" });
      const location = await storage.getLocation(locationId);
      if (!location || location.tenantId !== tenantId) return res.status(404).json({ message: "Location not found" });

      const now = new Date();
      const from = q.from ?? now;
      const to = q.to ?? new Date(from.getTime() + 7 * 86400000);
      if (to <= from) return res.status(400).json({ message: "to must be after from" });
      if (to.getTime() - from.getTime() > 31 * 86400000) return res.status(400).json({ message: "Ask for at most 31 days at a time" });

      const { timeZone, sessions, instructors, vehicles: vehicleList } =
        await loadDrivingResources(tenantId, locationId, from, to, { instructorId: q.instructorId });
      // The student can't be in two lessons at once.
      const busyStudent = enrollment ? await studentBusy(tenantId, enrollment.id, sessions) : [];

      const preferences = q.days || q.earliest || q.latest
        ? { daysOfWeek: q.days?.split(",").map(Number), earliest: q.earliest, latest: q.latest }
        : enrollment?.schedulingPreferences ?? null;

      // SCH-5: the instructor of the student's latest driving lesson.
      let previousInstructorId: string | null = null;
      if (enrollment) {
        const mine = (await storage.getBookings(tenantId, { enrollmentId: enrollment.id }))
          .filter((b) => b.status === "BOOKED" || b.status === "ATTENDED");
        let latest: { at: number; instructorId: string } | null = null;
        for (const b of mine) {
          const sess = await storage.getScheduleSession(b.sessionId, tenantId);
          if (!sess?.instructorId || sess.type === "CLASSROOM") continue;
          const at = new Date(sess.startAt).getTime();
          if (at <= now.getTime() && (!latest || at > latest.at)) latest = { at, instructorId: sess.instructorId };
        }
        previousInstructorId = latest?.instructorId ?? null;
      }

      // SCH-5: fill the free seat of an existing pair lesson before opening a new one.
      const pairSeats: Array<{ sessionId: number; startAt: string; endAt: string; instructorId: string | null; instructorName: string | null; vehicleId: number | null }> = [];
      if (q.componentType === "BTW_PAIR") {
        for (const sess of sessions) {
          if (sess.type !== "BTW_PAIR" || sess.status !== "SCHEDULED" || sess.locationId !== locationId) continue;
          if (new Date(sess.startAt) < now || new Date(sess.startAt) < from) continue;
          if ((sess.bookedCount ?? 0) >= (sess.capacity ?? 2)) continue;
          if (enrollment && !(await checkPairJoin({ tenantId, sessionId: sess.id, enrollmentId: enrollment.id })).ok) continue;
          pairSeats.push({
            sessionId: sess.id, startAt: new Date(sess.startAt).toISOString(), endAt: new Date(sess.endAt).toISOString(),
            instructorId: sess.instructorId, instructorName: sess.instructorId ? instructors.find((i) => i.id === sess.instructorId)?.name ?? null : null,
            vehicleId: sess.vehicleId,
          });
        }
        pairSeats.sort((a, b) => a.startAt.localeCompare(b.startAt));
      }

      const slots = suggestSlots({
        from, to, durationMin: q.durationMin, stepMin: q.stepMin, limit: q.limit, notBefore: now,
        instructors, vehicles: vehiclesFor(vehicleList, q.componentType), studentBusy: busyStudent, preferences, timeZone,
        preferInstructorId: previousInstructorId, order: q.order,
      });
      res.json({
        locationId,
        timeZone,
        durationMin: q.durationMin,
        componentType: q.componentType,
        remainingHours,
        preferences,
        previousInstructorId,
        pairSeats,
        slots,
      });
    } catch (err) {
      console.error("Failed to suggest slots:", err);
      res.status(500).json({ message: "Failed to suggest slots" });
    }
  });

  // SCH-1: everything the driving calendar draws for one location and day
  // range: instructors who drive there (availability, time off, sessions),
  // the lessons with their students, and the location's cars.
  const boardQuery = z.object({
    locationId: z.coerce.number().int().positive(),
    from: z.coerce.date(),
    to: z.coerce.date(),
  });

  app.get("/api/tenants/:tenantId/scheduling/driving-board", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const parsed = boardQuery.safeParse(req.query);
      if (!parsed.success) return res.status(400).json({ message: "Invalid query", errors: parsed.error.errors });
      const { locationId, from, to } = parsed.data;
      if (to <= from || to.getTime() - from.getTime() > 8 * 86400000) {
        return res.status(400).json({ message: "Ask for up to 8 days" });
      }
      if (!inScope(await scopeFor(req, tenantId), locationId)) return res.status(403).json({ message: "That location is outside your access" });
      const location = await storage.getLocation(locationId);
      if (!location || location.tenantId !== tenantId) return res.status(404).json({ message: "Location not found" });

      const r = await loadDrivingResources(tenantId, locationId, from, to);
      const instructorIds = new Set(r.instructors.map((i) => i.id));
      const vehicleNames = new Map((await storage.getVehicles(tenantId)).map((v) => [v.id, v.name]));
      const shown = r.sessions.filter((x) => x.instructorId && instructorIds.has(x.instructorId));
      const sessionBookings = await Promise.all(shown.map((x) => storage.getSessionBookings(x.id, tenantId)));
      const lessons = shown.map((x, i) => ({
        id: x.id,
        instructorId: x.instructorId,
        startAt: x.startAt,
        endAt: x.endAt,
        type: x.type,
        componentType: x.componentType,
        locationId: x.locationId,
        // Busy elsewhere: shown greyed, not draggable.
        atThisLocation: x.locationId === locationId,
        vehicleId: x.vehicleId,
        vehicleName: x.vehicleId ? vehicleNames.get(x.vehicleId) ?? null : null,
        capacity: x.capacity,
        students: sessionBookings[i]
          .filter((b) => b.status !== "CANCELLED")
          .map((b) => ({
            bookingId: b.id,
            enrollmentId: b.enrollmentId,
            status: b.status,
            componentType: b.componentType,
            practiceMinutes: b.practiceMinutes,
            observationMinutes: b.observationMinutes,
            name: b.enrollment ? `${b.enrollment.firstName} ${b.enrollment.lastName}` : null,
          })),
      }));
      res.json({
        locationId,
        timeZone: r.timeZone,
        instructors: r.instructors.map((i) => ({ id: i.id, name: i.name, windows: i.windows, timeOff: i.timeOff })),
        vehicles: r.vehicles.map((v) => ({ id: v.id, name: v.name })),
        lessons,
      });
    } catch (err) {
      console.error("Failed to load driving board:", err);
      res.status(500).json({ message: "Failed to load driving board" });
    }
  });

  // SCH-1: the side panel. Confirmed enrollments at the location that still
  // have practice or observation hours to book.
  app.get("/api/tenants/:tenantId/scheduling/driving-queue", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const locationId = parseInt(String(req.query.locationId));
      if (!Number.isFinite(locationId)) return res.status(400).json({ message: "locationId is required" });
      if (!inScope(await scopeFor(req, tenantId), locationId)) return res.status(403).json({ message: "That location is outside your access" });
      const q = String(req.query.q ?? "").trim().toLowerCase();

      const ACTIVE = new Set(["confirmed", "active", "in_progress"]);
      const rows = (await storage.getEnrollments(tenantId, q ? { search: q } : {}))
        .filter((e) => e.locationId === locationId && ACTIVE.has(e.status) && e.packageId)
        .slice(0, 300);
      const packages = new Map((await storage.getPackages(tenantId)).map((p) => [p.id, p]));
      const pairMinutes = (await storage.getTenant(tenantId))?.pairLessonMinutes ?? 120;
      const half = Math.ceil(pairMinutes / 2) / 60;
      const out = [];
      for (const e of rows) {
        const o = await storage.getOutstandingComponents(e.id, tenantId);
        const practice = o.components.find((c) => c.type === "BTW_PRACTICE")?.remainingHours ?? 0;
        const observation = o.components.find((c) => c.type === "BTW_OBSERVATION")?.remainingHours ?? 0;
        if (practice <= 0 && observation <= 0) continue;
        const pkg = e.packageId ? packages.get(e.packageId) : undefined;
        out.push({
          enrollmentId: e.id,
          studentKey: e.userId ?? `email:${e.email.trim().toLowerCase()}`,
          name: `${e.firstName} ${e.lastName}`,
          email: e.email,
          phone: e.phone,
          packageName: pkg?.name ?? null,
          remaining: { BTW_PRACTICE: practice, BTW_OBSERVATION: observation },
          inClassGate: o.inClassGate,
          defaultComponentType: practice > 0 ? "BTW_PRACTICE" : "BTW_OBSERVATION",
          // SCH-1: the package sets the usual lesson length (1h if unset).
          defaultDurationMin: pkg?.lessonDurationMinutes ?? 60,
          // SCH-3: teen packages with both kinds of hours can share a pair lesson.
          pairEligible: pkg?.audience !== "ADULTS"
            && o.components.some((c) => c.type === "BTW_PRACTICE") && o.components.some((c) => c.type === "BTW_OBSERVATION")
            && practice >= half && observation >= half,
        });
      }
      out.sort((a, b) => a.name.localeCompare(b.name));
      res.json({ students: out, pairLessonMinutes: pairMinutes });
    } catch (err) {
      console.error("Failed to load driving queue:", err);
      res.status(500).json({ message: "Failed to load driving queue" });
    }
  });

  // SCH-1: would this drop be accepted, and with which car? Called while
  // dragging, so the refusal reason shows before the drop.
  const dropCheckSchema = z.object({
    locationId: z.number().int().positive(),
    // Not needed when joining a pair lesson (the lesson has them).
    instructorId: z.string().min(1).optional(),
    startAt: z.coerce.date().optional(),
    endAt: z.coerce.date().optional(),
    vehicleId: z.number().int().positive().nullable().optional(),
    enrollmentId: z.number().int().positive().nullable().optional(),
    sessionId: z.number().int().positive().nullable().optional(),
    // SCH-3: drop a student onto a pair lesson's free seat.
    joinSessionId: z.number().int().positive().nullable().optional(),
    componentType: z.enum(["BTW_PRACTICE", "BTW_OBSERVATION", "ROAD_TEST", "BTW_PAIR"]).default("BTW_PRACTICE"),
  })
    .refine((b) => !!b.joinSessionId || (!!b.instructorId && !!b.startAt && !!b.endAt), { message: "instructorId, startAt and endAt are required", path: ["instructorId"] })
    .refine((b) => !b.startAt || !b.endAt || b.endAt > b.startAt, { message: "endAt must be after startAt", path: ["endAt"] });

  app.post("/api/tenants/:tenantId/scheduling/check", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const parsed = dropCheckSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      const sid = parsed.data.sessionId ?? parsed.data.joinSessionId;
      if (sid) {
        const sess = await storage.getScheduleSession(sid, tenantId);
        if (!sess) return res.status(404).json({ message: "Session not found" });
      }
      if (parsed.data.joinSessionId) {
        if (!parsed.data.enrollmentId) return res.status(400).json({ message: "enrollmentId is required to join" });
        return res.json(await checkPairJoin({ tenantId, sessionId: parsed.data.joinSessionId, enrollmentId: parsed.data.enrollmentId }));
      }
      const d = parsed.data;
      res.json(await checkDrivingDrop({ tenantId, ...d, instructorId: d.instructorId!, startAt: d.startAt!, endAt: d.endAt! }));
    } catch (err) {
      console.error("Failed to check drop:", err);
      res.status(500).json({ message: "Failed to check" });
    }
  });

  // SCH-3: paired teen lessons. One instructor and car, two teens; each
  // drives half and observes half (the split is the default until the
  // school says otherwise; the length is tenants.pairLessonMinutes).
  const pairCreateSchema = z.object({
    instructorId: z.string().min(1),
    locationId: z.number().int().positive(),
    vehicleId: z.number().int().positive().nullable().optional(),
    startAt: z.coerce.date(),
    endAt: z.coerce.date().optional(),
    notes: z.string().max(1000).nullable().optional(),
    sendConfirmationEmail: z.boolean().optional(),
  });

  async function emailPairBooking(tenantId: number, enrollmentId: number, session: { startAt: Date | string; locationId: number | null }) {
    const enr = await storage.getEnrollmentById(enrollmentId, tenantId);
    if (!enr?.email) return;
    const whenText = formatSessionTime(session.startAt, (await storage.getTimeZoneResolver(tenantId))(session.locationId));
    const { sendEmail } = await import("./email-service");
    await sendEmail({
      tenantId,
      to: enr.email,
      recipientUserId: enr.userId || null,
      subject: "Driving lesson confirmation",
      body: `Hi ${enr.firstName},\n\nYour driving lesson is scheduled for ${whenText}. You'll share it with another student: each of you drives for half and observes for half.\n\nWe'll see you then.`,
    });
  }

  const pairStatus = (code?: string) => (code === "NOT_FOUND" ? 404 : code === "FULL" || code === "ALREADY_BOOKED" ? 409 : 400);

  app.post("/api/tenants/:tenantId/enrollments/:id/pair-sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const parsed = pairCreateSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      const minutes = (await storage.getTenant(tenantId))?.pairLessonMinutes ?? 120;
      const startAt = parsed.data.startAt;
      const endAt = parsed.data.endAt ?? new Date(startAt.getTime() + minutes * 60000);
      if (endAt <= startAt) return res.status(400).json({ message: "endAt must be after startAt" });
      const blocked = await feesBlock((await storage.getTenant(tenantId))!, parseInt(req.params.id));
      if (blocked) return res.status(402).json(blocked);
      const result = await storage.createPairSessionAtomic({
        tenantId,
        enrollmentId: parseInt(req.params.id),
        instructorId: parsed.data.instructorId,
        locationId: parsed.data.locationId,
        vehicleId: parsed.data.vehicleId ?? null,
        startAt,
        endAt,
        notes: parsed.data.notes ?? null,
        actorUserId: access.userId,
      });
      if (!result.ok) return res.status(pairStatus(result.code)).json(result);
      if (parsed.data.sendConfirmationEmail) await emailPairBooking(tenantId, parseInt(req.params.id), result.session!);
      res.status(201).json(result);
    } catch (err) {
      console.error("Failed to create pair lesson:", err);
      res.status(500).json({ message: "Failed to create pair lesson" });
    }
  });

  app.post("/api/tenants/:tenantId/sessions/:id/pair-join", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const enrollmentId = Number(req.body?.enrollmentId);
      if (!Number.isInteger(enrollmentId) || enrollmentId <= 0) return res.status(400).json({ message: "enrollmentId is required" });
      const blocked = await feesBlock((await storage.getTenant(tenantId))!, enrollmentId);
      if (blocked) return res.status(402).json(blocked);
      const result = await storage.joinPairSessionAtomic({ tenantId, sessionId: parseInt(req.params.id), enrollmentId, actorUserId: access.userId });
      if (!result.ok) return res.status(pairStatus(result.code)).json(result);
      if (req.body?.sendConfirmationEmail) await emailPairBooking(tenantId, enrollmentId, result.session!);
      res.json(result);
    } catch (err) {
      console.error("Failed to join pair lesson:", err);
      res.status(500).json({ message: "Failed to join pair lesson" });
    }
  });

  app.post("/api/tenants/:tenantId/sessions/:id/make-solo", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const result = await storage.makePairSessionSolo({ tenantId, sessionId: parseInt(req.params.id), actorUserId: access.userId });
      if (!result.ok) return res.status(pairStatus(result.code)).json(result);
      res.json(result);
    } catch (err) {
      console.error("Failed to make lesson solo:", err);
      res.status(500).json({ message: "Failed to make lesson solo" });
    }
  });

  // SCH-2: servicing blocks on a vehicle.
  const vehicleBlockSchema = z.object({
    startAt: z.coerce.date(),
    endAt: z.coerce.date(),
    reason: z.string().max(500).nullable().optional(),
  }).refine((b) => b.endAt > b.startAt, { message: "endAt must be after startAt", path: ["endAt"] });

  app.get("/api/tenants/:tenantId/vehicles/:id/blocks", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF))) return;
      const vehicle = await storage.getVehicle(parseInt(req.params.id), tenantId);
      if (!vehicle) return res.status(404).json({ message: "Vehicle not found" });
      const from = req.query.from ? new Date(String(req.query.from)) : undefined;
      const to = req.query.to ? new Date(String(req.query.to)) : undefined;
      res.json(await storage.getVehicleBlocks(tenantId, { vehicleId: vehicle.id, from, to }));
    } catch (err) {
      res.status(500).json({ message: "Failed to load vehicle blocks" });
    }
  });

  app.post("/api/tenants/:tenantId/vehicles/:id/blocks", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const vehicle = await storage.getVehicle(parseInt(req.params.id), tenantId);
      if (!vehicle) return res.status(404).json({ message: "Vehicle not found" });
      const parsed = vehicleBlockSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      const block = await storage.createVehicleBlock({
        tenantId, vehicleId: vehicle.id, startAt: parsed.data.startAt, endAt: parsed.data.endAt,
        reason: parsed.data.reason ?? null, createdByUserId: access.userId,
      });
      // Lessons already booked in that car during the block need moving.
      const clashing = (await storage.getScheduleSessions(tenantId, { from: new Date(block.startAt.getTime() - 86400000), to: block.endAt }))
        .filter((x) => x.vehicleId === vehicle.id && x.status !== "CANCELLED"
          && new Date(x.startAt) < block.endAt && new Date(x.endAt) > block.startAt)
        .map((x) => ({ id: x.id, startAt: x.startAt, endAt: x.endAt }));
      res.status(201).json({ block, clashingSessions: clashing });
    } catch (err) {
      console.error("Failed to create vehicle block:", err);
      res.status(500).json({ message: "Failed to create vehicle block" });
    }
  });

  app.delete("/api/tenants/:tenantId/vehicles/:id/blocks/:blockId", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const block = await storage.getVehicleBlock(parseInt(req.params.blockId), tenantId);
      if (!block || block.vehicleId !== parseInt(req.params.id)) return res.status(404).json({ message: "Block not found" });
      await storage.deleteVehicleBlock(block.id, tenantId);
      res.json({ message: "Block removed" });
    } catch (err) {
      res.status(500).json({ message: "Failed to remove vehicle block" });
    }
  });

  app.post("/api/tenants/:tenantId/sessions/:id/cancel-and-reschedule", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const sessionId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const { newStartAt, newEndAt, newInstructorId, newLocationId, newVehicleId, emailSubject, emailBody } = req.body || {};
      if (!newStartAt || !newEndAt) return res.status(400).json({ message: "newStartAt and newEndAt are required" });
      if (new Date(newEndAt) <= new Date(newStartAt)) {
        return res.status(400).json({ message: "newEndAt must be after newStartAt" });
      }
      // FEE-1: the office moves lessons for many reasons; it charges the late
      // fee only when it says the student asked (chargeLateFee: true).
      const before = await storage.getScheduleSession(sessionId, tenantId);
      const lateBookings = req.body?.chargeLateFee === true && before && isLateChange((await storage.getTenant(tenantId))!, before.startAt)
        ? await storage.getBookings(tenantId, { sessionId, status: "BOOKED" })
        : [];

      const result = await storage.cancelAndRescheduleSession({
        tenantId,
        sessionId,
        newStartAt: new Date(newStartAt),
        newEndAt: new Date(newEndAt),
        newInstructorId: newInstructorId || null,
        newLocationId: newLocationId !== undefined ? (newLocationId ? Number(newLocationId) : null) : undefined,
        newVehicleId: newVehicleId !== undefined ? (newVehicleId ? Number(newVehicleId) : null) : undefined,
        actorUserId: req.user.claims.sub,
      });
      if (!result.ok) return res.status(400).json(result);
      if (lateBookings.length) {
        const tenant = (await storage.getTenant(tenantId))!;
        for (const b of lateBookings) await chargeLateChange(tenant, b, "LATE_RESCHEDULE", req.user.claims.sub);
      }

      const { sendEmail } = await import("./email-service");
      const subjectDefault = `Your session has been rescheduled`;
      const newTz = (await storage.getTimeZoneResolver(tenantId))(result.newSession?.locationId ?? null);
      const bodyDefault = `Your driving school session has been rescheduled to ${formatSessionTime(newStartAt, newTz)}. Please update your calendar.`;
      const subject = emailSubject || subjectDefault;
      const body = emailBody || bodyDefault;
      const emailResults: any[] = [];
      const recipients = new Set<string>();
      const notifiedUsers = new Set<string>();
      for (const b of result.movedBookings || []) {
        const enr = b.enrollmentId ? await storage.getEnrollmentById(b.enrollmentId, tenantId) : null;
        if (!enr) continue;
        // FAM-3: linked guardians hear about it too.
        const targets = [enr.email, ...(await parentEmailsFor(enr))].filter((e): e is string => !!e);
        for (const to of targets) {
          if (recipients.has(to)) continue;
          recipients.add(to);
          const r = await sendEmail({
            tenantId, to,
            recipientUserId: enr.userId || null,
            subject, body,
            sessionId: sessionId,
            bookingId: b.id,
            actorUserId: req.user.claims.sub,
          });
          if (result.newSession?.id) {
            const action: "email_sent" | "email_failed" | "email_skipped" =
              r.status === "sent" ? "email_sent" : r.status === "skipped_no_provider" ? "email_skipped" : "email_failed";
            await db.insert(sessionActivityLog).values({
              tenantId,
              sessionId: result.newSession.id,
              action,
              actorUserId: req.user.claims.sub,
              message: `Reschedule notification ${r.status} → ${to}`,
              payload: { recipient: to, providerStatus: r.status, originalSessionId: sessionId },
            });
          }
          emailResults.push({ to, status: r.status });
        }
        if (enr.userId && !notifiedUsers.has(enr.userId)) {
          notifiedUsers.add(enr.userId);
          await notifyUser(
            enr.userId,
            "Your session was rescheduled",
            `New time: ${formatSessionTime(newStartAt, newTz)}`,
            `/student/sessions`,
          );
        }
      }
      res.json({ ...result, emails: emailResults });
    } catch (err) {
      console.error("Failed to cancel-and-reschedule session:", err);
      res.status(500).json({ message: "Failed to cancel and reschedule session" });
    }
  });

  app.get("/api/tenants/:tenantId/sessions/:id/activity", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const sessionId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const { getSessionActivity, getSessionEmails } = await import("./email-service");
      const [activity, emails] = await Promise.all([
        getSessionActivity(tenantId, sessionId),
        getSessionEmails(tenantId, sessionId),
      ]);
      res.json({ activity, emails });
    } catch (err) {
      console.error("Failed to load session activity:", err);
      res.status(500).json({ message: "Failed to load session activity" });
    }
  });

  app.get("/api/tenants/:tenantId/sessions/:id/bookings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const sessionId = parseInt(req.params.id);
      const session = await storage.getScheduleSession(sessionId, tenantId);
      if (!session) return res.status(404).json({ message: "Session not found" });
      if (access.isInstructorOnly && session.instructorId !== access.userId) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const bookingsList = await storage.getSessionBookings(sessionId, tenantId);
      res.json(access.isInstructorOnly
        ? bookingsList.map(b => ({ ...b, enrollment: b.enrollment ? stripEnrollmentMoney(b.enrollment) : b.enrollment }))
        : bookingsList);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch session bookings" });
    }
  });

  // ===== Phase 2: Bookings =====

  app.get("/api/tenants/:tenantId/bookings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const filters: any = {};
      if (req.query.sessionId) filters.sessionId = parseInt(req.query.sessionId);
      if (req.query.enrollmentId) filters.enrollmentId = parseInt(req.query.enrollmentId);
      if (req.query.userId) filters.userId = req.query.userId;
      if (req.query.status) filters.status = req.query.status;
      let list = await storage.getBookings(tenantId, filters);
      const scope = await scopeFor(req, tenantId);
      if (scope) {
        const sessionLoc = new Map((await storage.getScheduleSessions(tenantId, {})).map(s => [s.id, s.locationId]));
        list = filterToScope(scope, list, b => sessionLoc.get(b.sessionId));
      }
      res.json(list);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch bookings" });
    }
  });

  // SEC-2: booking create/cancel. The caller must be a school admin, or the
  // student (or linked parent) who owns the enrollment. Seat + credit changes
  // run in one transaction (storage.bookSessionAtomic / cancelBookingAtomic).
  const BOOKING_ROLES = [...ROLE_GROUPS.ADMIN, ...ROLE_GROUPS.SELF];

  // FIX-4: a booking debits the session's length in hours (rounded up, at
  // least 1) and records which package component it counts toward.
  const BTW_COMPONENTS = ["BTW_OBSERVATION", "BTW_PRACTICE", "ROAD_TEST"] as const;
  function bookingTerms(session: { type: string; componentType?: string | null; startAt: Date; endAt: Date }) {
    const creditType: "CLASSROOM" | "DRIVE" = session.type === "CLASSROOM" ? "CLASSROOM" : "DRIVE";
    const ms = new Date(session.endAt).getTime() - new Date(session.startAt).getTime();
    const creditAmount = Math.max(1, Math.ceil(ms / 3600000));
    const componentType = (session.componentType
      ?? (session.type === "CLASSROOM" ? "IN_CLASS" : (BTW_COMPONENTS as readonly string[]).includes(session.type) ? session.type : null)) as any;
    return { creditType, creditAmount, componentType };
  }
  const BOOK_ERRORS: Record<string, [number, string]> = {
    SESSION_NOT_FOUND: [404, "Session not found"],
    SESSION_UNAVAILABLE: [400, "Session is not available for booking"],
    SESSION_FULL: [400, "Session is full"],
    ENROLLMENT_NOT_FOUND: [404, "Enrollment not found"],
    ALREADY_BOOKED: [409, "Already booked for this session"],
  };

  app.post("/api/tenants/:tenantId/bookings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, BOOKING_ROLES);
      if (!access) return;
      const sessionId = Number(req.body?.sessionId);
      const enrollmentId = Number(req.body?.enrollmentId);
      if (!Number.isInteger(sessionId) || !Number.isInteger(enrollmentId)) {
        return res.status(400).json({ message: "sessionId and enrollmentId are required" });
      }

      const session = await storage.getScheduleSession(sessionId, tenantId);
      if (!session) return res.status(404).json({ message: "Session not found" });
      const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      if (!canActOnEnrollment(access, enrollment)) return res.status(403).json({ message: "Forbidden" });

      if (session.status !== "SCHEDULED") return res.status(400).json({ message: "Session is not available for booking" });
      if (session.bookedCount >= session.capacity) return res.status(400).json({ message: "Session is full" });
      const bookableStatuses = ["confirmed", "active", "in_progress"];
      if (enrollment.status === "awaiting_approval") {
        return res.status(400).json({ message: AWAITING_APPROVAL_MESSAGE, code: "AWAITING_APPROVAL" });
      }
      if (!bookableStatuses.includes(enrollment.status)) {
        return res.status(400).json({ message: "Enrollment must be confirmed before booking sessions" });
      }

      // SCH-3: pair lessons are booked through pair-join, which records the split.
      if (session.type === "BTW_PAIR") {
        return res.status(400).json({ message: "This is a pair lesson; the office adds students to it.", code: "PAIR_SESSION" });
      }
      // FEE-1: owed fees block new bookings when the school says so.
      const blocked = await feesBlock((await storage.getTenant(tenantId))!, enrollment.id);
      if (blocked) return res.status(402).json(blocked);
      const { creditType, creditAmount, componentType } = bookingTerms(session);
      if (componentType === "ROAD_TEST") {
        const refusal = await roadTestGate(req, tenantId, enrollment.id);
        if (refusal) return res.status(409).json(refusal);
      }

      const btwTypes = ["BTW_OBSERVATION", "BTW_PRACTICE", "ROAD_TEST"];
      const isBtwSession = btwTypes.includes(session.type) || (!!session.componentType && btwTypes.includes(session.componentType));
      if (isBtwSession) {
        const outstanding = await storage.getOutstandingComponents(enrollmentId, tenantId);
        if (outstanding.inClassGate) {
          return res.status(409).json({
            message: "In-class component must be completed at this school before BTW or Road Test sessions can be booked.",
            gate: true,
            componentType: "IN_CLASS",
            outstanding,
          });
        }
      }

      const result = await storage.bookSessionAtomic({
        tenantId,
        sessionId,
        enrollmentId,
        // The booking belongs to the student, even when an admin or parent books it.
        userId: enrollment.userId ?? access.userId,
        creditType,
        creditAmount,
        componentType,
      });
      if (!result.ok) {
        if (result.code === "INSUFFICIENT_CREDITS") {
          return res.status(400).json({ message: `Insufficient ${creditType.toLowerCase()} credits: this session needs ${creditAmount}` });
        }
        const [status, message] = BOOK_ERRORS[result.code];
        return res.status(status).json({ message });
      }
      const booking = result.booking;

      if (enrollment.status === "confirmed" || enrollment.status === "active") {
        await storage.updateEnrollment(enrollmentId, tenantId, {
          status: "in_progress",
        } as any);
      }

      const newBalance = await storage.getCreditBalance(enrollmentId, creditType);
      const otherType = creditType === "CLASSROOM" ? "DRIVE" : "CLASSROOM";
      const otherBalance = await storage.getCreditBalance(enrollmentId, otherType);
      if (newBalance <= 0 && otherBalance <= 0) {
        await storage.updateEnrollment(enrollmentId, tenantId, {
          status: "completed",
        } as any);
      }

      // FAM-3: a student booking for themselves; their parents get a note.
      if (!access.isStaff) {
        await notifyParents({ tenantId, enrollment, kind: "booked", startAt: session.startAt, locationId: session.locationId ?? null, actorEmail: req.user.claims.email ?? null, sessionId: session.id, bookingId: booking.id })
          .catch((err) => console.error("[FAM-3] parent notice failed:", err));
      }

      res.status(201).json(booking);
    } catch (error) {
      console.error("Failed to create booking:", error);
      res.status(500).json({ message: "Failed to create booking" });
    }
  });

  app.post("/api/tenants/:tenantId/bookings/:id/cancel", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const bookingId = parseInt(req.params.id);
      const access = await requireTenantRole(req, res, tenantId, BOOKING_ROLES);
      if (!access) return;

      const booking = await storage.getBooking(bookingId, tenantId);
      if (!booking) return res.status(404).json({ message: "Booking not found" });
      const enrollment = await storage.getEnrollmentById(booking.enrollmentId, tenantId);
      if (!enrollment || !canActOnEnrollment(access, enrollment)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      if (booking.status !== "BOOKED") return res.status(400).json({ message: "Booking cannot be cancelled" });

      const tenant = await storage.getTenant(tenantId);
      const session = await storage.getScheduleSession(booking.sessionId, tenantId);
      const result = await storage.cancelBookingAtomic({
        tenantId,
        bookingId,
        reason: req.body?.reason || null,
        windowHours: tenant?.cancellationWindowHours ?? 24,
      });
      if (!result.ok) {
        return result.code === "BOOKING_NOT_FOUND"
          ? res.status(404).json({ message: "Booking not found" })
          : res.status(400).json({ message: "Booking cannot be cancelled" });
      }

      // FEE-1: a student's or parent's late cancel is charged; the office's
      // only when it says so (chargeLateFee: true).
      let fee = null;
      const chargeIt = access.isStaff ? req.body?.chargeLateFee === true : true;
      if (tenant && session && chargeIt && isLateChange(tenant, session.startAt)) {
        fee = await chargeLateChange(tenant, booking, "LATE_CANCEL", access.userId);
      }
      // SCH-4: a lesson booked from a published slot frees the slot again.
      if (session) await releaseSlotForSession(tenantId, session.id);
      if (session && !access.isStaff) {
        await notifyParents({ tenantId, enrollment, kind: "cancelled", startAt: session.startAt, locationId: session.locationId ?? null, actorEmail: req.user.claims.email ?? null, sessionId: session.id, bookingId: booking.id })
          .catch((err) => console.error("[FAM-3] parent notice failed:", err));
      }

      res.json({ cancelled: true, creditRestored: result.creditRestored, fee });
    } catch (error) {
      console.error("Failed to cancel booking:", error);
      res.status(500).json({ message: "Failed to cancel booking" });
    }
  });

  app.patch("/api/tenants/:tenantId/bookings/:id/attendance", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const { status } = req.body;
      if (!["ATTENDED", "NO_SHOW"].includes(status)) {
        return res.status(400).json({ message: "Status must be ATTENDED or NO_SHOW" });
      }
      const bookingId = parseInt(req.params.id);
      const existing = await storage.getBooking(bookingId, tenantId);
      if (!existing) return res.status(404).json({ message: "Booking not found" });
      if (existing.status === "CANCELLED") return res.status(400).json({ message: "This booking was cancelled" });
      // An instructor marks attendance only on sessions they teach (SEC-1 rule).
      if (access.isInstructorOnly) {
        const session = await storage.getScheduleSession(existing.sessionId, tenantId);
        if (session?.instructorId !== access.userId) return res.status(403).json({ message: "Forbidden" });
      }
      const booking = await storage.updateBooking(bookingId, tenantId, { status: status as any });
      const fee = await onAttendanceChange((await storage.getTenant(tenantId))!, existing, existing.status, status, access.userId);
      syncJourneySoon(tenantId, existing.enrollmentId);
      res.json({ ...booking, fee });
    } catch (error) {
      console.error("Failed to update attendance:", error);
      res.status(500).json({ message: "Failed to update attendance" });
    }
  });

  // ===== STU-3: road test eligibility =====

  /**
   * Null when the road test may be booked. Admins may book anyway with
   * `eligibilityOverride: "<why>"` in the body; the override is audited.
   */
  async function roadTestGate(req: any, tenantId: number, enrollmentId: number, callerIsAdmin?: boolean) {
    const access = callerIsAdmin ? null : await getTenantAccess(tenantId, req.user.claims.sub);
    const isAdmin = callerIsAdmin || !!access?.isAdmin;
    const note = isAdmin && typeof req.body?.eligibilityOverride === "string" ? req.body.eligibilityOverride.trim().slice(0, 1000) : "";
    const refusal = await roadTestBlock(tenantId, enrollmentId, null);
    if (!refusal) return null;
    if (!note) return { ...refusal, canOverride: isAdmin };
    await storage.createAuditEvent({
      tenantId,
      actorUserId: req.user.claims.sub,
      action: "road_test_eligibility_override",
      targetType: "enrollment",
      targetId: enrollmentId,
      details: { note, outstanding: refusal.eligibility.outstanding.map((r) => r.code) },
    } as any);
    return null;
  }

  app.get("/api/tenants/:tenantId/enrollments/:id/road-test-eligibility", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
      if (!access) return;
      const enrollment = await storage.getEnrollmentById(parseInt(req.params.id), tenantId);
      const allowed = enrollment && (access.isStaff ? inScope(await scopeFor(req, tenantId), enrollment.locationId) : ownsEnrollment(access, enrollment));
      if (!enrollment || !allowed) return res.status(404).json({ message: "Enrollment not found" });
      const e = await eligibilityFor(tenantId, enrollment.id);
      if (access.isInstructorOnly) e!.amountOwedCents = 0;
      res.json({ ...e, rules: rulesFor(await storage.getTenant(tenantId)) });
    } catch (err) {
      console.error("Failed to check road test eligibility:", err);
      res.status(500).json({ message: "Failed to check eligibility" });
    }
  });

  // ===== STU-2: journeys =====

  /** An instructor sees the steps but not what's owed. */
  const journeyWithoutMoney = (j: NonNullable<Awaited<ReturnType<typeof journeyFor>>>) => ({
    ...j,
    steps: j.steps.map((st) => st.key === "ROAD_TEST_ELIGIBLE" && /owe/i.test(`${st.detail} ${st.action}`)
      ? { ...st, detail: null, action: st.action ? "Finish what the road test needs" : null } : st),
    summary: /owe/i.test(j.summary) ? j.summary.replace(/:.*$/, ": Finish what the road test needs") : j.summary,
  });

  app.get("/api/tenants/:tenantId/enrollments/:id/journey", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
      if (!access) return;
      const enrollment = await storage.getEnrollmentById(parseInt(req.params.id), tenantId);
      const allowed = enrollment && (access.isStaff ? inScope(await scopeFor(req, tenantId), enrollment.locationId) : ownsEnrollment(access, enrollment));
      if (!enrollment || !allowed) return res.status(404).json({ message: "Enrollment not found" });
      const j = await syncJourney(tenantId, enrollment.id);
      res.json(access.isInstructorOnly ? journeyWithoutMoney(j!) : j);
    } catch (err) {
      console.error("Failed to load journey:", err);
      res.status(500).json({ message: "Failed to load journey" });
    }
  });

  // Student portal: a journey per enrollment of mine (or my linked student's).
  app.get("/api/tenants/:tenantId/student/journeys", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
      if (!access) return;
      const mine = (await storage.getEnrollments(tenantId, {}))
        .filter((e) => ownsEnrollment(access, e) && !["cancelled", "refunded", "expired"].includes(e.status ?? ""));
      const pkgNames = new Map((await storage.getPackages(tenantId)).map((p) => [p.id, p.name]));
      const journeys = [];
      for (const e of mine) {
        const j = await syncJourney(tenantId, e.id);
        if (!j) continue;
        // SHOP-1: out of hours to book for a lesson type? Offer the add-on that gives more.
        let suggestion: { packageId: number; name: string; priceCents: number; message: string } | null = null;
        if (!j.complete) {
          const outstanding = await storage.getOutstandingComponents(e.id, tenantId);
          const empty = outstanding.components.filter((c) => ["BTW_PRACTICE", "BTW_OBSERVATION", "IN_CLASS"].includes(c.type)
            && c.remainingHours <= 0);
          if (empty.length) {
            const offers = await offersFor(tenantId, e);
            for (const c of empty) {
              const o = offers.find((x) => x.components.some((k) => k.type === c.type));
              if (!o) continue;
              const hours = o.components.find((k) => k.type === c.type)!.hours;
              const what = c.type === "IN_CLASS" ? "classroom" : c.type === "BTW_OBSERVATION" ? "observation" : "driving";
              suggestion = { packageId: o.packageId, name: o.name, priceCents: o.priceCents, message: `You have 0 ${what} hours left to book; add ${hours} hour${hours === 1 ? "" : "s"}.` };
              break;
            }
          }
        }
        journeys.push({
          ...j,
          suggestion,
          studentName: `${e.firstName ?? ""} ${e.lastName ?? ""}`.trim(),
          packageName: e.packageId ? pkgNames.get(e.packageId) ?? null : null,
          steps: j.steps.map(({ override, ...st }) => ({ ...st, overridden: !!override })),
        });
      }
      res.json({ journeys });
    } catch (err) {
      console.error("Failed to load journeys:", err);
      res.status(500).json({ message: "Failed to load journeys" });
    }
  });

  // An admin marks a step done (or not done) with a note; `done: null` goes
  // back to what the records say.
  app.put("/api/tenants/:tenantId/enrollments/:id/journey/:step", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const enrollment = await storage.getEnrollmentById(parseInt(req.params.id), tenantId);
      if (!enrollment || !inScope(await scopeFor(req, tenantId), enrollment.locationId)) return res.status(404).json({ message: "Enrollment not found" });
      const step = String(req.params.step);
      if (!(STEP_KEYS as string[]).includes(step)) return res.status(400).json({ message: "Unknown step" });
      const done = req.body?.done;
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) : "";
      if (done !== null && typeof done !== "boolean") return res.status(400).json({ message: "done must be true, false or null" });
      if (done !== null && !note) return res.status(400).json({ message: "Add a note saying why" });
      const overrides = { ...(enrollment.journeyOverrides ?? {}) };
      if (done === null) delete overrides[step];
      else overrides[step] = { done, note, by: access.userId, at: new Date().toISOString() };
      await storage.updateEnrollment(enrollment.id, tenantId, { journeyOverrides: overrides } as any);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: access.userId,
        action: "journey_step_override",
        targetType: "enrollment",
        targetId: enrollment.id,
        details: { step, done, note },
      } as any);
      res.json(await syncJourney(tenantId, enrollment.id));
    } catch (err) {
      console.error("Failed to override journey step:", err);
      res.status(500).json({ message: "Failed to save" });
    }
  });

  // The learner permit's issue date: on the student's membership, or on their
  // enrollments when they have no account. `:key` as for the profile.
  app.patch("/api/tenants/:tenantId/students/:key/permit", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const raw = req.body?.permitIssuedAt;
      const permitIssuedAt = raw === null || raw === "" ? null : toYmd(String(raw));
      if (raw !== null && raw !== "" && !permitIssuedAt) return res.status(400).json({ message: "Use a date like 2026-05-31" });
      const today = new Date().toISOString().slice(0, 10);
      if (permitIssuedAt && permitIssuedAt > today) return res.status(400).json({ message: "The issue date can't be in the future" });
      const key = await resolveStudentKey(parseStudentKey(String(req.params.key)), (id) => storage.getStudent(tenantId, id));
      if (!key) return res.status(404).json({ message: "Student not found" });
      const scope = await scopeFor(req, tenantId);
      const account = key.userId ? await storage.getUser(key.userId) : undefined;
      const rows = filterToScope(scope, await storage.getStudentEnrollments(tenantId, { userId: key.userId, email: key.email ?? account?.email ?? null, studentId: key.studentId }));
      if (rows.length === 0) return res.status(404).json({ message: "Student not found" });
      const storedOn = await savePermitIssuedAt(tenantId, rows, permitIssuedAt, key.userId);
      res.json({ permitIssuedAt, storedOn });
    } catch (err) {
      console.error("Failed to save permit date:", err);
      res.status(500).json({ message: "Failed to save permit date" });
    }
  });

  // ===== FEE-1: student charges =====

  const chargeTotals = (rows: StudentCharge[]) => ({
    owedCents: rows.filter((c) => c.status === "OWED").reduce((n, c) => n + c.amountCents, 0),
  });

  // Payments page: every charge (default OWED) in the caller's locations, with the student's name.
  app.get("/api/tenants/:tenantId/charges", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const status = ["OWED", "PAID", "WAIVED"].includes(String(req.query.status)) ? String(req.query.status) as StudentCharge["status"] : req.query.status === "all" ? undefined : "OWED";
      const scope = await scopeFor(req, tenantId);
      const enrollmentsInScope = filterToScope(scope, await storage.getEnrollments(tenantId, {}));
      const byId = new Map(enrollmentsInScope.map((e) => [e.id, e]));
      const rows = await storage.listCharges(tenantId, { enrollmentIds: Array.from(byId.keys()), status });
      res.json({
        charges: rows.map((c) => {
          const e = byId.get(c.enrollmentId)!;
          return { ...c, studentName: `${e.firstName} ${e.lastName}`.trim(), studentUserId: e.userId, studentEmail: e.email };
        }),
        ...chargeTotals(rows),
      });
    } catch (err) {
      console.error("Failed to list charges:", err);
      res.status(500).json({ message: "Failed to list charges" });
    }
  });

  async function chargeEnrollment(req: any, res: any, tenantId: number, enrollmentId: number) {
    const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
    if (!enrollment || !inScope(await scopeFor(req, tenantId), enrollment.locationId)) {
      res.status(404).json({ message: "Enrollment not found" });
      return null;
    }
    return enrollment;
  }

  app.get("/api/tenants/:tenantId/enrollments/:id/charges", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const enrollment = await chargeEnrollment(req, res, tenantId, parseInt(req.params.id));
      if (!enrollment) return;
      const rows = await storage.listCharges(tenantId, { enrollmentIds: [enrollment.id] });
      res.json({ charges: rows, ...chargeTotals(rows) });
    } catch (err) {
      res.status(500).json({ message: "Failed to list charges" });
    }
  });

  const manualChargeSchema = z.object({
    amountCents: z.number().int().min(1).max(1_000_000),
    description: z.string().trim().min(1).max(300),
    sendEmail: z.boolean().optional(),
  });
  app.post("/api/tenants/:tenantId/enrollments/:id/charges", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const parsed = manualChargeSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      const enrollment = await chargeEnrollment(req, res, tenantId, parseInt(req.params.id));
      if (!enrollment) return;
      const charge = await storage.createCharge({
        tenantId, enrollmentId: enrollment.id, type: "MANUAL",
        amountCents: parsed.data.amountCents, description: parsed.data.description, createdBy: access.userId,
      });
      if (charge && parsed.data.sendEmail) fireAndForget(() => sendChargeNotice(charge.id, tenantId), `charge notice #${charge.id}`);
      res.status(201).json(charge);
    } catch (err) {
      console.error("Failed to add charge:", err);
      res.status(500).json({ message: "Failed to add charge" });
    }
  });

  app.post("/api/tenants/:tenantId/charges/:id/waive", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const note = String(req.body?.note ?? "").trim().slice(0, 1000);
      if (!note) return res.status(400).json({ message: "Say why the fee is waived" });
      const charge = await storage.getCharge(parseInt(req.params.id), tenantId);
      if (!charge || !(await chargeEnrollment(req, res, tenantId, charge.enrollmentId))) {
        if (!res.headersSent) res.status(404).json({ message: "Charge not found" });
        return;
      }
      const waived = await storage.waiveCharge(charge.id, tenantId, access.userId, note);
      if (!waived) return res.status(409).json({ message: `This charge is already ${charge.status.toLowerCase()}` });
      res.json(waived);
    } catch (err) {
      res.status(500).json({ message: "Failed to waive charge" });
    }
  });

  // Cash at the office: settles the given OWED charges of one enrollment.
  app.post("/api/tenants/:tenantId/enrollments/:id/charges/record-cash", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const enrollment = await chargeEnrollment(req, res, tenantId, parseInt(req.params.id));
      if (!enrollment) return;
      const want = Array.isArray(req.body?.chargeIds) ? new Set(req.body.chargeIds.map(Number)) : null;
      const owed = (await storage.listCharges(tenantId, { enrollmentIds: [enrollment.id], status: "OWED" }))
        .filter((c) => !want || want.has(c.id));
      if (owed.length === 0) return res.status(400).json({ message: "Nothing owed" });
      const result = await recordCashForCharges({
        tenantId, enrollmentId: enrollment.id, chargeIds: owed.map((c) => c.id),
        amountCents: owed.reduce((n, c) => n + c.amountCents, 0),
        receiverName: typeof req.body?.receiverName === "string" ? req.body.receiverName.slice(0, 120) : null,
        actorUserId: access.userId,
      });
      res.json(result);
    } catch (err) {
      console.error("Failed to record cash for charges:", err);
      res.status(500).json({ message: "Failed to record payment" });
    }
  });

  // Cash at the office toward what's left of the program price.
  app.post("/api/tenants/:tenantId/enrollments/:id/balance/record-cash", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const enrollment = await chargeEnrollment(req, res, tenantId, parseInt(req.params.id));
      if (!enrollment) return;
      const owedCents = enrollment.email ? await programBalanceCents(tenantId, enrollment.email, enrollment) : 0;
      if (owedCents <= 0) return res.status(400).json({ message: "Nothing owed on this program" });
      const amountCents = Math.round(Number(req.body?.amountCents));
      if (!Number.isInteger(amountCents) || amountCents <= 0) return res.status(400).json({ message: "Enter an amount" });
      if (amountCents > owedCents) {
        return res.status(400).json({ message: `That's more than the $${(owedCents / 100).toFixed(2)} owed` });
      }
      const result = await recordCashForBalance({
        tenantId, enrollmentId: enrollment.id, amountCents,
        receiverName: typeof req.body?.receiverName === "string" ? req.body.receiverName.slice(0, 120) : null,
        actorUserId: access.userId,
      });
      res.json({ ...result, amountCents, owedCents: owedCents - amountCents });
    } catch (err) {
      console.error("Failed to record cash for a program balance:", err);
      res.status(500).json({ message: "Failed to record payment" });
    }
  });

  // Student portal: what I (or my linked student) owe.
  app.get("/api/tenants/:tenantId/student/charges", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
      if (!access) return;
      const mine = (await storage.getEnrollments(tenantId, {})).filter((e) => ownsEnrollment(access, e));
      const rows = await storage.listCharges(tenantId, { enrollmentIds: mine.map((e) => e.id) });
      res.json({ charges: rows.map(({ note, waivedBy, createdBy, ...c }) => c), ...chargeTotals(rows) });
    } catch (err) {
      res.status(500).json({ message: "Failed to load charges" });
    }
  });

  // Student portal: pay every OWED charge on one enrollment by card.
  app.post("/api/tenants/:tenantId/student/charges/checkout", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
      if (!access) return;
      const enrollment = await storage.getEnrollmentById(Number(req.body?.enrollmentId), tenantId);
      if (!enrollment || !canActOnEnrollment(access, enrollment)) return res.status(404).json({ message: "Enrollment not found" });
      const back = `${getRequestBaseUrl(req)}/admin/my-bookings`;
      const out = await startChargesCheckout(tenantId, enrollment, { success: `${back}?feesPaid=1`, cancel: `${back}?feesCancelled=1` });
      res.json(out);
    } catch (err: any) {
      if (err instanceof ChargeError) return res.status(err.status).json({ message: err.message, code: err.code });
      console.error("Failed to start fee checkout:", err);
      res.status(500).json({ message: "Could not start the payment" });
    }
  });

  // ===== Student Detail (admin view) =====

  // STU-1: header search. Name, email, phone or parent name; one row per
  // student (account or guest), location-scoped.
  // STU-4: the Students list (office only), one row per student record.
  app.get("/api/tenants/:tenantId/students", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const scope = await scopeFor(req, tenantId);
      const pick = req.query.locationId ? parseInt(String(req.query.locationId)) : NaN;
      let allowed = scope;
      if (Number.isInteger(pick)) {
        if (!inScope(scope, pick)) return res.status(403).json({ message: "That location is outside your access" });
        allowed = new Set([pick]);
      }
      res.json(await listStudents(tenantId, allowed));
    } catch (error) {
      console.error("Failed to list students:", error);
      res.status(500).json({ message: "Failed to list students" });
    }
  });

  app.get("/api/tenants/:tenantId/students/search", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const q = String(req.query.q ?? "").trim().slice(0, 100);
      if (q.length < 2) return res.json({ results: [] });
      const limit = Math.min(Math.max(parseInt(String(req.query.limit ?? "10")) || 10, 1), 50);
      const scope = await scopeFor(req, tenantId);
      const rows = filterToScope(scope, await storage.searchStudentEnrollments(tenantId, q));
      res.json({ results: groupStudents(rows, limit) });
    } catch (error) {
      console.error("Failed to search students:", error);
      res.status(500).json({ message: "Failed to search students" });
    }
  });

  // STU-1: the one-screen profile. `:userId` is a user id, or
  // "email:<address>" for a guest-checkout student without an account.
  app.get("/api/tenants/:tenantId/students/:userId/detail", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const moneyHidden = access.isInstructorOnly;

      const key = await resolveStudentKey(parseStudentKey(String(req.params.userId)), (id) => storage.getStudent(tenantId, id));
      if (!key) return res.status(404).json({ message: "Student not found" });
      const targetUserId = key.userId;
      const account = targetUserId ? await storage.getUser(targetUserId) : undefined;
      // An account also owns guest enrollments made with its email.
      const ownedEnrollments = await storage.getStudentEnrollments(tenantId, {
        userId: targetUserId,
        email: key.email ?? account?.email ?? null,
        studentId: key.studentId,
      });
      const scope = await scopeFor(req, tenantId);
      // SEC-4: a location-scoped staff member sees only in-scope enrollments.
      const studentEnrollments = filterToScope(scope, ownedEnrollments);
      if (ownedEnrollments.length > 0 && studentEnrollments.length === 0) {
        return res.status(404).json({ message: "Student not found" });
      }
      const enrollmentIds = new Set(studentEnrollments.map((e) => e.id));

      const sessions = await storage.getScheduleSessions(tenantId, {});
      const sessionMap = new Map(sessions.map(s => [s.id, s]));

      // Bookings on the student's account or on any of their enrollments.
      const bookingRows = new Map<number, Awaited<ReturnType<typeof storage.getBookings>>[number]>();
      if (targetUserId) for (const b of await storage.getBookings(tenantId, { userId: targetUserId })) bookingRows.set(b.id, b);
      for (const id of Array.from(enrollmentIds)) {
        for (const b of await storage.getBookings(tenantId, { enrollmentId: id })) bookingRows.set(b.id, b);
      }
      const studentBookings = filterToScope(
        scope,
        Array.from(bookingRows.values()),
        b => sessionMap.get(b.sessionId)?.locationId,
      );

      // An instructor may open only students booked into a session they teach.
      if (access.isInstructorOnly) {
        const teachesStudent = studentBookings.some(b => sessionMap.get(b.sessionId)?.instructorId === access.userId);
        if (!teachesStudent) return res.status(403).json({ message: "Forbidden" });
      }

      const [members, vehicleList] = await Promise.all([storage.getTenantMembers(tenantId), storage.getVehicles(tenantId)]);
      const personName = (userId: string | null | undefined) => {
        if (!userId) return null;
        const m = members.find((x) => x.userId === userId && x.role === "instructor") || members.find((x) => x.userId === userId);
        if (!m) return null;
        return [m.firstName || m.user?.firstName, m.lastName || m.user?.lastName].filter(Boolean).join(" ") || m.user?.email || null;
      };
      const vehicleName = new Map(vehicleList.map((v) => [v.id, v.name]));

      const enrichedBookings = studentBookings.map(b => {
        const session = sessionMap.get(b.sessionId) || null;
        return {
          ...b,
          session,
          instructorName: personName(session?.instructorId),
          vehicleName: session?.vehicleId ? vehicleName.get(session.vehicleId) ?? null : null,
        };
      }).sort((a, b) => new Date(b.session?.startAt ?? b.createdAt ?? 0).getTime() - new Date(a.session?.startAt ?? a.createdAt ?? 0).getTime());

      const creditEntries: Record<number, any[]> = {};
      for (const enrollment of studentEnrollments) {
        creditEntries[enrollment.id] = await storage.getCreditsByEnrollment(enrollment.id, tenantId);
      }

      // Cart purchases keep their payment on the cart; one payment can cover
      // several of the student's enrollments, so dedupe by id.
      const paymentRows = new Map<number, any>();
      const emails: Record<number, any[]> = {};
      for (const enrollment of studentEnrollments) {
        const ctx = await loadEnrollmentContext(enrollment.id, tenantId);
        const ep = ctx?.payments.length ? ctx.payments : await storage.getPaymentsByEnrollment(enrollment.id, tenantId);
        for (const p of ep) if (!paymentRows.has(p.id)) paymentRows.set(p.id, { ...p, enrollmentId: p.enrollmentId ?? enrollment.id });
        if (!moneyHidden) {
          const list = await storage.listEmailsForEnrollment(tenantId, enrollment.id, ep.map((p) => p.id));
          emails[enrollment.id] = list.map((e) => ({
            id: e.id, kind: e.kind, recipientEmail: e.recipientEmail, subject: e.subject, status: e.status,
            errorMsg: e.errorMsg, deliveryStatus: e.deliveryStatus, deliveryUpdatedAt: e.deliveryUpdatedAt,
            providerMessageId: e.providerMessageId, sentAt: e.sentAt, createdAt: e.createdAt,
          }));
        }
      }
      const payments = Array.from(paymentRows.values());

      // Balance owed: what live enrollments cost, less completed payments.
      const LIVE = new Set(["pending", "pending_payment", "awaiting_approval", "confirmed", "active", "in_progress", "completed"]);
      const chargedCents = studentEnrollments
        .filter((e) => LIVE.has(e.status))
        .reduce((sum, e) => sum + (e.priceSnapshotCents ?? 0), 0);
      const paidCents = payments
        .filter((p) => p.status === "COMPLETED")
        .reduce((sum, p) => sum + (p.amountCents ?? 0), 0);

      const now = Date.now();
      const attendance = { upcoming: 0, attended: 0, noShow: 0, cancelled: 0 };
      for (const b of enrichedBookings) {
        if (b.status === "ATTENDED") attendance.attended++;
        else if (b.status === "NO_SHOW") attendance.noShow++;
        else if (b.status === "CANCELLED") attendance.cancelled++;
        else if (b.status === "BOOKED" && b.session && new Date(b.session.startAt).getTime() >= now) attendance.upcoming++;
      }

      const packages = await storage.getPackages(tenantId);
      const locations = await storage.getLocations(tenantId);
      const offerings = await storage.getScheduleOfferings(tenantId);
      const offeringMap = new Map(offerings.map(o => [o.id, o]));

      const bookingsWithCohort = enrichedBookings.map(b => {
        const offeringId = b.session?.offeringId ?? null;
        const offering = offeringId ? offeringMap.get(offeringId) ?? null : null;
        return {
          ...b,
          offeringId,
          packageId: offering?.packageId ?? null,
        };
      });

      // FIX-3: real hours per enrollment: credit balance by type, and per
      // package component the required / booked / attended / remaining hours.
      const progress: Record<number, { credits: { classroom: number; drive: number }; components: Awaited<ReturnType<typeof storage.getOutstandingComponents>>["components"] }> = {};
      for (const enrollment of studentEnrollments) {
        const [classroom, drive, outstanding] = await Promise.all([
          storage.getCreditBalance(enrollment.id, "CLASSROOM"),
          storage.getCreditBalance(enrollment.id, "DRIVE"),
          storage.getOutstandingComponents(enrollment.id, tenantId),
        ]);
        progress[enrollment.id] = { credits: { classroom, drive }, components: outstanding.components };
      }

      // STU-3: road test readiness per enrollment.
      const roadTest: Record<number, Awaited<ReturnType<typeof eligibilityFor>>> = {};
      for (const enrollment of studentEnrollments) {
        const e = await eligibilityFor(tenantId, enrollment.id);
        if (e && moneyHidden) e.amountOwedCents = 0;
        roadTest[enrollment.id] = e;
      }

      // STU-2: where each enrollment is.
      const journeys: Record<number, unknown> = {};
      for (const enrollment of studentEnrollments) {
        const j = await syncJourney(tenantId, enrollment.id);
        if (j) journeys[enrollment.id] = moneyHidden ? journeyWithoutMoney(j) : j;
      }

      // FEE-1: fees, separate from what packages cost.
      const charges = moneyHidden ? [] : await storage.listCharges(tenantId, { enrollmentIds: studentEnrollments.map((e) => e.id) });
      const feesOwedCents = charges.filter((c) => c.status === "OWED").reduce((n, c) => n + c.amountCents, 0);

      // Permit and licence live on the student's membership row.
      const membership = targetUserId
        ? members.find((m) => m.userId === targetUserId && m.role === "student") || members.find((m) => m.userId === targetUserId)
        : undefined;

      // MOD-2: the student's parents and guardians.
      const detailStudentId = key.studentId ?? studentEnrollments.find((e) => e.studentId)?.studentId ?? null;
      const guardianRows = detailStudentId ? await guardiansForStudent(detailStudentId) : [];

      res.json({
        studentKey: targetUserId ?? (key.email ? `email:${key.email}` : null),
        studentId: detailStudentId,
        guardians: guardianRows.map((g) => ({ id: g.id, name: g.name, email: g.email, phone: g.phone, relationship: g.relationship, hasAccount: !!g.userId })),
        hasAccount: !!account,
        licence: membership ? {
          permitNumber: membership.permitNumber ?? null,
          permitExpiry: membership.permitExpiry ?? null,
          permitIssuedAt: membership.permitIssuedAt ?? null,
          licenseNumber: membership.licenseNumber ?? null,
          licenseExpiry: membership.licenseExpiry ?? null,
        } : null,
        progress,
        roadTest,
        journeys,
        permitIssuedAt: membership?.permitIssuedAt ?? studentEnrollments.find((e) => e.permitIssuedAt)?.permitIssuedAt ?? null,
        // PERMIT-1: the newest permit photo the family sent, if any.
        permitSubmission: await (async () => {
          const all = Array.from((await latestPermitSubmissions(tenantId, studentEnrollments.map((e) => e.id))).values())
            .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt) || b.id - a.id);
          return all[0] ? officePermit(all[0]) : null;
        })(),
        attendance,
        balance: moneyHidden ? null : { chargedCents, paidCents, owedCents: Math.max(0, chargedCents - paidCents), feesOwedCents },
        charges,
        enrollments: moneyHidden ? studentEnrollments.map(e => stripEnrollmentMoney(e)) : studentEnrollments,
        bookings: bookingsWithCohort,
        creditLedger: creditEntries,
        payments: moneyHidden ? [] : payments,
        emails,
        packages: moneyHidden ? packages.map(p => stripPackageMoney(p)) : packages,
        locations,
      });
    } catch (error) {
      console.error("Failed to fetch student detail:", error);
      res.status(500).json({ message: "Failed to fetch student detail" });
    }
  });

  // ===== Session Detail (admin view) =====

  app.get("/api/tenants/:tenantId/sessions/:sessionId/detail", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;

      const sessionId = parseInt(req.params.sessionId);
      const session = await storage.getScheduleSession(sessionId, tenantId);
      if (!session) return res.status(404).json({ message: "Session not found" });
      if (access.isInstructorOnly && session.instructorId !== access.userId) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const bookingsList = await storage.getSessionBookings(sessionId, tenantId);

      const members = await storage.getTenantMembers(tenantId);
      const instructor = members.find(m => m.userId === session.instructorId && m.role === "instructor")
        || members.find(m => m.userId === session.instructorId);

      const locations = await storage.getLocations(tenantId);
      const location = locations.find(l => l.id === session.locationId);

      const vehicles = await storage.getVehicles(tenantId);
      const vehicle = session.vehicleId ? vehicles.find(v => v.id === session.vehicleId) : null;

      const packages = await storage.getPackages(tenantId);
      const packageMap = new Map(packages.map(p => [p.id, p]));

      const enrichedBookings = bookingsList.map(b => {
        if (!b.enrollment) return { ...b, enrollment: undefined };
        const enrollment = {
          ...b.enrollment,
          package: (b.enrollment.packageId != null ? packageMap.get(b.enrollment.packageId) : null) || null,
        };
        return { ...b, enrollment: access.isInstructorOnly ? stripEnrollmentMoney(enrollment) : enrollment };
      });

      res.json({
        session,
        instructor: instructor ? {
          id: instructor.userId,
          firstName: instructor.firstName,
          lastName: instructor.lastName,
          phone: instructor.phone,
          email: instructor.emailInvited,
          role: instructor.role,
        } : null,
        location: location || null,
        vehicle: vehicle || null,
        bookings: enrichedBookings,
      });
    } catch (error) {
      console.error("Failed to fetch session detail:", error);
      res.status(500).json({ message: "Failed to fetch session detail" });
    }
  });

  // ===== Phase 2: Instructor's Own Sessions =====

  // INS-1: the instructor's My day and My students.
  app.get("/api/tenants/:tenantId/instructor/my-day", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      res.json(await buildMyDay(tenantId, access.userId, await scopeFor(req, tenantId)));
    } catch (error) {
      console.error("Failed to build my day:", error);
      res.status(500).json({ message: "Failed to load your day" });
    }
  });

  // INS-1: the lesson note. Instructors write it on lessons they teach; the office on any.
  app.patch("/api/tenants/:tenantId/bookings/:id/note", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF);
      if (!access) return;
      const parsed = z.object({ note: z.string().max(2000).nullable() }).safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Note must be text up to 2000 characters" });
      const existing = await storage.getBooking(parseInt(req.params.id), tenantId);
      if (!existing) return res.status(404).json({ message: "Booking not found" });
      const session = await storage.getScheduleSession(existing.sessionId, tenantId);
      if (access.isInstructorOnly && session?.instructorId !== access.userId) return res.status(403).json({ message: "Forbidden" });
      if (!inScope(await scopeFor(req, tenantId), session?.locationId ?? null)) return res.status(404).json({ message: "Booking not found" });
      const note = parsed.data.note?.trim() || null;
      const updated = await storage.updateBooking(existing.id, tenantId, { instructorNote: note } as any);
      res.json({ id: updated.id, note: updated.instructorNote ?? null });
    } catch (error) {
      console.error("Failed to save lesson note:", error);
      res.status(500).json({ message: "Failed to save note" });
    }
  });

  app.get("/api/tenants/:tenantId/instructor/sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF))) return;

      const filters: any = { instructorId: userId };
      if (req.query.from) filters.from = new Date(req.query.from);
      if (req.query.to) filters.to = new Date(req.query.to);
      if (req.query.status) filters.status = req.query.status;
      const list = filterToScope(await scopeFor(req, tenantId), await storage.getScheduleSessions(tenantId, filters));
      res.json(list);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch instructor sessions" });
    }
  });

  // ===== Phase 2: Student Available Sessions =====

  app.get("/api/tenants/:tenantId/student/available-sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY))) return;

      const filters: any = { status: "SCHEDULED" };
      if (req.query.type) filters.type = req.query.type;
      if (req.query.locationId) filters.locationId = parseInt(req.query.locationId);
      filters.from = new Date();

      const allSessions = await storage.getScheduleSessions(tenantId, filters);
      const available = allSessions.filter(s => s.bookedCount < s.capacity);
      res.json(available);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch available sessions" });
    }
  });

  app.get("/api/tenants/:tenantId/student/bookings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
      if (!access) return;
      const own = await storage.getBookings(tenantId, { userId });
      if (!access.isParent) return res.json(own);
      // Parents also see bookings on their linked students' enrollments.
      const all = await storage.getEnrollments(tenantId, {});
      const linkedIds = new Set(all.filter(e => e.userId !== userId && ownsEnrollment(access, e)).map(e => e.id));
      const seen = new Set(own.map(b => b.id));
      const linked: typeof own = [];
      for (const id of Array.from(linkedIds)) {
        for (const b of await storage.getBookings(tenantId, { enrollmentId: id })) {
          if (!seen.has(b.id)) { seen.add(b.id); linked.push(b); }
        }
      }
      res.json([...own, ...linked]);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch student bookings" });
    }
  });

  app.get("/api/tenants/:tenantId/student/credits", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const enrollmentId = parseInt(req.query.enrollmentId as string);
      if (!enrollmentId) return res.status(400).json({ message: "enrollmentId required" });

      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
      if (!access) return;
      const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      if (!canActOnEnrollment(access, enrollment)) return res.status(403).json({ message: "Forbidden" });

      const classroom = await storage.getCreditBalance(enrollmentId, "CLASSROOM");
      const drive = await storage.getCreditBalance(enrollmentId, "DRIVE");
      res.json({ classroom, drive });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch credits" });
    }
  });

  // ===== Phase 2: Student Enrollments =====

  app.get("/api/tenants/:tenantId/student/enrollments", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
      if (!access) return;

      const allEnrollments = await storage.getEnrollments(tenantId, {});
      // Own enrollments, plus a parent's linked students' (never other students').
      // An approved enrollment (FIX-6) is "confirmed"; it's as bookable as an active one.
      const studentEnrollments = allEnrollments.filter(e => ["active", "confirmed", "in_progress"].includes(e.status ?? "") && ownsEnrollment(access, e));

      const enriched = await Promise.all(studentEnrollments.map(async (e) => {
        const classroom = await storage.getCreditBalance(e.id, "CLASSROOM");
        const drive = await storage.getCreditBalance(e.id, "DRIVE");
        return { ...e, credits: { classroom, drive } };
      }));

      res.json(enriched);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch student enrollments" });
    }
  });

  // ===== Phase 2: Get Instructors (for dropdowns) =====

  app.get("/api/tenants/:tenantId/instructors", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF))) return;
      const members = await storage.getTenantMembers(tenantId);
      const instructors = members.filter(m => m.role === "instructor" && m.status === "ACTIVE");
      res.json(instructors.map(m => {
        const memberName = `${m.firstName || ""} ${m.lastName || ""}`.trim();
        const userName = m.user ? `${m.user.firstName || ""} ${m.user.lastName || ""}`.trim() : "";
        const name = memberName || userName || m.user?.email || m.emailInvited || "Unknown";
        return {
          id: m.userId,
          name,
          email: m.user?.email || m.emailInvited,
          instructorType: m.instructorType || "BOTH",
          instructorTypeByLocation: m.instructorTypeByLocation || null,
          locationScope: m.locationScope || "ALL",
        };
      }));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch instructors" });
    }
  });

  app.get("/api/tenants/:tenantId/packages", isAuthenticated, async (req, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId as string);
      const pkgs = await storage.getPackages(tenantId);
      const depsMap = await storage.getUpsellDependenciesMap(tenantId);
      res.json(pkgs.map((p) => ({
        ...p,
        requiresCohortSelection: p.kind === "COHORT_BASED",
        upsellParentPackageIds: depsMap[p.id] ?? [],
        channels: derivePackageChannels(p),
      })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch packages" });
    }
  });

  app.get("/api/tenants/:tenantId/package-locations", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "instructor", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const map = await storage.getPackageLocationsMap(tenantId);
      const overrides = await storage.getPackageLocationOverridesMap(tenantId);
      // Back-compat: this endpoint historically returned `Record<packageId, locationId[]>`
      // — we keep that shape but also expose price overrides under `_priceOverrides`
      // so the admin UI can render per-location pricing without a second round-trip.
      res.json({ ...map, _priceOverrides: overrides });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch package locations" });
    }
  });

  // Single-package read used by the Add/Resume Package wizard to hydrate
  // the form when an admin reopens an existing package. Without this the
  // wizard's fetch falls through to the SPA HTML, .json() throws, and the
  // form silently shows blank defaults.
  app.get("/api/tenants/:tenantId/packages/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "instructor", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const pkg = await storage.getPackage(pkgId);
      if (!pkg || pkg.tenantId !== tenantId) {
        return res.status(404).json({ message: "Package not found" });
      }
      const upsellParentPackageIds = await storage.listUpsellDependencies(pkgId);
      res.json({
        ...pkg,
        requiresCohortSelection: pkg.kind === "COHORT_BASED",
        upsellParentPackageIds,
        channels: derivePackageChannels(pkg),
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch package" });
    }
  });

  app.get("/api/tenants/:tenantId/packages/:id/locations", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "instructor", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const pkg = await storage.getPackage(pkgId);
      if (!pkg || pkg.tenantId !== tenantId) return res.status(404).json({ message: "Not found" });
      const ids = await storage.getPackageLocationIds(pkgId);
      const priceOverrides = await storage.getPackageLocationOverrides(pkgId);
      res.json({ locationIds: ids, priceOverrides });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch package locations" });
    }
  });

  app.post("/api/tenants/:tenantId/packages", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const { locationIds, locationPriceOverrides, cohorts, upsellParentPackageIds, ...rest } = req.body ?? {};
      const parentIds = Array.isArray(upsellParentPackageIds)
        ? upsellParentPackageIds.map((v: unknown) => Number(v)).filter((n) => Number.isFinite(n))
        : [];
      // Normalize blank `imageUrl` to null so nullable semantics are clean.
      if (typeof rest.imageUrl === "string" && rest.imageUrl.trim() === "") {
        rest.imageUrl = null;
      }
      const data = insertPackageSchema.parse({ ...rest, tenantId });
      // Server-side derivation of legacy `isAddOn` strictly mirrors the
      // new explicit `availableAsUpsell` flag. The two channel flags
      // (`sellableStandalone`, `availableAsUpsell`) stay independent;
      // `isAddOn` is kept only for back-compat and is no longer used as
      // the source of truth for upsell visibility.
      data.isAddOn = data.availableAsUpsell ?? false;
      // Pre-validate location IDs so we can return a clean 400 before opening
      // a transaction; the transactional create below is the source of truth.
      let validatedLocationIds: number[] = [];
      if (data.locationScopeMode === "SPECIFIC_LOCATIONS" && Array.isArray(locationIds)) {
        const ids = locationIds
          .map((v: unknown) => Number(v))
          .filter((n) => Number.isFinite(n));
        validatedLocationIds = await storage.validateTenantLocations(tenantId, ids);
      }
      const overridesByLoc = parseLocationPriceOverrides(locationPriceOverrides);
      const links =
        data.locationScopeMode === "SPECIFIC_LOCATIONS"
          ? validatedLocationIds.map((lid) => ({
              locationId: lid,
              priceOverrideCents: overridesByLoc.get(lid) ?? null,
            }))
          : [];
      if (Array.isArray(cohorts) && cohorts.length > 0) {
        const sessionInputSchema = z.object({
          startAt: z.string(),
          endAt: z.string(),
          capacity: z.number().int().min(1).optional(),
        });
        const cohortSchema = z.object({
          offering: z.object({
            name: z.string().min(1),
            description: z.string().nullable().optional(),
            locationId: z.number().int().nullable().optional(),
            instructorId: z.string().nullable().optional(),
            capacity: z.number().int().min(1).default(20),
            startsAt: z.string(),
            endsAt: z.string(),
            status: z.enum(["DRAFT", "PUBLISHED", "FULL", "CANCELLED", "COMPLETED"]).default("DRAFT"),
            notes: z.string().nullable().optional(),
          }),
          recurrence: z.object({
            daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1),
            startTime: z.string().regex(/^\d{2}:\d{2}$/),
            endTime: z.string().regex(/^\d{2}:\d{2}$/),
            startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            skipDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
          }).optional(),
          sessions: z.array(sessionInputSchema).optional(),
        });
        const parsed = cohorts.map((c: unknown) => cohortSchema.parse(c));
        const result = await storage.createPackageWithCohorts(
          data,
          links,
          parsed.map((c) => {
            let sessionRows: { startAt: Date; endAt: Date }[] = [];
            if (Array.isArray(c.sessions) && c.sessions.length > 0) {
              sessionRows = c.sessions.map((s) => ({ startAt: new Date(s.startAt), endAt: new Date(s.endAt) }));
            } else if (c.recurrence) {
              const skip = new Set(c.recurrence.skipDates ?? []);
              const occs = buildOccurrences({
                daysOfWeek: c.recurrence.daysOfWeek,
                startTime: c.recurrence.startTime,
                endTime: c.recurrence.endTime,
                startDate: c.recurrence.startDate,
                endDate: c.recurrence.endDate,
              });
              sessionRows = occs.filter((o) => {
                const y = o.startAt.getFullYear();
                const m = String(o.startAt.getMonth() + 1).padStart(2, "0");
                const d = String(o.startAt.getDate()).padStart(2, "0");
                return !skip.has(`${y}-${m}-${d}`);
              });
            }
            const groupId = sessionRows.length > 0 ? crypto.randomUUID() : null;
            const sessions = sessionRows.map((s) => ({
              type: "CLASSROOM" as const,
              instructorId: c.offering.instructorId ?? null,
              locationId: c.offering.locationId ?? null,
              vehicleId: null,
              startAt: s.startAt,
              endAt: s.endAt,
              capacity: c.offering.capacity ?? 20,
              status: "SCHEDULED" as const,
              notes: null,
              recurrenceGroupId: groupId,
            }));
            return {
              offering: {
                ...c.offering,
                description: c.offering.description ?? null,
                locationId: c.offering.locationId ?? null,
                instructorId: c.offering.instructorId ?? null,
                notes: c.offering.notes ?? null,
                startsAt: new Date(c.offering.startsAt),
                endsAt: new Date(c.offering.endsAt),
              },
              sessions,
            };
          }),
        );
        if (parentIds.length > 0) {
          await storage.setUpsellDependencies(result.package.id, tenantId, parentIds);
        }
        return res.status(201).json({
          ...result.package,
          upsellParentPackageIds: parentIds,
        });
      }
      const pkg = await storage.createPackageWithLocations(data, links);
      if (parentIds.length > 0) {
        await storage.setUpsellDependencies(pkg.id, tenantId, parentIds);
      }
      res.status(201).json({ ...pkg, upsellParentPackageIds: parentIds });
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      if (typeof error?.message === "string" && (
        error.message.startsWith("Invalid location IDs") ||
        error.message.startsWith("Invalid parent package IDs")
      )) {
        return res.status(400).json({ message: error.message });
      }
      res.status(500).json({ message: "Failed to create package" });
    }
  });

  app.patch("/api/tenants/:tenantId/packages/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getPackage(pkgId);
      if (!existing || existing.tenantId !== tenantId) {
        return res.status(404).json({ message: "Not found" });
      }
      const { locationIds, locationPriceOverrides, upsellParentPackageIds, ...rest } = req.body ?? {};
      if (typeof rest.imageUrl === "string" && rest.imageUrl.trim() === "") {
        rest.imageUrl = null;
      }
      const parentIds = upsellParentPackageIds === undefined
        ? null
        : (Array.isArray(upsellParentPackageIds)
            ? upsellParentPackageIds.map((v: unknown) => Number(v)).filter((n) => Number.isFinite(n))
            : []);
      const data = insertPackageSchema.partial().parse(rest);
      // Re-derive legacy `isAddOn` whenever either of the new channel flags
      // is part of this update. Mirrors the POST handler's precedence rule.
      if (data.availableAsUpsell !== undefined) {
        data.isAddOn = data.availableAsUpsell;
      }
      const effectiveMode = data.locationScopeMode ?? existing.locationScopeMode;
      // Pre-validate location IDs so we can return a clean 400 before opening
      // a transaction; the transactional update below is the source of truth.
      let validatedLocationIds: number[] = [];
      if (effectiveMode === "SPECIFIC_LOCATIONS" && Array.isArray(locationIds)) {
        const ids = locationIds
          .map((v: unknown) => Number(v))
          .filter((n) => Number.isFinite(n));
        validatedLocationIds = await storage.validateTenantLocations(tenantId, ids);
      }
      const overridesByLoc = parseLocationPriceOverrides(locationPriceOverrides);
      let links: Array<{ locationId: number; priceOverrideCents: number | null }> | null = null;
      if (effectiveMode === "ALL_LOCATIONS") {
        links = [];
      } else if (Array.isArray(locationIds)) {
        links = validatedLocationIds.map((lid) => ({
          locationId: lid,
          priceOverrideCents: overridesByLoc.get(lid) ?? null,
        }));
      }
      const pkg = await storage.updatePackageWithLocations(pkgId, tenantId, data, links);
      if (parentIds !== null) {
        await storage.setUpsellDependencies(pkgId, tenantId, parentIds);
      }
      const finalParents = parentIds ?? await storage.listUpsellDependencies(pkgId);
      res.json({ ...pkg, upsellParentPackageIds: finalParents });
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      if (typeof error?.message === "string" && (
        error.message.startsWith("Invalid location IDs") ||
        error.message.startsWith("Invalid parent package IDs")
      )) {
        return res.status(400).json({ message: error.message });
      }
      res.status(500).json({ message: "Failed to update package" });
    }
  });

  // Deleting a package cascades its enrollments and cart items, so it stays
  // admin-only (office managers can create and edit, not delete).
  // schedule_offerings.package_id is ON DELETE restrict: any offering, past or
  // cancelled included, blocks the delete. Say so with a 409 instead of letting
  // the FK violation surface as an unexplained 500.
  app.delete("/api/tenants/:tenantId/packages/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Only school admins can delete packages" });
      }
      const existing = await storage.getPackage(pkgId);
      if (!existing || existing.tenantId !== tenantId) {
        return res.status(404).json({ message: "Package not found" });
      }
      // enrollments.package_id cascades, and payments and credits cascade from
      // enrollments: deleting a package with enrollments would erase that
      // history. Never allow it; inactive hides the package just as well.
      const enrollmentCount = await storage.countEnrollmentsForPackage(tenantId, pkgId);
      if (enrollmentCount > 0) {
        return res.status(409).json({
          code: "PACKAGE_HAS_ENROLLMENTS",
          enrollmentCount,
          message:
            `"${existing.name}" has ${enrollmentCount} enrollment${enrollmentCount === 1 ? "" : "s"} ` +
            "(including pending, expired or refunded ones). Deleting it would erase them and their payment records, " +
            "so it cannot be deleted. Mark the package inactive to hide it.",
        });
      }
      const offeringCount = await storage.countOfferingsForPackage(tenantId, pkgId);
      if (offeringCount > 0) {
        // Unused drafts alone don't block: the admin confirms once more and
        // they go with the package (?withDraftOfferings=1).
        const drafts = await storage.listUnusedDraftOfferingIds(tenantId, pkgId);
        const onlyDrafts = drafts.length === offeringCount;
        if (onlyDrafts && req.query.withDraftOfferings === "1") {
          await storage.deletePackageWithUnusedDraftOfferings(pkgId, tenantId);
          return res.json({ message: "Package deleted", deletedDraftOfferings: drafts.length });
        }
        const classes = (n: number) => `${n} ${n === 1 ? "class" : "classes"}`;
        return res.status(409).json(onlyDrafts
          ? {
              code: "PACKAGE_HAS_ONLY_DRAFT_OFFERINGS",
              offeringCount,
              message:
                `"${existing.name}" has ${classes(offeringCount)} still in draft that nobody enrolled in. ` +
                "They can be deleted together with the package.",
            }
          : {
              code: "PACKAGE_HAS_OFFERINGS",
              offeringCount,
              draftOfferingCount: drafts.length,
              message:
                `"${existing.name}" has ${classes(offeringCount - drafts.length)} that were published or have enrollments ` +
                "(past and cancelled ones included), so it cannot be deleted. Mark the package inactive to hide it.",
            });
      }
      await storage.deletePackage(pkgId, tenantId);
      res.json({ message: "Package deleted" });
    } catch (error: any) {
      // An offering created between the check and the delete still trips the FK.
      const pgCode = error?.code ?? error?.cause?.code;
      if (pgCode === "23503") {
        return res.status(409).json({
          code: "PACKAGE_HAS_OFFERINGS",
          message: "This package is still referenced by scheduled offerings and cannot be deleted. Mark it inactive instead.",
        });
      }
      console.error(`Failed to delete package ${req.params.id} for tenant ${req.params.tenantId}:`, error);
      res.status(500).json({ message: "Failed to delete package" });
    }
  });

  // ===== PACKAGE COMPONENTS =====

  app.get("/api/tenants/:tenantId/package-components", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "instructor", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const all = await storage.getPackageComponentsByTenant(tenantId);
      const byPackage: Record<string, typeof all> = {};
      for (const c of all) {
        const k = String(c.packageId);
        (byPackage[k] ||= []).push(c);
      }
      res.json(byPackage);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch components" });
    }
  });

  app.get("/api/tenants/:tenantId/packages/:pkgId/components", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.pkgId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "instructor", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const pkg = await storage.getPackage(pkgId);
      if (!pkg || pkg.tenantId !== tenantId) return res.status(404).json({ message: "Not found" });
      const comps = await storage.getPackageComponents(pkgId);
      res.json(comps);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch components" });
    }
  });

  app.post("/api/tenants/:tenantId/packages/:pkgId/components", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.pkgId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const pkg = await storage.getPackage(pkgId);
      if (!pkg || pkg.tenantId !== tenantId) return res.status(404).json({ message: "Not found" });
      const data = insertPackageComponentSchema.parse({ ...req.body, tenantId, packageId: pkgId });
      const comp = await storage.createPackageComponent(data);
      res.status(201).json(comp);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      res.status(500).json({ message: "Failed to create component" });
    }
  });

  app.patch("/api/tenants/:tenantId/packages/:pkgId/components/:cid", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const data = insertPackageComponentSchema.partial().parse(req.body);
      const comp = await storage.updatePackageComponent(parseInt(req.params.cid), tenantId, data);
      res.json(comp);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      res.status(500).json({ message: "Failed to update component" });
    }
  });

  app.delete("/api/tenants/:tenantId/packages/:pkgId/components/:cid", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      await storage.deletePackageComponent(parseInt(req.params.cid), tenantId);
      res.json({ message: "Component deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete component" });
    }
  });

  // ===== PACKAGE COMMAND CENTER =====

  const ADMIN_ROLES = ["tenant_admin", "office_manager", "platform_admin"];
  async function requireAdminMember(req: any, tenantId: number, res: any) {
    const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
    if (!member || !ADMIN_ROLES.includes(member.role)) {
      res.status(403).json({ message: "Forbidden" });
      return null;
    }
    return member;
  }

  app.get("/api/tenants/:tenantId/packages/:pkgId/offerings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.pkgId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const list = await storage.listOfferingsForPackage(tenantId, pkgId);
      res.json(list);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch offerings for package" });
    }
  });

  app.get("/api/tenants/:tenantId/packages/:pkgId/sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.pkgId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const sessions = await storage.getSessionsForPackage(tenantId, pkgId);
      res.json(sessions);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch sessions for package" });
    }
  });

  app.get("/api/tenants/:tenantId/packages/:pkgId/enrollments", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.pkgId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const list = await storage.getEnrollmentsForPackage(tenantId, pkgId);
      const enriched = await Promise.all(list.map(async (e) => {
        const classroom = await storage.getCreditBalance(e.id, "CLASSROOM");
        const drive = await storage.getCreditBalance(e.id, "DRIVE");
        return { ...e, creditBalance: { classroom, drive } };
      }));
      res.json(enriched);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch enrollments for package" });
    }
  });

  app.get("/api/tenants/:tenantId/packages/:pkgId/financials", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.pkgId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const from = req.query.from ? new Date(req.query.from as string) : undefined;
      const to = req.query.to ? new Date(req.query.to as string) : undefined;
      if (from && isNaN(from.getTime())) return res.status(400).json({ message: "Invalid from date" });
      if (to && isNaN(to.getTime())) return res.status(400).json({ message: "Invalid to date" });
      const data = await storage.getPackageFinancials(tenantId, pkgId, { from, to });
      res.json(data);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch package financials" });
    }
  });

  app.get("/api/tenants/:tenantId/packages/:pkgId/revenue-series", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const pkgId = parseInt(req.params.pkgId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const from = req.query.from ? new Date(req.query.from as string) : undefined;
      const to = req.query.to ? new Date(req.query.to as string) : undefined;
      if (from && isNaN(from.getTime())) return res.status(400).json({ message: "Invalid from date" });
      if (to && isNaN(to.getTime())) return res.status(400).json({ message: "Invalid to date" });
      const data = await storage.getPackageRevenueSeries(tenantId, pkgId, { from, to });
      res.json(data);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch revenue series" });
    }
  });

  app.get("/api/tenants/:tenantId/sessions/:sessionId/fulfillable-packages", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const sessionId = parseInt(req.params.sessionId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "instructor", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const pkgs = await storage.getFulfillablePackagesForSession(tenantId, sessionId);
      res.json(pkgs);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch fulfillable packages" });
    }
  });

  app.get("/api/tenants/:tenantId/enrollments/:id/credit-balance", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const enr = await storage.getEnrollmentById(id, tenantId);
      if (!enr) return res.status(404).json({ message: "Not found" });
      const classroom = await storage.getCreditBalance(id, "CLASSROOM");
      const drive = await storage.getCreditBalance(id, "DRIVE");
      res.json({ classroom, drive });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch credit balance" });
    }
  });

  // TODAY-1: the office work queue (and SETUP-1's checklist).
  // A1: progress through the guided setup.
  app.get("/api/tenants/:tenantId/setup", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      res.json(await setupWizard(tenantId));
    } catch (error) {
      console.error("Failed to load setup:", error);
      res.status(500).json({ message: "Couldn't load the setup steps" });
    }
  });

  app.get("/api/tenants/:tenantId/today", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const scope = await scopeFor(req, tenantId);
      const pick = req.query.locationId ? parseInt(String(req.query.locationId)) : NaN;
      let allowed = scope;
      if (Number.isInteger(pick)) {
        if (!inScope(scope, pick)) return res.status(403).json({ message: "That location is outside your access" });
        allowed = new Set([pick]);
      }
      res.json(await buildToday(tenantId, allowed));
    } catch (error) {
      console.error("Failed to build today:", error);
      res.status(500).json({ message: "Failed to load today" });
    }
  });

  app.get("/api/tenants/:tenantId/setup-health", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const health = await storage.getSetupHealth(tenantId);
      res.json(health);
    } catch (error) {
      console.error("Failed to fetch setup health:", error);
      res.status(500).json({ message: "Failed to fetch setup health" });
    }
  });

  // ===== STALE CREDIT REMINDERS =====

  app.get("/api/tenants/:tenantId/stale-credit-reminders/settings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const tenant = await storage.getTenant(tenantId);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      res.json({
        enabled: !!tenant.staleCreditReminderEnabled,
        intervalDays: tenant.staleCreditReminderDays ?? DEFAULT_INTERVAL_DAYS,
      });
    } catch (error) {
      console.error("Failed to fetch stale credit reminder settings:", error);
      res.status(500).json({ message: "Failed to fetch settings" });
    }
  });

  app.patch("/api/tenants/:tenantId/stale-credit-reminders/settings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const schema = z.object({
        enabled: z.boolean().optional(),
        intervalDays: z.number().int().min(1).max(365).optional(),
      });
      const data = schema.parse(req.body);
      const update: Partial<{ staleCreditReminderEnabled: boolean; staleCreditReminderDays: number }> = {};
      if (data.enabled !== undefined) update.staleCreditReminderEnabled = data.enabled;
      if (data.intervalDays !== undefined) update.staleCreditReminderDays = data.intervalDays;
      const tenant = await storage.updateTenant(tenantId, update);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "stale_credit_reminder_settings_updated",
        targetType: "tenant",
        targetId: tenantId,
        details: data,
      });
      res.json({
        enabled: !!tenant.staleCreditReminderEnabled,
        intervalDays: tenant.staleCreditReminderDays ?? DEFAULT_INTERVAL_DAYS,
      });
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      console.error("Failed to update stale credit reminder settings:", error);
      res.status(500).json({ message: "Failed to update settings" });
    }
  });

  app.get("/api/tenants/:tenantId/stale-credit-reminders/history", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const enrollmentId = req.query.enrollmentId ? parseInt(req.query.enrollmentId as string) : undefined;
      const history = await storage.getStaleCreditReminderHistory(tenantId, enrollmentId, 200);
      res.json(history);
    } catch (error) {
      console.error("Failed to fetch stale credit reminder history:", error);
      res.status(500).json({ message: "Failed to fetch history" });
    }
  });

  app.post("/api/tenants/:tenantId/stale-credit-reminders/run", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const tenant = await storage.getTenant(tenantId);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      if (!tenant.staleCreditReminderEnabled) {
        return res.status(409).json({
          message: "Stale-credit reminders are disabled for this school. Enable them in the reminder settings before running a batch.",
          reason: "reminders_disabled",
        });
      }
      const result = await runStaleCreditRemindersForTenant(tenant, {
        triggeredBy: "manual",
        actorUserId: req.user.claims.sub,
      });
      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "stale_credit_reminder_batch_run",
        targetType: "tenant",
        targetId: tenantId,
        details: { processed: result.processed, emailSent: result.emailSent, inAppSent: result.inAppSent, failed: result.failed },
      });
      res.json({
        processed: result.processed,
        emailSent: result.emailSent,
        inAppSent: result.inAppSent,
        failed: result.failed,
        results: result.results,
      });
    } catch (error) {
      console.error("Failed to run stale credit reminders:", error);
      res.status(500).json({ message: "Failed to run reminders" });
    }
  });

  app.post("/api/tenants/:tenantId/enrollments/:id/stale-credit-reminder", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const force = req.body?.force === true;
      const result = await sendStaleCreditReminderForEnrollment({
        tenantId,
        enrollmentId,
        actorUserId: req.user.claims.sub,
        force,
      });
      if (!result.ok) {
        if (result.reason === "cooldown_active") {
          return res.status(409).json({ message: "Cooldown active", reason: result.reason, lastReminderAt: result.lastReminderAt });
        }
        return res.status(400).json({ message: result.reason });
      }
      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "stale_credit_reminder_sent",
        targetType: "enrollment",
        targetId: enrollmentId,
        details: { emailStatus: result.result.emailStatus, inApp: result.result.inAppCreated },
      });
      res.json(result.result);
    } catch (error) {
      console.error("Failed to send stale credit reminder:", error);
      res.status(500).json({ message: "Failed to send reminder" });
    }
  });

  // ===== SCHEDULE OFFERINGS (in-class cohorts) =====

  app.get("/api/tenants/:tenantId/schedule-offerings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF))) return;
      const offerings = filterToScope(await scopeFor(req, tenantId), await storage.getScheduleOfferings(tenantId));
      const ids = offerings.map((o) => o.id);
      const counts: Record<number, number> = {};
      if (ids.length > 0) {
        const rows = await db
          .select({ offeringId: scheduleSessions.offeringId, c: count() })
          .from(scheduleSessions)
          .where(and(
            eq(scheduleSessions.tenantId, tenantId),
            inArray(scheduleSessions.offeringId, ids),
            sql`${scheduleSessions.status} != 'CANCELLED'`,
          ))
          .groupBy(scheduleSessions.offeringId);
        for (const r of rows) {
          if (r.offeringId !== null) counts[r.offeringId] = Number(r.c);
        }
      }
      const pendingInterest = await storage.getPendingInterestByOffering(tenantId);
      res.json(offerings.map((o) => ({
        ...o,
        sessionCount: counts[o.id] || 0,
        pendingInterestCount: pendingInterest[o.id] || 0,
      })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch offerings" });
    }
  });

  // ===== Task #16: Generate Sessions wizard =====

  // Schedule offerings represent classroom cohorts. Drive sessions stay
  // individually scheduled, so the wizard locks the type to CLASSROOM.
  const recurrenceSpecSchema = z.object({
    daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1, "Pick at least one weekday"),
    startTime: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM"),
    endTime: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:MM"),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
    instructorId: z.string().nullable().optional(),
    locationId: z.number().int().nullable().optional(),
    capacity: z.number().int().min(1).default(20),
    notes: z.string().optional().nullable(),
  });

  app.post("/api/tenants/:tenantId/schedule-offerings/:oid/preview-sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const offeringId = parseInt(req.params.oid);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const offering = await storage.getScheduleOffering(offeringId, tenantId);
      if (!offering) return res.status(404).json({ message: "Offering not found" });

      const spec = recurrenceSpecSchema.parse(req.body);
      const occurrences = buildOccurrences(spec);
      if (occurrences.length === 0) {
        return res.json({ occurrences: [], summary: { total: 0, conflicts: 0, availabilityWarnings: 0 } });
      }
      if (occurrences.length > 200) {
        return res.status(400).json({ message: "Pattern would generate more than 200 sessions. Narrow the date range." });
      }

      const blocks = spec.instructorId
        ? await storage.getInstructorAvailability(tenantId, spec.instructorId)
        : [];
      const results = await Promise.all(
        occurrences.map(async (occ) => {
          const conflict = spec.instructorId
            ? await storage.checkSessionConflict(
                spec.instructorId,
                null,
                occ.startAt,
                occ.endAt,
                undefined,
                tenantId,
              )
            : false;
          const cov = spec.instructorId
            ? checkAvailabilityCoverage(blocks, occ, "CLASSROOM", spec.locationId ?? null)
            : { hasAny: false, covered: true };
          return {
            startAt: occ.startAt.toISOString(),
            endAt: occ.endAt.toISOString(),
            conflict,
            availabilityWarning: cov.hasAny && !cov.covered,
          };
        }),
      );
      const summary = {
        total: results.length,
        conflicts: results.filter((r) => r.conflict).length,
        availabilityWarnings: results.filter((r) => r.availabilityWarning).length,
      };
      res.json({ occurrences: results, summary });
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid data", errors: error.errors });
      console.error("Failed to preview offering sessions:", error);
      res.status(500).json({ message: "Failed to preview sessions" });
    }
  });

  app.post("/api/tenants/:tenantId/schedule-offerings/:oid/generate-sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const offeringId = parseInt(req.params.oid);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const offering = await storage.getScheduleOffering(offeringId, tenantId);
      if (!offering) return res.status(404).json({ message: "Offering not found" });

      const commitSchema = z.object({
        instructorId: z.string().nullable().optional(),
        locationId: z.number().int().nullable().optional(),
        capacity: z.number().int().min(1),
        notes: z.string().optional().nullable(),
        occurrences: z.array(z.object({
          startAt: z.string(),
          endAt: z.string(),
        })).min(1, "At least one occurrence is required"),
      });
      const data = commitSchema.parse(req.body);
      if (data.occurrences.length > 200) {
        return res.status(400).json({ message: "Cannot create more than 200 sessions in one batch" });
      }

      // Re-check conflicts on commit; reject the batch if any conflict remains
      // (UI is expected to filter conflicting ones out before submit).
      const conflictRows: { startAt: string; endAt: string }[] = [];
      if (data.instructorId) {
        for (const occ of data.occurrences) {
          const startAt = new Date(occ.startAt);
          const endAt = new Date(occ.endAt);
          const conflict = await storage.checkSessionConflict(
            data.instructorId,
            null,
            startAt,
            endAt,
            undefined,
            tenantId,
          );
          if (conflict) conflictRows.push({ startAt: occ.startAt, endAt: occ.endAt });
        }
      }
      if (conflictRows.length > 0) {
        return res.status(409).json({
          message: `${conflictRows.length} of the selected occurrences conflict with existing sessions. Please refresh the preview and try again.`,
          conflicts: conflictRows,
        });
      }

      const groupId = crypto.randomUUID();
      const sessionRows: InsertScheduleSession[] = data.occurrences.map((occ) => ({
        tenantId,
        type: "CLASSROOM",
        instructorId: data.instructorId ?? null,
        locationId: data.locationId ?? null,
        vehicleId: null,
        startAt: new Date(occ.startAt),
        endAt: new Date(occ.endAt),
        capacity: data.capacity,
        status: "SCHEDULED",
        notes: data.notes ?? null,
        recurrenceGroupId: groupId,
        offeringId,
      }));
      const created = await storage.createScheduleSessions(sessionRows);

      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "offering.generate_sessions",
        targetType: "schedule_offering",
        targetId: offeringId,
        details: {
          count: created.length,
          recurrenceGroupId: groupId,
          instructorId: data.instructorId ?? null,
          locationId: data.locationId ?? null,
          type: "CLASSROOM",
        },
      });
      res.status(201).json({ created: created.length, recurrenceGroupId: groupId, sessions: created });
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid data", errors: error.errors });
      console.error("Failed to generate offering sessions:", error);
      res.status(500).json({ message: "Failed to generate sessions" });
    }
  });

  app.get("/api/tenants/:tenantId/schedule-offerings/:oid", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF))) return;
      const offering = await storage.getScheduleOffering(parseInt(req.params.oid), tenantId);
      if (!offering) return res.status(404).json({ message: "Not found" });
      res.json(offering);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch offering" });
    }
  });

  app.get("/api/tenants/:tenantId/schedule-offerings/:oid/sessions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const oid = parseInt(req.params.oid);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.STAFF))) return;
      const offering = await storage.getScheduleOffering(oid, tenantId);
      if (!offering) return res.status(404).json({ message: "Not found" });
      const sessions = await storage.getOfferingSessions(oid, tenantId);
      res.json(sessions);
    } catch (error) {
      console.error("Failed to fetch offering sessions:", error);
      res.status(500).json({ message: "Failed to fetch sessions" });
    }
  });

  app.get("/api/tenants/:tenantId/schedule-offerings/:oid/enrollments", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const oid = parseInt(req.params.oid);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin", "instructor"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const offering = await storage.getScheduleOffering(oid, tenantId);
      if (!offering) return res.status(404).json({ message: "Not found" });
      const rows = await storage.getEnrollmentsForOffering(tenantId, oid);
      // C2: students booked into this group's classes belong on its roster
      // even when their enrollment wasn't made for the group (booked one class
      // at a time from the class page).
      const seen = new Set(rows.map((e) => e.id));
      const booked = await db.selectDistinct({ enrollmentId: bookings.enrollmentId })
        .from(bookings)
        .innerJoin(scheduleSessions, eq(bookings.sessionId, scheduleSessions.id))
        .where(and(eq(scheduleSessions.tenantId, tenantId), eq(scheduleSessions.offeringId, oid), sql`${bookings.status} <> 'CANCELLED'`));
      const extraIds = booked.map((b) => b.enrollmentId).filter((id): id is number => id != null && !seen.has(id));
      const extra = extraIds.length
        ? (await db.select().from(enrollments).where(and(eq(enrollments.tenantId, tenantId), inArray(enrollments.id, extraIds))))
          .map((e) => ({ ...e, bookedIntoClasses: true }))
        : [];
      res.json([...rows, ...extra]);
    } catch (error) {
      console.error("Failed to fetch offering enrollments:", error);
      res.status(500).json({ message: "Failed to fetch roster" });
    }
  });

  app.get("/api/tenants/:tenantId/schedule-offerings/:oid/audit", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const oid = parseInt(req.params.oid);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const offering = await storage.getScheduleOffering(oid, tenantId);
      if (!offering) return res.status(404).json({ message: "Not found" });
      const events = await storage.getAuditEventsForTarget(tenantId, "schedule_offering", oid, 100);
      res.json(events);
    } catch (error) {
      console.error("Failed to fetch offering audit:", error);
      res.status(500).json({ message: "Failed to fetch activity" });
    }
  });

  app.post("/api/tenants/:tenantId/schedule-offerings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const { packageIds: _ignored, ...rest } = req.body || {};
      const startsAt = rest.startsAt ? new Date(rest.startsAt) : undefined;
      const endsAt = rest.endsAt ? new Date(rest.endsAt) : undefined;
      const data = insertScheduleOfferingSchema.parse({ ...rest, startsAt, endsAt, tenantId });
      const created = await storage.createScheduleOffering(data);
      res.status(201).json(created);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      res.status(500).json({ message: "Failed to create offering" });
    }
  });

  app.patch("/api/tenants/:tenantId/schedule-offerings/:oid", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const oid = parseInt(req.params.oid);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const { packageIds: _ignored, ...rest } = req.body || {};
      if (rest.startsAt) rest.startsAt = new Date(rest.startsAt);
      if (rest.endsAt) rest.endsAt = new Date(rest.endsAt);
      const data = insertScheduleOfferingSchema.partial().parse(rest);

      // Detect package re-parent and enforce audience gate + audit log.
      let isPackageChange = false;
      let fromPackageId: number | null = null;
      if (data.packageId != null) {
        const current = await storage.getScheduleOffering(oid, tenantId);
        if (!current) return res.status(404).json({ message: "Offering not found" });
        if (current.packageId !== data.packageId) {
          isPackageChange = true;
          fromPackageId = current.packageId;
          const targetPkg = await storage.getPackage(data.packageId);
          if (!targetPkg || targetPkg.tenantId !== tenantId) {
            return res.status(400).json({ message: "Target package not found in this tenant" });
          }
          const ageMin = targetPkg.ageMin ?? null;
          const ageMax = targetPkg.ageMax ?? null;
          if (ageMin !== null || ageMax !== null) {
            const impact = await storage.getOfferingMoveImpact(oid, tenantId);
            const today = new Date();
            const conflictingEnrollmentIds: number[] = [];
            for (const e of impact.enrollees) {
              if (!e.dateOfBirth) continue;
              const dob = new Date(e.dateOfBirth);
              if (Number.isNaN(dob.getTime())) continue;
              let age = today.getFullYear() - dob.getFullYear();
              const m = today.getMonth() - dob.getMonth();
              if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
              if ((ageMin !== null && age < ageMin) || (ageMax !== null && age > ageMax)) {
                conflictingEnrollmentIds.push(e.id);
              }
            }
            if (conflictingEnrollmentIds.length > 0) {
              return res.status(409).json({
                code: "OFFERING_PACKAGE_AUDIENCE_MISMATCH",
                message: `Target package's age gate (${ageMin ?? "—"}–${ageMax ?? "—"}) excludes ${conflictingEnrollmentIds.length} existing enrollee${conflictingEnrollmentIds.length === 1 ? "" : "s"}. Resolve those bookings first.`,
                conflictingEnrollmentIds,
              });
            }
          }
        }
      }

      const updated = await storage.updateScheduleOffering(oid, tenantId, data);

      if (isPackageChange && fromPackageId !== null && data.packageId != null) {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "OFFERING_PACKAGE_CHANGED",
          targetType: "schedule_offering",
          targetId: oid,
          details: {
            offeringId: oid,
            fromPackageId,
            toPackageId: data.packageId,
          },
        });
      }

      res.json(updated);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      if (typeof error?.message === "string" && /not found in tenant/i.test(error.message)) {
        return res.status(400).json({ message: error.message });
      }
      console.error("Failed to update offering:", error);
      res.status(500).json({ message: "Failed to update offering" });
    }
  });

  app.get("/api/tenants/:tenantId/schedule-offerings/:oid/move-impact", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const oid = parseInt(req.params.oid);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const offering = await storage.getScheduleOffering(oid, tenantId);
      if (!offering) return res.status(404).json({ message: "Not found" });
      const impact = await storage.getOfferingMoveImpact(oid, tenantId);
      const today = new Date();
      const ages: number[] = [];
      for (const e of impact.enrollees) {
        if (!e.dateOfBirth) continue;
        const dob = new Date(e.dateOfBirth);
        if (Number.isNaN(dob.getTime())) continue;
        let age = today.getFullYear() - dob.getFullYear();
        const m = today.getMonth() - dob.getMonth();
        if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
        ages.push(age);
      }
      res.json({
        offeringId: oid,
        currentPackageId: offering.packageId,
        bookedSessionCount: impact.bookedSessionCount,
        confirmedEnrollmentCount: impact.confirmedEnrollmentCount,
        enrolleeAges: ages,
      });
    } catch (error) {
      console.error("Failed to fetch offering move-impact:", error);
      res.status(500).json({ message: "Failed to fetch move impact" });
    }
  });

  app.delete("/api/tenants/:tenantId/schedule-offerings/:oid", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const result = await storage.deleteScheduleOffering(parseInt(req.params.oid), tenantId);
      if (!result.ok) {
        return res.status(409).json({
          message: "This cohort has sessions with bookings. Cancel the bookings before deleting the cohort.",
          sessionIdsWithBookings: result.sessionIdsWithBookings,
        });
      }
      res.json({ message: "Offering deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete offering" });
    }
  });

  app.get("/api/tenants/:tenantId/schedule-offerings/:oid/waitlist", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const list = await storage.getOfferingWaitlist(parseInt(req.params.oid), tenantId);
      res.json(list);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch waitlist" });
    }
  });

  app.post("/api/tenants/:tenantId/schedule-offerings/:oid/waitlist", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const data = insertOfferingWaitlistSchema.parse({
        ...req.body,
        tenantId,
        offeringId: parseInt(req.params.oid),
      });
      const entry = await storage.addOfferingWaitlist(data);
      res.status(201).json(entry);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      res.status(500).json({ message: "Failed to add to waitlist" });
    }
  });

  app.delete("/api/tenants/:tenantId/schedule-offerings/:oid/waitlist/:wid", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      await storage.removeOfferingWaitlist(parseInt(req.params.wid), tenantId);
      res.json({ message: "Removed from waitlist" });
    } catch (error) {
      res.status(500).json({ message: "Failed to remove from waitlist" });
    }
  });

  app.get("/api/public/tenant/:slug/schedule-offerings", requireApiKey, async (req, res) => {
    try {
      const slug = req.params.slug;
      const tenant = await storage.getTenantBySlug(slug);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      const offerings = await storage.getScheduleOfferings(tenant.id);
      const visible = offerings.filter(o => o.status === "PUBLISHED" || o.status === "FULL");
      if (tenant.showPendingInterest) {
        const pending = await storage.getPendingInterestByOffering(tenant.id);
        // Cap the displayed value so the indicator stays a soft hint and never
        // leaks an exact, manipulative count.
        const CAP = 9;
        res.json(visible.map(o => ({
          ...o,
          pendingInterestCount: Math.min(pending[o.id] || 0, CAP),
        })));
        return;
      }
      res.json(visible);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch offerings" });
    }
  });

  // Public class schedule (contract C1): one row per upcoming published class,
  // with dates, a "Mon–Thu, 6:00–9:00 PM" summary, location + phone, price,
  // seats and the ids the storefront's Enroll button needs.
  app.get("/api/public/tenant/:slug/class-schedule", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const q = z.object({
        locationId: z.coerce.number().int().positive().optional(),
        packageId: z.coerce.number().int().positive().optional(),
        audience: z.enum(["TEENS", "ADULTS"]).optional(),
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
      }).safeParse(req.query);
      if (!q.success) return res.status(400).json({ message: "Invalid filters", errors: q.error.errors });
      res.json(await buildClassSchedule(tenant, q.data));
    } catch (error) {
      console.error("Class schedule error:", error);
      res.status(500).json({ message: "Failed to load class schedule" });
    }
  });

  // Checkout status by reference (contract C2) for the storefront thank-you
  // page. Checks Stripe live while a card payment is still pending.
  app.get("/api/public/tenant/:slug/checkout/:reference/status", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const status = await getCheckoutStatus(tenant.id, String(req.params.reference));
      if (!status) return res.status(404).json({ message: "Checkout not found" });
      res.json(status);
    } catch (error) {
      console.error("Checkout status error:", error);
      res.status(500).json({ message: "Failed to load checkout status" });
    }
  });

  // DFW-5: the journey's steps as a school words them, for the storefront's
  // program pages, so the public story matches each student's tracker.
  app.get("/api/public/tenant/:slug/journey-steps", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const out: Record<string, Array<{ key: string; label: string }>> = {};
      for (const audience of Object.keys(DEFAULT_STEPS) as Array<keyof typeof DEFAULT_STEPS>) {
        const config: Record<string, { label?: string; hidden?: boolean }> = (tenant.journeyConfig as Record<string, any> | null)?.[audience] ?? {};
        out[audience] = DEFAULT_STEPS[audience]
          .filter((d) => !config[d.key]?.hidden && (d.key !== "APPROVAL" || tenant.requireEnrollmentApproval))
          .map((d) => ({ key: d.key, label: config[d.key]?.label?.trim() || d.label }));
      }
      res.setHeader("Cache-Control", "public, max-age=300");
      res.json(out);
    } catch (error) {
      console.error("Journey steps error:", error);
      res.status(500).json({ message: "Failed to load steps" });
    }
  });

  // ===== ONLINE COURSES ADMIN ROUTES =====

  app.get("/api/tenants/:tenantId/online-courses", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId as string);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const courses = await storage.getOnlineCourses(tenantId);
      res.json(courses);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch online courses" });
    }
  });

  app.get("/api/tenants/:tenantId/online-courses/:id/locations", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const courseId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "instructor", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const course = await storage.getOnlineCourse(courseId);
      if (!course || course.tenantId !== tenantId) return res.status(404).json({ message: "Not found" });
      const ids = await storage.getOnlineCourseLocationIds(courseId);
      res.json({ locationIds: ids });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch online course locations" });
    }
  });

  app.post("/api/tenants/:tenantId/online-courses", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const { locationIds, ...rest } = req.body ?? {};
      if (typeof rest.imageUrl === "string" && rest.imageUrl.trim() === "") {
        rest.imageUrl = null;
      }
      const data = insertOnlineCourseSchema.parse({ ...rest, tenantId });
      // Pre-validate location IDs so we can return a clean 400 before opening
      // a transaction; the transactional create below is the source of truth.
      let validatedLocationIds: number[] = [];
      if (data.locationScopeMode === "SPECIFIC_LOCATIONS" && Array.isArray(locationIds)) {
        const ids = locationIds
          .map((v: unknown) => Number(v))
          .filter((n) => Number.isFinite(n));
        validatedLocationIds = await storage.validateTenantLocations(tenantId, ids);
      }
      // SPECIFIC_LOCATIONS without at least one allow-listed location would
      // create a course nobody can ever see/buy. Reject up-front instead.
      if (data.locationScopeMode === "SPECIFIC_LOCATIONS" && validatedLocationIds.length === 0) {
        return res.status(400).json({
          message: "Pick at least one location for a SPECIFIC_LOCATIONS online course.",
        });
      }
      const linkIds =
        data.locationScopeMode === "SPECIFIC_LOCATIONS" ? validatedLocationIds : [];
      const course = await storage.createOnlineCourseWithLocations(data, linkIds);
      res.status(201).json(course);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      if (typeof error?.message === "string" && error.message.startsWith("Invalid location IDs")) {
        return res.status(400).json({ message: error.message });
      }
      res.status(500).json({ message: "Failed to create online course" });
    }
  });

  app.patch("/api/tenants/:tenantId/online-courses/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getOnlineCourse(parseInt(req.params.id));
      if (!existing || existing.tenantId !== tenantId) {
        return res.status(404).json({ message: "Online course not found" });
      }
      const { locationIds, tenantId: _ignoredTenantId, ...rest } = req.body ?? {};
      if (typeof rest.imageUrl === "string" && rest.imageUrl.trim() === "") {
        rest.imageUrl = null;
      }
      const data = insertOnlineCourseSchema.partial().parse(rest);
      const effectiveMode = data.locationScopeMode ?? existing.locationScopeMode;
      let validatedLocationIds: number[] = [];
      if (effectiveMode === "SPECIFIC_LOCATIONS" && Array.isArray(locationIds)) {
        const ids = locationIds
          .map((v: unknown) => Number(v))
          .filter((n) => Number.isFinite(n));
        validatedLocationIds = await storage.validateTenantLocations(tenantId, ids);
      }
      let linkIds: number[] | null = null;
      if (effectiveMode === "ALL_LOCATIONS") {
        linkIds = [];
      } else if (Array.isArray(locationIds)) {
        linkIds = validatedLocationIds;
      }
      // If we are switching to SPECIFIC_LOCATIONS and the request explicitly
      // sets the link list, refuse an empty list — the course would otherwise
      // become unreachable. (When linkIds is null we leave the existing
      // links untouched, which is fine because an existing valid set must
      // already be non-empty by the same rule on create.)
      if (effectiveMode === "SPECIFIC_LOCATIONS" && linkIds !== null && linkIds.length === 0) {
        return res.status(400).json({
          message: "Pick at least one location for a SPECIFIC_LOCATIONS online course.",
        });
      }
      const course = await storage.updateOnlineCourseWithLocations(parseInt(req.params.id), tenantId, data, linkIds);
      res.json(course);
    } catch (error: any) {
      if (error?.name === "ZodError") {
        return res.status(400).json({ message: "Invalid data", errors: error.errors });
      }
      if (typeof error?.message === "string" && error.message.startsWith("Invalid location IDs")) {
        return res.status(400).json({ message: error.message });
      }
      res.status(500).json({ message: "Failed to update online course" });
    }
  });

  app.delete("/api/tenants/:tenantId/online-courses/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getOnlineCourse(parseInt(req.params.id));
      if (!existing || existing.tenantId !== tenantId) {
        return res.status(404).json({ message: "Online course not found" });
      }
      await storage.deleteOnlineCourse(parseInt(req.params.id), tenantId);
      res.json({ message: "Online course deleted" });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete online course" });
    }
  });

  const publicEnrollmentSchema = z.object({
    packageId: z.number(),
    locationId: z.number().nullable().optional(),
    firstName: z.string().min(1, "First name is required"),
    lastName: z.string().min(1, "Last name is required"),
    email: z.string().email("Valid email is required"),
    phone: z.string().optional(),
    dateOfBirth: z.string().optional(),
    notes: z.string().optional(),
    parentName: z.string().optional(),
    parentEmail: z.string().optional(),
    parentPhone: z.string().optional(),
  });

  const updateEnrollmentSchema = z.object({
    status: z.enum(["pending", "pending_payment", "confirmed", "active", "in_progress", "completed", "cancelled", "expired", "refunded", "awaiting_approval"]).optional(),
    notes: z.string().optional(),
    locationId: z.number().nullable().optional(),
    firstName: z.string().min(1).optional(),
    lastName: z.string().min(1).optional(),
    email: z.string().email().optional(),
    phone: z.string().nullable().optional(),
    dateOfBirth: z.string().nullable().optional(),
    parentName: z.string().nullable().optional(),
    parentEmail: z.union([z.string().email(), z.literal("")]).nullable().optional(),
    parentPhone: z.string().nullable().optional(),
    // SCH-2: when the student can drive (location time).
    schedulingPreferences: schedulingPreferencesSchema.nullable().optional(),
  });

  app.get("/api/tenants/:tenantId/enrollments", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const filters: { status?: string; search?: string } = {};
      if (req.query.status) filters.status = req.query.status;
      if (req.query.search) filters.search = req.query.search;
      const enrollmentList = filterToScope(await scopeFor(req, tenantId), await storage.getEnrollments(tenantId, filters));
      // MOD-4: hours left come from the credit ledger, never from the
      // legacy *HoursCompleted columns.
      const balances = await storage.getCreditBalances(enrollmentList.map((e) => e.id));
      res.json(enrollmentList.map((e) => ({ ...e, creditClassroom: balances.get(e.id)?.classroom ?? 0, creditDrive: balances.get(e.id)?.drive ?? 0 })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch enrollments" });
    }
  });

  app.get("/api/tenants/:tenantId/enrollments/:id", isAuthenticated, async (req: any, res, next) => {
    // Non-numeric ids belong to later routes (e.g. /enrollments/attention-count,
    // which this route used to swallow with a 500).
    if (!/^\d+$/.test(req.params.id)) return next();
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const enrollment = await storage.getEnrollmentById(id, tenantId);
      if (!enrollment) {
        return res.status(404).json({ message: "Enrollment not found" });
      }
      res.json(enrollment);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch enrollment" });
    }
  });

  app.patch("/api/tenants/:tenantId/enrollments/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const actor = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const parsed = updateEnrollmentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const enrollment = await storage.getEnrollmentById(id, tenantId);
      if (!enrollment) {
        return res.status(404).json({ message: "Enrollment not found" });
      }
      const updated = await storage.updateEnrollment(id, tenantId, parsed.data);
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to update enrollment" });
    }
  });

  // Admin-initiated manual enrollment from the dashboard Quick Actions wizard.
  // Creates an enrollment on behalf of a walk-in/phone-in student, optionally
  // recording a CASH payment and confirming the enrollment so credits are granted.
  const adminEnrollSchema = z.object({
    packageId: z.number().int().positive(),
    locationId: z.number().int().positive().nullable().optional(),
    offeringId: z.number().int().positive().nullable().optional(),
    // When `existingUserId` is provided, the enrollment is bound to that
    // existing tenant member (must be active in this tenant). Snapshot fields
    // are still recorded for the enrollment row so historical contact info is
    // preserved if the user later changes their profile.
    existingUserId: z.string().nullable().optional(),
    firstName: z.string().min(1),
    lastName: z.string().min(1),
    email: z.string().email(),
    phone: z.string().nullable().optional(),
    dateOfBirth: z.string().nullable().optional(),
    parentName: z.string().nullable().optional(),
    parentEmail: z.union([z.string().email(), z.literal("")]).nullable().optional(),
    parentPhone: z.string().nullable().optional(),
    notes: z.string().nullable().optional(),
    paymentMethod: z.enum(["PENDING", "CASH_PAID", "EXTERNAL"]).default("PENDING"),
  });

  app.post("/api/tenants/:tenantId/admin-enroll", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const actor = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const parsed = adminEnrollSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const data = parsed.data;
      const tenant = await storage.getTenant(tenantId);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });

      const pkg = await storage.getPackage(data.packageId);
      if (!pkg || pkg.tenantId !== tenantId) return res.status(404).json({ message: "Package not found" });
      if (!pkg.active) return res.status(400).json({ message: "Package is not active" });

      // Honor location scoping
      if (data.locationId) {
        const allowed = await storage.assertPackageAllowedAtLocation(data.packageId, data.locationId);
        if (!allowed.ok) return res.status(400).json({ message: allowed.message });
      }

      // Apply per-location price override (if any) so the recorded payment and
      // any downstream snapshots reflect the effective price the buyer was quoted.
      const effectivePrice = await storage.getEffectivePackagePrice(
        data.packageId,
        data.locationId ?? null,
      );

      // If the admin picked an existing student, verify they are an active
      // member of THIS tenant before binding. This keeps the wizard from ever
      // attaching an enrollment to a user that doesn't belong to this school.
      let boundUserId: string | null = null;
      if (data.existingUserId) {
        const existingMember = await storage.getTenantMember(tenantId, data.existingUserId);
        if (!existingMember || existingMember.status !== "ACTIVE") {
          return res.status(400).json({
            message: "Selected student is not an active member of this tenant",
          });
        }
        boundUserId = data.existingUserId;
      }

      const isPaid = data.paymentMethod !== "PENDING";
      const enrollmentInput: InsertEnrollment = {
        tenantId,
        packageId: data.packageId,
        locationId: data.locationId ?? null,
        userId: boundUserId,
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        phone: data.phone ?? null,
        dateOfBirth: data.dateOfBirth ?? null,
        parentName: data.parentName ?? null,
        parentEmail: data.parentEmail ? data.parentEmail : null,
        parentPhone: data.parentPhone ?? null,
        notes: data.notes ?? null,
        status: isPaid ? "pending_payment" : "pending",
        offeringId: data.offeringId ?? null,
      };
      const enrollment = await storage.createEnrollment(enrollmentInput);

      let createdPayment: Payment | null = null;
      let confirmed = false;

      if (isPaid) {
        const paymentNote = data.paymentMethod === "EXTERNAL"
          ? "External (recorded by admin)"
          : "Cash (recorded by admin)";
        const paymentInput: InsertPayment = {
          tenantId,
          enrollmentId: enrollment.id,
          provider: "CASH",
          status: "COMPLETED",
          amountCents: effectivePrice,
          currency: "USD",
          idempotencyKey: crypto.randomUUID(),
          metadataJson: {
            source: "admin-enroll",
            paymentMethod: data.paymentMethod,
            note: paymentNote,
            recordedByUserId: req.user.claims.sub,
          },
          receiverName: `${actor.firstName ?? ""} ${actor.lastName ?? ""}`.trim() || null,
        };
        createdPayment = await storage.createPayment(paymentInput);

        const result = await confirmEnrollmentManually(enrollment.id, tenantId, req.user.claims.sub);
        if (!result.ok) {
          return res.status(500).json({
            message: "Enrollment created but confirmation failed",
            enrollmentId: enrollment.id,
            paymentId: createdPayment.id,
            error: result.error,
          });
        }
        confirmed = true;
      }
      const paymentId = createdPayment?.id ?? null;

      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "ENROLLMENT_CREATED_MANUAL",
          targetType: "ENROLLMENT",
          targetId: enrollment.id,
          details: {
            packageId: data.packageId,
            locationId: data.locationId ?? null,
            offeringId: data.offeringId ?? null,
            paymentMethod: data.paymentMethod,
            confirmed,
          },
        });
      } catch {}

      // Best-effort notifications
      fireAndForget(
        () => sendEnrollmentReceived(enrollment, tenant, createdPayment),
        `enrollment_received admin-enroll #${enrollment.id}`,
      );
      fireAndForget(
        () => sendAdminEnrollmentNotification(enrollment.id, tenantId),
        `admin_enrollment_notification admin-enroll #${enrollment.id}`,
      );

      res.json({
        enrollmentId: enrollment.id,
        paymentId,
        status: confirmed ? "confirmed" : "pending",
      });
    } catch (error) {
      console.error("Failed to create manual enrollment:", error);
      res.status(500).json({ message: "Failed to create manual enrollment" });
    }
  });

  app.post("/api/tenants/:tenantId/enrollments/:id/confirm", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      const actor = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const current = await storage.getEnrollmentById(enrollmentId, tenantId);
      const result = current?.status === "awaiting_approval"
        ? await approveEnrollment(enrollmentId, tenantId, req.user.claims.sub)
        : await confirmEnrollmentManually(enrollmentId, tenantId, req.user.claims.sub);
      if (!result.ok) {
        return res.status(400).json({ message: result.error });
      }
      if (result.alreadyActive) {
        return res.json({ message: "Enrollment is already confirmed", enrollmentId });
      }
      res.json({ message: "Enrollment confirmed successfully", enrollmentId });
    } catch (error) {
      console.error("Failed to confirm enrollment:", error);
      res.status(500).json({ message: "Failed to confirm enrollment" });
    }
  });

  // FIX-6: approve a paid enrollment that is waiting for the office.
  app.post("/api/tenants/:tenantId/enrollments/:id/approve", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const result = await approveEnrollment(enrollmentId, tenantId, access.userId);
      if (!result.ok) {
        const status = result.error === "Enrollment not found" ? 404 : 400;
        return res.status(status).json({ message: result.error });
      }
      const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
      syncJourneySoon(tenantId, enrollmentId);
      res.json({ ok: true, alreadyApproved: !!result.alreadyActive, enrollment });
    } catch (error) {
      console.error("Failed to approve enrollment:", error);
      res.status(500).json({ message: "Failed to approve enrollment" });
    }
  });

  app.post("/api/tenants/:tenantId/admin-bookings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const actor = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const { sessionId, enrollmentId } = req.body;
      if (!sessionId || !enrollmentId) {
        return res.status(400).json({ message: "sessionId and enrollmentId are required" });
      }

      const session = await storage.getScheduleSession(sessionId, tenantId);
      if (!session) return res.status(404).json({ message: "Session not found" });
      if (session.status !== "SCHEDULED") return res.status(400).json({ message: "Session is not available for booking" });
      if (session.bookedCount >= session.capacity) return res.status(400).json({ message: "Session is full" });

      const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      const bookableStatuses = ["confirmed", "active", "in_progress"];
      if (enrollment.status === "awaiting_approval") {
        return res.status(400).json({ message: AWAITING_APPROVAL_MESSAGE, code: "AWAITING_APPROVAL" });
      }
      if (!bookableStatuses.includes(enrollment.status)) {
        return res.status(400).json({ message: "Enrollment must be confirmed before booking sessions" });
      }

      // SCH-3: pair lessons are booked through pair-join, which records the split.
      if (session.type === "BTW_PAIR") {
        return res.status(400).json({ message: "This is a pair lesson; the office adds students to it.", code: "PAIR_SESSION" });
      }
      // FEE-1: owed fees block new bookings when the school says so.
      const blocked = await feesBlock((await storage.getTenant(tenantId))!, enrollment.id);
      if (blocked) return res.status(402).json(blocked);
      const { creditType, creditAmount, componentType } = bookingTerms(session);
      if (componentType === "ROAD_TEST") {
        const refusal = await roadTestGate(req, tenantId, enrollment.id);
        if (refusal) return res.status(409).json(refusal);
      }

      const btwTypes = ["BTW_OBSERVATION", "BTW_PRACTICE", "ROAD_TEST"];
      const isBtwSession = btwTypes.includes(session.type) || (!!session.componentType && btwTypes.includes(session.componentType));
      if (isBtwSession) {
        const outstanding = await storage.getOutstandingComponents(enrollmentId, tenantId);
        if (outstanding.inClassGate) {
          return res.status(409).json({
            message: "In-class component must be completed at this school before BTW or Road Test sessions can be booked.",
            gate: true,
            componentType: "IN_CLASS",
            outstanding,
          });
        }
      }

      // Same atomic path as student booking (SEC-2), with the session's length (FIX-4).
      const result = await storage.bookSessionAtomic({
        tenantId,
        sessionId: Number(sessionId),
        enrollmentId: Number(enrollmentId),
        userId: enrollment.userId,
        creditType,
        creditAmount,
        componentType,
        refPrefix: "admin-booking",
      });
      if (!result.ok) {
        if (result.code === "INSUFFICIENT_CREDITS") {
          return res.status(400).json({ message: `Insufficient ${creditType.toLowerCase()} credits: this session needs ${creditAmount}` });
        }
        if (result.code === "ALREADY_BOOKED") return res.status(409).json({ message: "Student is already booked for this session" });
        const [status, message] = BOOK_ERRORS[result.code];
        return res.status(status).json({ message });
      }
      const booking = result.booking;

      if (enrollment.status === "confirmed" || enrollment.status === "active") {
        await storage.updateEnrollment(enrollmentId, tenantId, { status: "in_progress" } as any);
      }

      const newBalance = await storage.getCreditBalance(enrollmentId, creditType);
      const otherType = creditType === "CLASSROOM" ? "DRIVE" : "CLASSROOM";
      const otherBalance = await storage.getCreditBalance(enrollmentId, otherType);
      if (newBalance <= 0 && otherBalance <= 0) {
        await storage.updateEnrollment(enrollmentId, tenantId, { status: "completed" } as any);
      }

      res.status(201).json(booking);
    } catch (error) {
      console.error("Failed to create admin booking:", error);
      res.status(500).json({ message: "Failed to create booking" });
    }
  });

  async function requireApiKey(req: any, res: any, next: any) {
    try {
      const authHeader = req.headers.authorization;
      const apiKeyHeader = req.headers["x-api-key"];
      let apiKey: string | undefined;

      if (authHeader && authHeader.startsWith("Bearer drv_live_")) {
        apiKey = authHeader.slice(7);
      } else if (apiKeyHeader && typeof apiKeyHeader === "string" && apiKeyHeader.startsWith("drv_live_")) {
        apiKey = apiKeyHeader;
      }

      const originHeader = req.headers.origin as string | undefined;
      const isSameOrigin = !originHeader;

      if (!apiKey) {
        if (isSameOrigin) {
          return next();
        }
        return res.status(401).json({
          message: "API key required. Provide a valid key via Authorization: Bearer drv_live_... or x-api-key header.",
        });
      }

      const prefix = apiKey.substring(0, 16);
      const keyRecord = await storage.getApiKeyByPrefix(prefix);

      if (!keyRecord) {
        return res.status(401).json({ message: "Invalid API key" });
      }

      if (keyRecord.revokedAt) {
        return res.status(401).json({ message: "This API key has been revoked" });
      }

      const valid = await bcrypt.compare(apiKey, keyRecord.keyHash);
      if (!valid) {
        return res.status(401).json({ message: "Invalid API key" });
      }

      if (req.params.slug) {
        const tenant = await storage.getTenantBySlug(req.params.slug);
        if (!tenant || tenant.id !== keyRecord.tenantId) {
          return res.status(403).json({ message: "API key does not belong to this school" });
        }
      }

      // LOCK-1: a suspended school's storefront key stops working.
      if ((await getSchoolLock(keyRecord.tenantId)).locked) {
        return sendStorefrontLocked(res);
      }

      req.apiKeyTenantId = keyRecord.tenantId;
      storage.updateApiKeyLastUsed(keyRecord.id).catch(() => {});
      next();
    } catch (error) {
      console.error("API key validation error:", error);
      res.status(500).json({ message: "Authentication error" });
    }
  }

  const publicContactSchema = z.object({
    name: z.string().min(1, "Name is required"),
    email: z.string().email("Valid email is required"),
    phone: z.string().optional(),
    message: z.string().min(1, "Message is required"),
    // Anti-spam fields (all optional so existing integrators keep working)
    website: z.string().optional(), // honeypot — bots often auto-fill any field
    elapsedMs: z.coerce.number().int().nonnegative().optional(),
  });

  // Per-IP sliding-window rate limit for the public contact form.
  // IMPORTANT: uses getClientIp() (server/lib/request.ts), which derives the
  // address from the trusted proxy chain. We deliberately do NOT read
  // `x-forwarded-for` ourselves — that header is user-controllable and would
  // let attackers rotate spoofed values to bypass the limit.
  const contactSubmitBuckets = new Map<string, number[]>();
  const CONTACT_RATE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
  const CONTACT_RATE_MAX = 5;
  const CONTACT_MIN_ELAPSED_MS = 3000; // form must be on screen for >= 3s
  function rateLimitContactSubmit(ip: string): boolean {
    const now = Date.now();
    // Periodic cleanup: drop any bucket whose newest entry is outside the
    // window so the Map can't grow unbounded under spray attacks.
    if (contactSubmitBuckets.size > 1000) {
      for (const [key, times] of contactSubmitBuckets) {
        const newest = times[times.length - 1] ?? 0;
        if (now - newest >= CONTACT_RATE_WINDOW_MS) {
          contactSubmitBuckets.delete(key);
        }
      }
    }
    const arr = (contactSubmitBuckets.get(ip) || []).filter(
      (t) => now - t < CONTACT_RATE_WINDOW_MS,
    );
    if (arr.length >= CONTACT_RATE_MAX) {
      contactSubmitBuckets.set(ip, arr);
      return false;
    }
    arr.push(now);
    contactSubmitBuckets.set(ip, arr);
    return true;
  }

  app.post("/api/public/tenant/:slug/contact", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) {
        return res.status(404).json({ message: "School not found" });
      }
      // getClientIp() is proxy-aware (trust proxy / Railway X-Real-IP / portal
      // Worker) and never reads a client-controllable header, so the limit
      // can't be bypassed by spoofing x-forwarded-for.
      const ip = getClientIp(req);

      // Honeypot: if a value was supplied for the hidden field, pretend the
      // submission succeeded but drop it on the floor so bots don't retry.
      const honeypot = typeof req.body?.website === "string" ? req.body.website.trim() : "";
      if (honeypot.length > 0) {
        return res.status(204).send();
      }

      // Minimum time-on-form: when the storefront sends elapsedMs, reject
      // anything submitted faster than a human plausibly could.
      const elapsedRaw = req.body?.elapsedMs;
      if (elapsedRaw !== undefined && elapsedRaw !== null && elapsedRaw !== "") {
        const elapsed = Number(elapsedRaw);
        if (Number.isFinite(elapsed) && elapsed < CONTACT_MIN_ELAPSED_MS) {
          return res.status(204).send();
        }
      }

      if (!rateLimitContactSubmit(ip)) {
        return res.status(429).json({ message: "Too many submissions. Please try again later." });
      }

      const parsed = publicContactSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const { website: _hp, elapsedMs: _el, ...contactData } = parsed.data;
      const submission = await storage.createContactSubmission({
        tenantId: tenant.id,
        ...contactData,
      });

      // Best-effort: in-app notifications, admin alert email, and sender
      // confirmation email. None of these block the response or the DB save.
      (async () => {
        try {
          const members = await storage.getTenantMembers(tenant.id);
          const recipients = Array.from(new Set(
            members
              .filter((m) => m.userId && m.status === "ACTIVE" && (m.role === "tenant_admin" || m.role === "office_manager"))
              .map((m) => m.userId as string),
          ));
          if (recipients.length > 0) {
            const preview = submission.message.slice(0, 80) + (submission.message.length > 80 ? "…" : "");
            await storage.createNotifications(recipients.map((userId) => ({
              userId,
              type: "contact_message",
              title: "New contact message",
              message: `${submission.name}: ${preview}`,
              link: `/admin/messages/${submission.id}`,
              read: false,
            })));
          }
        } catch (err) {
          console.error("[contact] in-app notification failed:", err);
        }
      })();

      fireAndForget(
        () => sendAdminContactNotification(submission, tenant),
        `contact_admin_notification #${submission.id}`,
      );
      fireAndForget(
        () => sendContactConfirmationToSender(submission.id, tenant),
        `contact_sender_confirmation #${submission.id}`,
      );

      res.status(201).json(submission);
    } catch (error) {
      console.error("Error submitting contact form:", error);
      res.status(500).json({ message: "Failed to submit contact form" });
    }
  });

  // ─── Admin Contact Messages Inbox (tenant-scoped) ──────────────────
  // Authz: every handler validates that the authenticated user is an active
  // tenant_admin / office_manager of THIS :tenantId (or platform_admin),
  // not just whatever tenant happens to be in the x-tenant-id header.
  async function requireContactInboxAccess(req: any, res: Response): Promise<number | null> {
    const tenantId = parseInt(req.params.tenantId, 10);
    if (!Number.isFinite(tenantId)) {
      res.status(400).json({ message: "Invalid tenant id" });
      return null;
    }
    const userId = req.user?.claims?.sub;
    if (!userId) {
      res.status(401).json({ message: "Unauthorized" });
      return null;
    }
    const member = await storage.getTenantMember(tenantId, userId);
    const allowed = member && member.status === "ACTIVE" &&
      ["tenant_admin", "office_manager", "platform_admin"].includes(member.role);
    if (!allowed) {
      res.status(403).json({ message: "Forbidden" });
      return null;
    }
    return tenantId;
  }

  const contactListQuerySchema = z.object({
    status: z.enum(["all", "unread", "read", "archived"]).optional().default("all"),
    q: z.string().trim().min(1).optional(),
    page: z.coerce.number().int().min(1).optional().default(1),
    pageSize: z.coerce.number().int().min(1).max(100).optional().default(50),
  });

  const contactPatchSchema = z.object({
    read: z.boolean().optional(),
    archived: z.boolean().optional(),
  });

  const contactReplyBodySchema = z.object({
    subject: z.string().trim().min(1, "Subject is required").max(500),
    body: z.string().trim().min(1, "Reply body is required").max(20000),
  });

  app.get("/api/tenants/:tenantId/contact-submissions/unread-count",
    isAuthenticated,
    async (req: any, res) => {
      try {
        const tenantId = await requireContactInboxAccess(req, res);
        if (tenantId === null) return;
        const count = await storage.getUnreadContactSubmissionCount(tenantId);
        res.json({ count });
      } catch (error) {
        console.error("Error fetching unread contact count:", error);
        res.status(500).json({ message: "Failed to fetch count" });
      }
    });

  app.get("/api/tenants/:tenantId/contact-submissions",
    isAuthenticated,
    async (req: any, res) => {
      try {
        const tenantId = await requireContactInboxAccess(req, res);
        if (tenantId === null) return;
        const parsed = contactListQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          return res.status(400).json({ message: "Invalid query", errors: parsed.error.errors });
        }
        const { status, q, page, pageSize } = parsed.data;
        const items = await storage.getContactSubmissions(tenantId, {
          status,
          search: q,
          limit: pageSize,
          offset: (page - 1) * pageSize,
        });
        const replyMap = await storage.getLatestContactReplyMap(
          tenantId,
          items.map((i) => i.id),
        );
        const itemsWithReplies = items.map((i) => {
          const r = replyMap.get(i.id);
          return {
            ...i,
            lastReplyAt: r?.lastReplyAt ?? null,
            replyCount: r?.replyCount ?? 0,
          };
        });
        res.json({ items: itemsWithReplies, page, pageSize });
      } catch (error) {
        console.error("Error fetching contact submissions:", error);
        res.status(500).json({ message: "Failed to fetch messages" });
      }
    });

  app.get("/api/tenants/:tenantId/contact-submissions/:id",
    isAuthenticated,
    async (req: any, res) => {
      try {
        const tenantId = await requireContactInboxAccess(req, res);
        if (tenantId === null) return;
        const id = parseInt(req.params.id, 10);
        const item = await storage.getContactSubmission(id, tenantId);
        if (!item) return res.status(404).json({ message: "Message not found" });
        const replies = await storage.getContactMessageReplies(id, tenantId);
        const lastReplyAt = replies.length > 0
          ? replies[replies.length - 1].createdAt
          : null;
        const effectiveSender = getEffectiveSender(tenantId);
        res.json({ ...item, replies, replyCount: replies.length, lastReplyAt, effectiveSender });
      } catch (error) {
        res.status(500).json({ message: "Failed to fetch message" });
      }
    });

  app.patch("/api/tenants/:tenantId/contact-submissions/:id",
    isAuthenticated,
    async (req: any, res) => {
      try {
        const tenantId = await requireContactInboxAccess(req, res);
        if (tenantId === null) return;
        const id = parseInt(req.params.id, 10);
        const parsed = contactPatchSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
        }

        let updated;
        if (typeof parsed.data.read === "boolean") {
          updated = await storage.updateContactSubmissionRead(id, tenantId, parsed.data.read);
        }
        if (typeof parsed.data.archived === "boolean") {
          updated = parsed.data.archived
            ? await storage.archiveContactSubmission(id, tenantId)
            : await storage.unarchiveContactSubmission(id, tenantId);
        }
        if (!updated) return res.status(404).json({ message: "Message not found" });
        res.json(updated);
      } catch (error) {
        res.status(500).json({ message: "Failed to update message" });
      }
    });

  app.delete("/api/tenants/:tenantId/contact-submissions/:id",
    isAuthenticated,
    async (req: any, res) => {
      try {
        const tenantId = await requireContactInboxAccess(req, res);
        if (tenantId === null) return;
        const id = parseInt(req.params.id, 10);
        await storage.deleteContactSubmission(id, tenantId);
        res.status(204).end();
      } catch (error) {
        res.status(500).json({ message: "Failed to delete message" });
      }
    });

  app.get("/api/tenants/:tenantId/contact-submissions/:id/replies",
    isAuthenticated,
    async (req: any, res) => {
      try {
        const tenantId = await requireContactInboxAccess(req, res);
        if (tenantId === null) return;
        const id = parseInt(req.params.id, 10);
        const submission = await storage.getContactSubmission(id, tenantId);
        if (!submission) return res.status(404).json({ message: "Message not found" });
        const replies = await storage.getContactMessageReplies(id, tenantId);
        res.json({ items: replies });
      } catch (error) {
        console.error("Error fetching replies:", error);
        res.status(500).json({ message: "Failed to fetch replies" });
      }
    });

  app.post("/api/tenants/:tenantId/contact-submissions/:id/replies",
    isAuthenticated,
    async (req: any, res) => {
      try {
        const tenantId = await requireContactInboxAccess(req, res);
        if (tenantId === null) return;
        const id = parseInt(req.params.id, 10);
        const parsed = contactReplyBodySchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
        }
        const submission = await storage.getContactSubmission(id, tenantId);
        if (!submission) return res.status(404).json({ message: "Message not found" });
        const tenant = await storage.getTenant(tenantId);
        if (!tenant) return res.status(404).json({ message: "Tenant not found" });

        const userId = req.user.claims.sub;
        const author = await storage.getUser(userId);
        const authorEmail = author?.email ?? req.user?.claims?.email ?? null;

        const reply = await storage.createContactMessageReply({
          submissionId: id,
          tenantId,
          authorUserId: userId,
          authorEmail,
          toEmail: submission.email,
          subject: parsed.data.subject,
          body: parsed.data.body,
        });

        let emailStatus = "failed";
        let emailId: number | null = null;
        try {
          const result = await sendContactReplyEmail({
            submission,
            tenant,
            subject: parsed.data.subject,
            body: parsed.data.body,
            fromEmail: authorEmail,
            actorUserId: userId,
          });
          emailStatus = result.status;
          emailId = result.emailId;
        } catch (err) {
          console.error(`[ContactReply] send failed for #${id}:`, err);
          emailStatus = "failed";
        }
        await storage.updateContactMessageReplyEmailStatus(reply.id, emailStatus, emailId);

        // Mark message as read once a reply has been sent.
        if (!submission.read) {
          await storage.updateContactSubmissionRead(id, tenantId, true);
        }

        res.status(201).json({ ...reply, emailStatus, emailId });
      } catch (error) {
        console.error("Error sending reply:", error);
        res.status(500).json({ message: "Failed to send reply" });
      }
    });

  app.post("/api/public/tenant/:slug/enroll", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) {
        return res.status(404).json({ message: "School not found" });
      }
      const parsed = publicEnrollmentSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const pkg = await storage.getPackage(parsed.data.packageId);
      if (!pkg || pkg.tenantId !== tenant.id) {
        return res.status(400).json({ message: "Invalid package" });
      }
      if (parsed.data.locationId) {
        const loc = await storage.getLocation(parsed.data.locationId);
        if (!loc || loc.tenantId !== tenant.id) {
          return res.status(400).json({ message: "Invalid location" });
        }
      }
      const scopeCheck = await storage.assertPackageAllowedAtLocation(pkg.id, parsed.data.locationId ?? null);
      if (!scopeCheck.ok) {
        return res.status(400).json({ message: scopeCheck.message });
      }
      if (parsed.data.dateOfBirth) {
        const dob = new Date(parsed.data.dateOfBirth);
        const today = new Date();
        let age = today.getFullYear() - dob.getFullYear();
        const m = today.getMonth() - dob.getMonth();
        if (m < 0 || (m === 0 && today.getDate() < dob.getDate())) age--;
        if (age < 18) {
          if (!parsed.data.parentName || !parsed.data.parentEmail) {
            return res.status(400).json({ message: "Parent/guardian name and email are required for students under 18" });
          }
        }
      }
      const enrollment = await storage.createEnrollment({
        tenantId: tenant.id,
        ...parsed.data,
        status: "pending",
        amountPaid: 0,
      });
      fireAndForget(
        () => sendEnrollmentReceived(enrollment, tenant, null),
        `enrollment_received public/enroll #${enrollment.id}`,
      );
      fireAndForget(
        () => sendAdminEnrollmentNotification(enrollment.id, tenant.id),
        `admin_enrollment_notification public/enroll #${enrollment.id}`,
      );
      res.status(201).json(enrollment);
    } catch (error) {
      res.status(500).json({ message: "Failed to create enrollment" });
    }
  });

  app.get("/api/public/me", requireApiKey, async (req, res) => {
    try {
      const tenantId = req.apiKeyTenantId;
      if (!tenantId) {
        return res.status(401).json({ message: "API key required" });
      }
      const tenant = await storage.getTenant(tenantId);
      if (!tenant || !tenant.active) {
        return res.status(404).json({ message: "School not found" });
      }
      res.json({
        id: tenant.id,
        slug: tenant.slug,
        name: tenant.name,
        logoUrl: tenant.logoUrl ?? null,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to load school data" });
    }
  });

  app.get("/api/public/tenant/:slug", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) {
        return res.status(404).json({ message: "School not found" });
      }
      if (tenant.websiteEnabled === false) {
        return res.status(403).json({ message: "Website is not enabled for this school" });
      }
      const theme = await storage.getTenantTheme(tenant.id);
      const rawLocationId = req.query.locationId;
      let locationFilter: number | undefined = undefined;
      if (rawLocationId !== undefined && rawLocationId !== "") {
        const s = String(rawLocationId);
        if (!/^\d+$/.test(s)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
        locationFilter = parseInt(s, 10);
        if (!Number.isFinite(locationFilter)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
      }
      const pkgs = await storage.getPackages(tenant.id, { locationId: locationFilter });
      const locs = await storage.getLocations(tenant.id);
      const activePkgs = pkgs.filter((p) => p.active);
      const specificScopedIds = activePkgs
        .filter((p) => p.locationScopeMode === "SPECIFIC_LOCATIONS")
        .map((p) => p.id);
      const packageLocationMap: Record<number, number[]> = {};
      if (specificScopedIds.length > 0) {
        await Promise.all(
          specificScopedIds.map(async (pid) => {
            packageLocationMap[pid] = await storage.getPackageLocationIds(pid);
          }),
        );
      }
      // Per-location price overrides for add-ons (and any other package that
      // opts in). Surfaced so the storefront can render the right price when
      // a buyer picks a specific location.
      const packageLocationPrices = await storage.getPackageLocationOverridesMap(tenant.id);
      const announcement = await storage.getTenantAnnouncement(tenant.id);
      const now = new Date();
      const announcementActive = announcement
        && announcement.enabled
        && (!announcement.validFrom || new Date(announcement.validFrom) <= now)
        && (!announcement.validUntil || new Date(announcement.validUntil) >= now)
        && (announcement.message?.trim().length ?? 0) > 0;
      res.json({
        tenant: {
          id: tenant.id,
          name: tenant.name,
          slug: tenant.slug,
          logoUrl: tenant.logoUrl,
          phone: tenant.phone,
          email: tenant.email,
          customDomain: tenant.domainVerified ? tenant.customDomain : null,
        },
        theme,
        packages: activePkgs,
        packageLocations: packageLocationMap,
        packageLocationPrices,
        locations: locs.filter((l) => l.active),
        announcement: announcementActive ? announcement : null,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to load school data" });
    }
  });

  app.get("/api/public/resolve", async (req, res) => {
    try {
      const hostname = req.query.hostname as string;
      if (!hostname) {
        return res.status(400).json({ message: "hostname required" });
      }
      const tenant = await storage.resolveTenant(hostname);
      if (!tenant || !tenant.active) {
        return res.status(404).json({ message: "School not found" });
      }
      if ((await getSchoolLock(tenant.id)).locked) return sendStorefrontLocked(res);
      res.json({ slug: tenant.slug, tenantId: tenant.id, name: tenant.name });
    } catch (error) {
      res.status(500).json({ message: "Failed to resolve tenant" });
    }
  });

  app.get("/api/public/tenant/:slug/packages", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant) return res.status(404).json({ message: "School not found" });
      const rawLoc = req.query.locationId;
      let locationFilter: number | undefined = undefined;
      if (rawLoc !== undefined && rawLoc !== "") {
        const s = String(rawLoc);
        if (!/^\d+$/.test(s)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
        const parsed = parseInt(s, 10);
        if (!Number.isFinite(parsed)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
        locationFilter = parsed;
      }
      const pkgs = await storage.getPackages(
        tenant.id,
        locationFilter !== undefined ? { locationId: locationFilter } : undefined,
      );
      const depsMap = await storage.getUpsellDependenciesMap(tenant.id);
      const overridesMap = await storage.getPackageLocationOverridesMap(tenant.id);
      // Public storefront packages list = sellable on its own. The new
      // explicit `sellableStandalone` flag is the source of truth (the
      // backfill maps legacy `isAddOn=true` rows to
      // `sellableStandalone=false` so they continue to stay out).
      res.json(
        pkgs
          .filter((p) => p.active)
          .filter((p) => p.sellableStandalone !== false)
          // PRIMARY packages first, AUXILIARY at the bottom — preserves the
          // existing sortOrder within each tier so admins keep their manual
          // ordering. Server-side sort means storefronts don't have to.
          .sort((a, b) => {
            const ta = (a.tier ?? "PRIMARY") === "AUXILIARY" ? 1 : 0;
            const tb = (b.tier ?? "PRIMARY") === "AUXILIARY" ? 1 : 0;
            if (ta !== tb) return ta - tb;
            return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
          })
          .map((p) => {
            const overrides = overridesMap[p.id] ?? {};
            const locationPrices = Object.entries(overrides).map(([locationId, priceCents]) => ({
              locationId: Number(locationId),
              priceCents,
            }));
            return {
              ...p,
              requiresCohortSelection: p.kind === "COHORT_BASED",
              upsellParentPackageIds: depsMap[p.id] ?? [],
              channels: derivePackageChannels(p),
              locationPrices,
            };
          }),
      );
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch packages" });
    }
  });

  app.get("/api/public/tenant/:slug/packages/:pkgId", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const pkgId = parseInt(req.params.pkgId, 10);
      if (!Number.isFinite(pkgId)) return res.status(400).json({ message: "Invalid package id" });
      const pkg = await storage.getPackage(pkgId);
      if (!pkg || pkg.tenantId !== tenant.id || !pkg.active || pkg.sellableStandalone === false) {
        return res.status(404).json({ message: "Package not found" });
      }
      const rawLoc = req.query.locationId;
      let locationFilter: number | null = null;
      if (rawLoc !== undefined && rawLoc !== "") {
        const s = String(rawLoc);
        if (!/^\d+$/.test(s)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
        locationFilter = parseInt(s, 10);
      }
      // Honor location scoping for the package itself when a location is given.
      if (locationFilter != null) {
        const allowed = await storage.isPackageAllowedAtLocation(pkg.id, locationFilter);
        if (!allowed) return res.status(404).json({ message: "Package not available at this location" });
      }
      const depsMap = await storage.getUpsellDependenciesMap(tenant.id);
      const pkgOverrides = await storage.getPackageLocationOverrides(pkg.id);
      const pkgLocationPrices = Object.entries(pkgOverrides)
        .filter(([, cents]) => cents != null)
        .map(([locationId, priceCents]) => ({
          locationId: Number(locationId),
          priceCents: priceCents as number,
        }));
      const upsellOverridesMap = await storage.getPackageLocationOverridesMap(tenant.id);
      let upsells = await storage.listUpsellsForPackages(tenant.id, [pkg.id], locationFilter);
      // When the buyer hasn't picked a specific location but the package
      // itself is restricted to specific locations, restrict upsells to
      // those reachable from at least one of the package's locations.
      // (When a query `locationId` is set, listAddOnPackages already did
      // this filtering for us.)
      if (locationFilter == null && pkg.locationScopeMode === "SPECIFIC_LOCATIONS" && upsells.length > 0) {
        const pkgLocationIds = new Set(await storage.getPackageLocationIds(pkg.id));
        const upsellLocMap = await storage.getPackageLocationsMap(tenant.id);
        upsells = upsells.filter((u) => {
          if (u.locationScopeMode === "ALL_LOCATIONS") return true;
          const ulocs = upsellLocMap[u.id] ?? [];
          return ulocs.some((lid) => pkgLocationIds.has(lid));
        });
      }
      const relatedUpsells = upsells.map((p) => {
        const ovs = upsellOverridesMap[p.id] ?? {};
        const locationPrices = Object.entries(ovs).map(([locationId, priceCents]) => ({
          locationId: Number(locationId),
          priceCents,
        }));
        return {
          ...p,
          requiresCohortSelection: p.kind === "COHORT_BASED",
          upsellParentPackageIds: depsMap[p.id] ?? [],
          locationPrices,
        };
      });
      res.json({
        ...pkg,
        requiresCohortSelection: pkg.kind === "COHORT_BASED",
        upsellParentPackageIds: depsMap[pkg.id] ?? [],
        locationPrices: pkgLocationPrices,
        relatedUpsells,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch package" });
    }
  });

  app.get("/api/public/tenant/:slug/online-courses", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant) return res.status(404).json({ message: "School not found" });
      const rawLoc = req.query.locationId;
      let locationFilter: number | undefined = undefined;
      if (rawLoc !== undefined && rawLoc !== "") {
        const s = String(rawLoc);
        if (!/^\d+$/.test(s)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
        const parsed = parseInt(s, 10);
        if (!Number.isFinite(parsed)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
        locationFilter = parsed;
      }
      const courses = await storage.getOnlineCourses(
        tenant.id,
        locationFilter !== undefined ? { locationId: locationFilter } : undefined,
      );
      res.json(courses.filter((c) => c.active).sort((a, b) => a.sortOrder - b.sortOrder));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch online courses" });
    }
  });

  app.get("/api/tenants/:tenantId/media", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId as string);
      if (isNaN(tenantId)) return res.status(400).json({ message: "Invalid tenant ID" });
      const userId = req.user.claims.sub;
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const items = await storage.getMedia(tenantId);
      res.json(items);
    } catch (error) {
      console.error("Failed to fetch media:", error);
      res.status(500).json({ message: "Failed to fetch media" });
    }
  });

  app.post("/api/tenants/:tenantId/media", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId as string);
      if (isNaN(tenantId)) return res.status(400).json({ message: "Invalid tenant ID" });
      const userId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, userId);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const item = await storage.createMedia({
        tenantId,
        filename: req.body.filename,
        objectPath: req.body.objectPath,
        contentType: req.body.contentType,
        size: req.body.size,
        alt: req.body.alt || null,
        uploadedBy: userId,
      });
      res.status(201).json(item);
    } catch (error) {
      console.error("Failed to save media:", error);
      res.status(500).json({ message: "Failed to save media" });
    }
  });

  app.delete("/api/tenants/:tenantId/media/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId as string);
      const id = parseInt(req.params.id as string);
      if (isNaN(tenantId) || isNaN(id)) return res.status(400).json({ message: "Invalid IDs" });
      const userId = req.user.claims.sub;
      const actor = await storage.getTenantMember(tenantId, userId);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      await storage.deleteMedia(id, tenantId);
      res.json({ success: true });
    } catch (error) {
      console.error("Failed to delete media:", error);
      res.status(500).json({ message: "Failed to delete media" });
    }
  });

  // ===== PAYMENT SETTINGS ROUTES =====

  app.get("/api/tenants/:tenantId/payment-settings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const settings = await storage.getTenantPaymentSettings(tenantId);
      if (!settings) {
        return res.json({
          tenantId,
          stripeEnabled: false,
          stripeSecretKey: "",
          stripePublishableKey: "",
          stripeWebhookSecret: "",
          paypalEnabled: false,
          paypalClientId: "",
          paypalClientSecret: "",
          paypalMode: "sandbox",
          cashEnabled: false,
          cashRequireSignature: false,
          autoExpireEnabled: true,
          expireAfterHours: 2,
          serviceFeeBps: 0,
          serviceFeeFlatCents: 0,
          authnetEnabled: false,
          authnetApiLoginId: "",
          authnetTransactionKey: "",
          authnetSignatureKey: "",
          authnetMode: "sandbox",
          cardProvider: "STRIPE",
        });
      }
      res.json(maskPaymentSettings(settings));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch payment settings" });
    }
  });

  const paymentSettingsSchema = z.object({
    stripeEnabled: z.boolean().optional(),
    stripeSecretKey: z.string().optional(),
    stripePublishableKey: z.string().optional(),
    stripeWebhookSecret: z.string().optional(),
    paypalEnabled: z.boolean().optional(),
    paypalClientId: z.string().optional(),
    paypalClientSecret: z.string().optional(),
    paypalMode: z.enum(["sandbox", "production"]).optional(),
    cashEnabled: z.boolean().optional(),
    cashRequireSignature: z.boolean().optional(),
    autoExpireEnabled: z.boolean().optional(),
    expireAfterHours: z.number().min(1).max(168).optional(),
    // Service fee surcharge in basis points (300 = 3.00%). 0 disables.
    // Capped to MAX_SERVICE_FEE_BPS (10%) so a typo can't 10x a buyer's bill.
    serviceFeeBps: z.number().int().min(0).max(MAX_SERVICE_FEE_BPS).optional(),
    // Flat per-transaction admin fee (cents). Capped to $100 (10000 cents) so
    // a typo can't quietly add a huge charge. 0 disables. May be combined with
    // serviceFeeBps — either, both, or neither is valid.
    serviceFeeFlatCents: z.number().int().min(0).max(MAX_SERVICE_FEE_FLAT_CENTS).optional(),
    authnetEnabled: z.boolean().optional(),
    authnetApiLoginId: z.string().trim().max(50).optional(),
    authnetTransactionKey: z.string().trim().max(100).optional(),
    authnetSignatureKey: z.string().trim().max(200).optional(),
    authnetMode: z.enum(["sandbox", "production"]).optional(),
    cardProvider: z.enum(["STRIPE", "AUTHORIZE_NET"]).optional(),
  });

  // Secrets never leave the server whole; "****" in a PUT means "keep it".
  const PAYMENT_SECRET_FIELDS = ["stripeSecretKey", "stripeWebhookSecret", "paypalClientSecret", "authnetTransactionKey", "authnetSignatureKey"] as const;
  function maskPaymentSettings<T extends Record<string, any>>(settings: T): T {
    const out: Record<string, any> = { ...settings };
    for (const f of PAYMENT_SECRET_FIELDS) out[f] = settings[f] ? maskKey(settings[f]) : "";
    return out as T;
  }

  app.put("/api/tenants/:tenantId/payment-settings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const parsed = paymentSettingsSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }

      const existing = await storage.getTenantPaymentSettings(tenantId);
      const data: any = { tenantId, ...parsed.data };

      if (typeof data.stripeSecretKey === "string" && data.stripeSecretKey.includes("****")) {
        if (existing?.stripeSecretKey) {
          data.stripeSecretKey = existing.stripeSecretKey;
        } else {
          delete data.stripeSecretKey;
        }
      }
      if (typeof data.stripeWebhookSecret === "string" && data.stripeWebhookSecret.includes("****")) {
        if (existing?.stripeWebhookSecret) {
          data.stripeWebhookSecret = existing.stripeWebhookSecret;
        } else {
          delete data.stripeWebhookSecret;
        }
      }
      if (typeof data.paypalClientSecret === "string" && data.paypalClientSecret.includes("****")) {
        if (existing?.paypalClientSecret) {
          data.paypalClientSecret = existing.paypalClientSecret;
        } else {
          delete data.paypalClientSecret;
        }
      }
      for (const f of ["authnetTransactionKey", "authnetSignatureKey"] as const) {
        if (typeof data[f] === "string" && data[f].includes("****")) {
          if (existing?.[f]) data[f] = existing[f];
          else delete data[f];
        }
      }

      const settings = await storage.upsertTenantPaymentSettings(data);
      res.json(maskPaymentSettings(settings));
    } catch (error) {
      console.error("Failed to update payment settings:", error);
      res.status(500).json({ message: "Failed to update payment settings" });
    }
  });

  app.post("/api/tenants/:tenantId/payment-settings/test-authnet", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const body = z.object({
        authnetApiLoginId: z.string().optional(),
        authnetTransactionKey: z.string().optional(),
        authnetMode: z.enum(["sandbox", "production"]).optional(),
      }).safeParse(req.body ?? {});
      const saved = await storage.getTenantPaymentSettings(tenantId);
      const formKey = body.success ? (body.data.authnetTransactionKey ?? "").trim() : "";
      const apiLoginId = (body.success && body.data.authnetApiLoginId?.trim()) || saved?.authnetApiLoginId || "";
      const transactionKey = formKey && !formKey.includes("****") ? formKey : saved?.authnetTransactionKey || "";
      const mode = authnetMode((body.success && body.data.authnetMode) || saved?.authnetMode);
      if (!apiLoginId || !transactionKey) {
        return res.status(400).json({ ok: false, error: "Enter the API Login ID and Transaction Key, then test again." });
      }
      res.json({ ...(await testAuthnetConnection({ apiLoginId, transactionKey, mode })), mode });
    } catch (error) {
      res.status(500).json({ ok: false, error: "Test failed" });
    }
  });

  const testStripeBodySchema = z.object({
    stripeSecretKey: z.string().optional(),
  });

  app.post("/api/tenants/:tenantId/payment-settings/test-stripe", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const body = testStripeBodySchema.safeParse(req.body ?? {});
      const submitted = body.success ? (body.data.stripeSecretKey ?? "").trim() : "";
      const isUsableSubmitted = submitted.length > 0 && !submitted.includes("****");

      let secretKey: string | undefined;
      let source: "form" | "saved" = "saved";

      if (isUsableSubmitted) {
        secretKey = submitted;
        source = "form";
      } else {
        const settings = await storage.getTenantPaymentSettings(tenantId);
        if (settings?.stripeSecretKey) {
          secretKey = settings.stripeSecretKey;
        }
      }

      if (!secretKey) {
        return res.status(400).json({
          ok: false,
          error: "Stripe secret key not configured. Paste your key into the form and click Test Connection again.",
          source,
        });
      }

      const result = await testStripeConnection(secretKey);
      res.json({ ...result, source });
    } catch (error) {
      res.status(500).json({ ok: false, error: "Test failed" });
    }
  });

  const testPaypalBodySchema = z.object({
    paypalClientId: z.string().optional(),
    paypalClientSecret: z.string().optional(),
    paypalMode: z.enum(["sandbox", "production"]).optional(),
  });

  app.post("/api/tenants/:tenantId/payment-settings/test-paypal", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const body = testPaypalBodySchema.safeParse(req.body ?? {});
      const submittedId = body.success ? (body.data.paypalClientId ?? "").trim() : "";
      const submittedSecret = body.success ? (body.data.paypalClientSecret ?? "").trim() : "";
      const submittedMode = body.success ? body.data.paypalMode : undefined;

      const settings = await storage.getTenantPaymentSettings(tenantId);

      const isUsableSubmittedId = submittedId.length > 0 && !submittedId.includes("****");
      const isUsableSubmittedSecret = submittedSecret.length > 0 && !submittedSecret.includes("****");

      const clientId = isUsableSubmittedId ? submittedId : settings?.paypalClientId || "";
      const clientSecret = isUsableSubmittedSecret ? submittedSecret : settings?.paypalClientSecret || "";
      const mode = submittedMode || settings?.paypalMode || "sandbox";
      const source: "form" | "saved" =
        isUsableSubmittedId || isUsableSubmittedSecret ? "form" : "saved";

      if (!clientId || !clientSecret) {
        return res.status(400).json({
          ok: false,
          error: "PayPal credentials not configured. Enter both Client ID and Client Secret and click Test Connection again.",
          source,
        });
      }

      const result = await testPayPalConnection(clientId, clientSecret, mode);
      res.json({ ...result, source });
    } catch (error) {
      res.status(500).json({ ok: false, error: "Test failed" });
    }
  });

  // ===== PUBLIC CHECKOUT ROUTES =====

  const checkoutStartSchema = z.object({
    provider: z.enum(["STRIPE", "PAYPAL", "CASH", "AUTHORIZE_NET"]),
    packageId: z.number(),
    locationId: z.number().nullable().optional(),
    student: z.object({
      firstName: z.string().min(1),
      lastName: z.string().min(1),
      email: z.string().email(),
      phone: z.string().optional(),
      dateOfBirth: z.string().optional(),
      parentName: z.string().optional(),
      parentEmail: z.string().optional(),
      parentPhone: z.string().optional(),
    }),
    parent: z.object({
      name: z.string().optional(),
      email: z.string().optional(),
      phone: z.string().optional(),
    }).optional(),
    studentSignature: z.string().optional(),
    receiverSignature: z.string().optional(),
    receiverName: z.string().optional(),
    externalSuccessUrl: z.string().url().optional(),
    externalCancelUrl: z.string().url().optional(),
    // Campaign attribution (C6): where the buyer came from, stored on the
    // payment so ad spend can be tied to paid enrollments.
    utm_source: z.string().max(200).optional(),
    utm_medium: z.string().max(200).optional(),
    utm_campaign: z.string().max(200).optional(),
    gclid: z.string().max(500).optional(),
    // FIX-5: optional promotion code.
    promoCode: z.string().trim().max(40).optional(),
  });

  app.post("/api/public/tenant/:slug/checkout/start", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) {
        return res.status(404).json({ message: "School not found" });
      }

      const parsed = checkoutStartSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json(cartCheckoutErrorBody(
          CartCheckoutErrorCode.INVALID_DATA,
          "Invalid data",
          { errors: parsed.error.errors },
        ));
      }

      const { provider, packageId, locationId, student, parent, externalSuccessUrl, externalCancelUrl } = parsed.data;

      const pkg = await storage.getPackage(packageId);
      if (!pkg || pkg.tenantId !== tenant.id || !pkg.active) {
        return sendCartCheckoutError(res, CartCheckoutErrorCode.INVALID_PACKAGE, "Invalid package");
      }

      // Block legacy single-package checkout for packages that require an
      // IN_CLASS offering pick. Those must use the cart flow so the buyer
      // can select a specific class schedule before payment.
      const isCohortBased = pkg.kind === "COHORT_BASED";
      const requiresInClass = (pkg.classroomHoursRequired ?? 0) > 0;
      if (isCohortBased && requiresInClass && !pkg.isAddOn) {
        return sendCartCheckoutError(
          res,
          CartCheckoutErrorCode.COHORT_SELECTION_REQUIRED,
          "This package requires picking a class schedule. Please use the cart checkout flow (/cart-checkout/start) so a specific offering can be selected.",
        );
      }
      // Upsell-only packages cannot be checked out on their own.
      if (pkg.sellableStandalone === false) {
        return sendCartCheckoutError(
          res,
          CartCheckoutErrorCode.PACKAGE_NOT_STANDALONE,
          "This package is only available as an upsell. Add it to a cart that already contains its parent package.",
        );
      }

      if (locationId) {
        const loc = await storage.getLocation(locationId);
        if (!loc || loc.tenantId !== tenant.id) {
          return sendCartCheckoutError(res, CartCheckoutErrorCode.INVALID_LOCATION, "Invalid location");
        }
      }
      // SPECIFIC_LOCATIONS packages REQUIRE a non-null, allowed locationId.
      const scopeCheck = await storage.assertPackageAllowedAtLocation(pkg.id, locationId ?? null);
      if (!scopeCheck.ok) {
        return sendCartCheckoutError(res, scopeCheck.code, scopeCheck.message);
      }

      // Apply per-location price override (if any) so the buyer is charged the
      // location-specific price advertised on the storefront.
      const listPriceCents = await storage.getEffectivePackagePrice(
        pkg.id,
        locationId ?? null,
      );
      // FIX-5: best matching promotion. subtotalCents is after the discount,
      // so subtotal + fee = total stays true for existing storefronts.
      const promoCode = normalizePromoCode(parsed.data.promoCode);
      const [priced] = await priceLines(tenant.id, [{ packageId: pkg.id, listPriceCents }], {
        locationId: locationId ?? null,
        code: promoCode,
      });
      const promoError = await promoCodeError(tenant.id, promoCode, [priced]);
      if (promoError) return sendCartCheckoutError(res, promoError);
      const { discountCents, promotionId } = priced;
      const subtotalCents = priced.netPriceCents;

      const settings = await storage.getTenantPaymentSettings(tenant.id);
      if (!settings) {
        return sendCartCheckoutError(
          res,
          CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED,
          "Payment not configured for this school",
        );
      }

      if (provider === "STRIPE" && (!settings.stripeEnabled || !settings.stripeSecretKey)) {
        return sendCartCheckoutError(
          res,
          CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED,
          "Stripe is not enabled for this school",
          { provider: "STRIPE" },
        );
      }
      if (provider === "AUTHORIZE_NET" && !cardProviderReady(settings, "AUTHORIZE_NET")) {
        return sendCartCheckoutError(
          res,
          CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED,
          "Card payments (Authorize.net) are not enabled for this school",
          { provider: "AUTHORIZE_NET" },
        );
      }
      if (provider === "PAYPAL" && (!settings.paypalEnabled || !settings.paypalClientId || !settings.paypalClientSecret)) {
        return sendCartCheckoutError(
          res,
          CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED,
          "PayPal is not enabled for this school",
          { provider: "PAYPAL" },
        );
      }
      if (provider === "CASH" && !settings.cashEnabled) {
        return sendCartCheckoutError(
          res,
          CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED,
          "Cash payments are not enabled for this school",
          { provider: "CASH" },
        );
      }

      // Service fee surcharge — only added on STRIPE / PAYPAL when the tenant
      // has configured a non-zero rate. CASH never carries the fee. The
      // subtotal stays on the enrollment (`priceSnapshotCents`) so reporting
      // by package price is unaffected; the gross paid amount lives on the
      // payment row as `amountCents` and is split via `serviceFeeCents`.
      const serviceFeeCents = computeServiceFeeCents(
        subtotalCents,
        settings.serviceFeeBps ?? 0,
        provider,
        settings.serviceFeeFlatCents ?? 0,
      );
      const grossAmountCents = subtotalCents + serviceFeeCents;

      const enrollment = await storage.createEnrollment({
        tenantId: tenant.id,
        packageId,
        locationId: locationId || null,
        firstName: student.firstName,
        lastName: student.lastName,
        email: student.email,
        phone: student.phone || null,
        dateOfBirth: student.dateOfBirth || null,
        parentName: parent?.name || student.parentName || null,
        parentEmail: parent?.email || student.parentEmail || null,
        parentPhone: parent?.phone || student.parentPhone || null,
        status: "pending_payment",
        priceSnapshotCents: subtotalCents,
        promotionId,
        discountCents,
        currencySnapshot: "USD",
        packageSnapshotJson: {
          name: pkg.name,
          price: subtotalCents,
          ...(discountCents ? { listPriceCents, discountCents } : {}),
          classroomHoursRequired: pkg.classroomHoursRequired,
          driveHoursRequired: pkg.driveHoursRequired,
        },
        amountPaid: 0,
      });

      const purchaseLocation = locationId ? await storage.getLocation(locationId) : null;
      const purchase = [
        purchaseItem({ name: pkg.name, priceCents: subtotalCents, packageId: pkg.id, location: purchaseLocation, discountCents, promotionId }),
      ];

      const paymentData: any = {
        tenantId: tenant.id,
        enrollmentId: enrollment.id,
        provider,
        status: "CREATED",
        amountCents: grossAmountCents,
        serviceFeeCents,
        promotionId,
        discountCents,
        currency: "USD",
        idempotencyKey: crypto.randomUUID(),
        metadataJson: {
          tenantId: String(tenant.id),
          enrollmentId: String(enrollment.id),
          packageName: pkg.name,
          purchase,
          ...attributionOf(parsed.data),
          ...promotionMetadata(paymentPromotion([priced]), promoCode),
          subtotalCents: String(subtotalCents),
          serviceFeeCents: String(serviceFeeCents),
          serviceFeeBps: String(settings.serviceFeeBps ?? 0),
          serviceFeeFlatCents: String(settings.serviceFeeFlatCents ?? 0),
          ...(externalSuccessUrl ? { externalSuccessUrl } : {}),
          ...(externalCancelUrl ? { externalCancelUrl } : {}),
        },
      };

      if (provider === "CASH") {
        if (parsed.data.studentSignature) paymentData.studentSignature = parsed.data.studentSignature;
        if (parsed.data.receiverSignature) paymentData.receiverSignature = parsed.data.receiverSignature;
        if (parsed.data.receiverName) paymentData.receiverName = parsed.data.receiverName;
      }

      const payment = await storage.createPayment(paymentData);

      // Card checkouts send nothing yet: until the provider confirms payment
      // this is not an enrollment. The customer confirmation and the owner's
      // PAID notification go out from activation; an abandoned checkout gets a
      // NOT PAID owner notification from the scheduler.
      if (provider === "CASH") {
        await storage.updatePayment(payment.id, { status: "PENDING" });
        fireAndForget(
          () => sendEnrollmentReceived(enrollment, tenant, payment),
          `enrollment_received checkout/start #${enrollment.id}`,
        );
        fireAndForget(
          () => sendAdminEnrollmentNotification(enrollment.id, tenant.id),
          `admin_enrollment_notification (cash due) checkout/start #${enrollment.id}`,
        );
        return res.json({ cashPayment: true, enrollmentId: enrollment.id, paymentId: payment.id, reference: payment.reference, discountCents, promotionId });
      }

      const baseUrl = getRequestBaseUrl(req);
      const refParam = `&ref=${encodeURIComponent(payment.reference ?? "")}`;
      const successUrl = externalSuccessUrl
        ? `${externalSuccessUrl}${externalSuccessUrl.includes("?") ? "&" : "?"}enrollment=${enrollment.id}${refParam}`
        : `${baseUrl}/site/${tenant.slug}/checkout/success?enrollment=${enrollment.id}${refParam}`;
      const cancelUrl = externalCancelUrl || `${baseUrl}/site/${tenant.slug}/enroll?cancelled=true`;

      let redirectUrl: string;

      if (provider !== "PAYPAL") {
        const result = await startCardCheckout(provider, settings, payment, {
          amountCents: grossAmountCents,
          currency: "USD",
          description: describePurchase(purchase, payment.reference),
          reference: payment.reference,
          customerEmail: student.email,
          successUrl,
          cancelUrl,
          metadata: {
            tenantId: String(tenant.id),
            enrollmentId: String(enrollment.id),
            paymentId: String(payment.id),
            reference: payment.reference ?? "",
          },
        });

        await storage.updatePayment(payment.id, {
          providerOrderId: result.providerOrderId,
          status: "PENDING",
        } as any);

        redirectUrl = result.redirectUrl;
      } else {
        const result = await createPayPalOrder({
          clientId: settings.paypalClientId!,
          clientSecret: settings.paypalClientSecret!,
          mode: settings.paypalMode || "sandbox",
          amountCents: grossAmountCents,
          currency: "USD",
          description: describePurchase(purchase, payment.reference, 127),
          returnUrl: `${baseUrl}/api/payments/paypal/return?enrollmentId=${enrollment.id}`,
          cancelUrl,
          metadata: {
            tenantId: String(tenant.id),
            enrollmentId: String(enrollment.id),
            paymentId: String(payment.id),
          },
        });

        await storage.updatePayment(payment.id, {
          providerOrderId: result.orderId,
          status: "PENDING",
        } as any);

        redirectUrl = result.approvalUrl;
      }

      res.json({
        redirectUrl,
        enrollmentId: enrollment.id,
        paymentId: payment.id,
        reference: payment.reference,
        subtotalCents,
        discountCents,
        promotionId,
        serviceFeeCents,
        serviceFeeBps: settings.serviceFeeBps ?? 0,
        serviceFeeFlatCents: settings.serviceFeeFlatCents ?? 0,
        totalCents: grossAmountCents,
      });
    } catch (error) {
      console.error("Checkout start error:", error);
      res.status(500).json({ message: "Failed to start checkout" });
    }
  });

  // ===== PUBLIC CART ROUTES =====

  app.post("/api/public/tenant/:slug/cart", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const cart = await storage.createCart(tenant.id);
      res.json(cart);
    } catch (e) {
      console.error("Create cart error:", e);
      res.status(500).json({ message: "Failed to create cart" });
    }
  });

  // Loads a cart and asserts it belongs to the API key's tenant (when an API
  // key was used). Same-origin requests have no apiKeyTenantId so we accept,
  // but the underlying cart still lives in its own opaque UUID namespace.
  async function loadCartForApiKey(req: Request): Promise<{ ok: true; cart: Cart } | { ok: false; status: number; message: string }> {
    const cart = await storage.getCart(String(req.params.cartId));
    if (!cart) return { ok: false, status: 404, message: "Cart not found" };
    if (req.apiKeyTenantId && cart.tenantId !== req.apiKeyTenantId) {
      return { ok: false, status: 403, message: "Cart does not belong to this school" };
    }
    if ((await getSchoolLock(cart.tenantId)).locked) {
      return { ok: false, status: 403, message: STOREFRONT_LOCK_MESSAGE };
    }
    return { ok: true, cart };
  }

  // FIX-5: re-price an open cart's items with the best matching promotion and
  // save the result on each item, so activation charges what checkout showed.
  // A frozen cart keeps the pricing fixed at checkout.
  async function repriceCart(
    cart: Cart,
    opts: { code?: string | null; locationId?: number | null } = {},
  ) {
    const items = await storage.listCartItems(cart.id);
    const code = normalizePromoCode(opts.code !== undefined ? opts.code : (cart as any).promoCode);
    const cartLocationId = opts.locationId !== undefined ? opts.locationId : ((cart as any).locationId ?? null);
    if (cart.status !== "open") {
      const lines = items.map((i) => ({
        packageId: i.packageId,
        listPriceCents: i.priceCents || 0,
        promotionId: i.promotionId ?? null,
        discountCents: i.discountCents ?? 0,
        netPriceCents: (i.priceCents || 0) - (i.discountCents ?? 0),
        codeApplies: false,
      }));
      return { items, lines, code };
    }
    const lines: Awaited<ReturnType<typeof priceLines>> = [];
    for (const i of items) {
      const [line] = await priceLines(cart.tenantId, [{ packageId: i.packageId, listPriceCents: i.priceCents || 0 }], {
        locationId: i.offering?.locationId ?? cartLocationId,
        code,
      });
      lines.push(line);
      if ((i.promotionId ?? null) !== line.promotionId || (i.discountCents ?? 0) !== line.discountCents) {
        await storage.setCartItemPricing(cart.id, i.id, line.promotionId, line.discountCents);
        i.promotionId = line.promotionId;
        i.discountCents = line.discountCents;
      }
    }
    return { items, lines, code };
  }

  async function cartView(cart: Cart) {
    const { items, lines, code } = await repriceCart(cart);
    const depsMap = await storage.getUpsellDependenciesMap(cart.tenantId);
    const enriched = items.map((i, idx) => ({
      ...i,
      netPriceCents: lines[idx].netPriceCents,
      package: {
        ...i.package,
        requiresCohortSelection: i.package.kind === "COHORT_BASED",
        upsellParentPackageIds: depsMap[i.package.id] ?? [],
        channels: derivePackageChannels(i.package),
      },
    }));
    // subtotalCents is after discounts (equal to the item prices when no
    // promotion applies); discountCents is the total taken off.
    const discountCents = lines.reduce((s, l) => s + l.discountCents, 0);
    const subtotalCents = lines.reduce((s, l) => s + l.netPriceCents, 0);
    return {
      view: { ...cart, promoCode: code, items: enriched, subtotalCents, discountCents, totalCents: subtotalCents },
      codeApplies: lines.some((l) => l.codeApplies),
    };
  }

  app.get("/api/public/cart/:cartId", requireApiKey, async (req, res) => {
    try {
      const r = await loadCartForApiKey(req);
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      res.json((await cartView(r.cart)).view);
    } catch (e) {
      res.status(500).json({ message: "Failed to load cart" });
    }
  });

  // FIX-5: set or clear the cart's promo code. Answers with the re-priced cart.
  app.post("/api/public/cart/:cartId/promo-code", requireApiKey, async (req, res) => {
    try {
      const r = await loadCartForApiKey(req);
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      if (r.cart.status !== "open") {
        return sendCartCheckoutError(res, CartCheckoutErrorCode.CART_NOT_EDITABLE, "Cart is no longer editable");
      }
      const parsed = z.object({ code: z.string().trim().max(40).nullable() }).safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json(cartCheckoutErrorBody(CartCheckoutErrorCode.INVALID_DATA, "Invalid data", { errors: parsed.error.errors }));
      }
      const code = normalizePromoCode(parsed.data.code);
      if (code && !(await promoCodeExists(r.cart.tenantId, code))) {
        return sendCartCheckoutError(res, CartCheckoutErrorCode.PROMO_CODE_INVALID);
      }
      await storage.setCartPromoCode(r.cart.id, code);
      const cart = (await storage.getCart(r.cart.id))!;
      const { view, codeApplies } = await cartView(cart);
      // promoCodeApplies is false while no item in the cart can use the code
      // yet (it stays saved and applies once a matching item is added).
      res.json({ ...view, ...(code ? { promoCodeApplies: codeApplies } : {}) });
    } catch (e) {
      console.error("Set promo code error:", e);
      res.status(500).json({ message: "Failed to apply promo code" });
    }
  });

  // Returns the enrollments created from this cart after activation. Used
  // by the success page to render a multi-item summary with waitlist status.
  app.get("/api/public/cart/:cartId/enrollments", requireApiKey, async (req, res) => {
    try {
      const r = await loadCartForApiKey(req);
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      const enrs = await storage.getEnrollmentsByCart(r.cart.id);
      // Strip sensitive fields; only return what the success page needs.
      const safe = enrs.map((e: any) => ({
        id: e.id,
        firstName: e.firstName,
        lastName: e.lastName,
        status: e.status,
        isWaitlisted: e.isWaitlisted,
        offeringId: e.offeringId,
        priceSnapshotCents: e.priceSnapshotCents,
        discountCents: e.discountCents ?? 0,
        promotionId: e.promotionId ?? null,
        packageSnapshotJson: e.packageSnapshotJson,
      }));
      res.json(safe);
    } catch (e) {
      res.status(500).json({ message: "Failed to load cart enrollments" });
    }
  });

  // Receipt summary endpoint — used by the unified thank-you page to render
  // a printable receipt for both single-enrollment and multi-item cart flows.
  // Returns: cart/enrollment header, line items, totals, payment method and
  // transaction reference, customer (student + parent) snapshot, school info.
  // Same-origin requests skip the API key check (handled by requireApiKey).
  app.get("/api/public/cart/:cartId/receipt", requireApiKey, async (req, res) => {
    try {
      const r = await loadCartForApiKey(req);
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      const cart = r.cart as any;
      const enrs = await storage.getEnrollmentsByCart(cart.id);
      const tenant = await storage.getTenant(cart.tenantId);

      // Find the most relevant payment record for this cart. Prefer SUCCEEDED.
      const cartPayments = await db
        .select()
        .from(payments)
        .where(eq(payments.cartId, cart.id))
        .orderBy(desc(payments.createdAt));
      const paid = cartPayments.find((p: any) => p.status === "SUCCEEDED") || cartPayments[0];

      const customerSnapshot: any = (cart.customerSnapshotJson as any) || {};

      const items = enrs.map((e: any) => ({
        id: e.id,
        firstName: e.firstName,
        lastName: e.lastName,
        status: e.status,
        isWaitlisted: e.isWaitlisted,
        offeringId: e.offeringId,
        priceCents: e.priceSnapshotCents || 0,
        discountCents: e.discountCents ?? 0,
        package: e.packageSnapshotJson || null,
      }));
      const subtotalCents = items.reduce((s: number, it: any) => s + (it.priceCents || 0), 0);
      const discountCents = items.reduce((s: number, it: any) => s + (it.discountCents || 0), 0);

      res.json({
        kind: "cart",
        reference: cart.id,
        createdAt: paid?.completedAt || paid?.createdAt || cart.updatedAt || cart.createdAt,
        items,
        totals: {
          subtotalCents,
          discountCents,
          serviceFeeCents: paid?.serviceFeeCents ?? 0,
          totalCents: paid?.amountCents ?? subtotalCents,
          currency: paid?.currency || "USD",
        },
        payment: paid
          ? {
              provider: paid.provider,
              status: paid.status,
              amountCents: paid.amountCents,
              currency: paid.currency,
              reference: paid.providerPaymentId || paid.providerOrderId || null,
            }
          : null,
        customer: {
          student: {
            firstName: customerSnapshot.firstName || items[0]?.firstName || "",
            lastName: customerSnapshot.lastName || items[0]?.lastName || "",
            email: customerSnapshot.email || "",
            phone: customerSnapshot.phone || "",
            dateOfBirth: customerSnapshot.dateOfBirth || "",
          },
          parent: customerSnapshot.parentName || customerSnapshot.parentEmail || customerSnapshot.parentPhone
            ? {
                name: customerSnapshot.parentName || "",
                email: customerSnapshot.parentEmail || "",
                phone: customerSnapshot.parentPhone || "",
              }
            : null,
        },
        school: tenant
          ? { id: tenant.id, name: tenant.name, slug: tenant.slug, logoUrl: tenant.logoUrl }
          : null,
      });
    } catch (e) {
      res.status(500).json({ message: "Failed to load receipt" });
    }
  });

  app.get("/api/public/enrollments/:id/receipt", requireApiKey, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ message: "Invalid ID" });
      const enrollment = await findEnrollmentDirectly(id);
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      if (!canReadPublicEnrollment(req, enrollment)) {
        return res.status(404).json({ message: "Enrollment not found" });
      }

      const tenant = await storage.getTenant(enrollment.tenantId);
      const paymentsList = await storage.getPaymentsByEnrollment(id, enrollment.tenantId);
      const paid = paymentsList.find((p: any) => p.status === "SUCCEEDED") || paymentsList[0];

      const item = {
        id: enrollment.id,
        firstName: enrollment.firstName,
        lastName: enrollment.lastName,
        status: enrollment.status,
        isWaitlisted: false,
        offeringId: (enrollment as any).offeringId ?? null,
        priceCents: enrollment.priceSnapshotCents || 0,
        discountCents: enrollment.discountCents ?? 0,
        package: enrollment.packageSnapshotJson || null,
      };

      res.json({
        kind: "enrollment",
        reference: String(enrollment.id),
        createdAt: paid?.completedAt || paid?.createdAt || enrollment.activatedAt || (enrollment as any).createdAt,
        items: [item],
        totals: {
          subtotalCents: item.priceCents,
          discountCents: item.discountCents,
          serviceFeeCents: paid?.serviceFeeCents ?? 0,
          totalCents: paid?.amountCents ?? item.priceCents,
          currency: paid?.currency || "USD",
        },
        payment: paid
          ? {
              provider: paid.provider,
              status: paid.status,
              amountCents: paid.amountCents,
              currency: paid.currency,
              reference: paid.providerPaymentId || paid.providerOrderId || null,
            }
          : null,
        customer: {
          student: {
            firstName: enrollment.firstName,
            lastName: enrollment.lastName,
            email: (enrollment as any).email || "",
            phone: (enrollment as any).phone || "",
            dateOfBirth: (enrollment as any).dateOfBirth || "",
          },
          parent: (enrollment as any).parentName || (enrollment as any).parentEmail || (enrollment as any).parentPhone
            ? {
                name: (enrollment as any).parentName || "",
                email: (enrollment as any).parentEmail || "",
                phone: (enrollment as any).parentPhone || "",
              }
            : null,
        },
        school: tenant
          ? { id: tenant.id, name: tenant.name, slug: tenant.slug, logoUrl: tenant.logoUrl }
          : null,
      });
    } catch (e) {
      res.status(500).json({ message: "Failed to load receipt" });
    }
  });

  app.post("/api/public/cart/:cartId/items", requireApiKey, async (req, res) => {
    try {
      const r = await loadCartForApiKey(req);
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      if (r.cart.status !== "open") {
        return sendCartCheckoutError(res, CartCheckoutErrorCode.CART_NOT_EDITABLE, "Cart is no longer editable");
      }

      const schema = z.object({
        packageId: z.number(),
        offeringId: z.number().nullable().optional(),
        locationId: z.number().int().positive().nullable().optional(),
        promoCode: z.string().trim().max(40).optional(),
      });
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json(cartCheckoutErrorBody(
          CartCheckoutErrorCode.INVALID_DATA,
          "Invalid data",
          { errors: parsed.error.errors },
        ));
      }

      const cartLocationId = (r.cart as any).locationId ?? null;
      const requestedLocationId = parsed.data.locationId ?? null;

      // If the body provides a locationId, validate tenant ownership and that
      // it doesn't conflict with a location already pinned on the cart.
      if (requestedLocationId != null) {
        const loc = await storage.getLocation(requestedLocationId);
        if (!loc || loc.tenantId !== r.cart.tenantId) {
          return sendCartCheckoutError(res, CartCheckoutErrorCode.INVALID_LOCATION, "Invalid location");
        }
        if (cartLocationId != null && cartLocationId !== requestedLocationId) {
          return sendCartCheckoutError(
            res,
            CartCheckoutErrorCode.CART_LOCATION_MISMATCH,
            "This cart is already associated with a different location.",
          );
        }
      }

      // Always run the strict location-scope guard. ALL_LOCATIONS packages
      // pass with a null location; SPECIFIC_LOCATIONS packages require a
      // matching allow-listed location, so a buyer cannot bypass the
      // restriction by simply omitting locationId on the add-item request.
      const effectiveLocationId = requestedLocationId ?? cartLocationId;
      const scopeCheck = await storage.assertPackageAllowedAtLocation(
        parsed.data.packageId,
        effectiveLocationId,
      );
      if (!scopeCheck.ok) {
        return sendCartCheckoutError(res, scopeCheck.code, scopeCheck.message);
      }

      const item = await storage.addCartItem(r.cart.id, parsed.data.packageId, parsed.data.offeringId ?? null);

      // Pin the location on the cart so subsequent adds and upsells use the
      // same effective location for filtering/enforcement.
      if (cartLocationId == null && requestedLocationId != null) {
        await storage.setCartLocation(r.cart.id, requestedLocationId);
      }

      // FIX-5: remember a valid promo code and price the new item.
      const addCode = normalizePromoCode(parsed.data.promoCode);
      if (addCode) {
        if (!(await promoCodeExists(r.cart.tenantId, addCode))) {
          return sendCartCheckoutError(res, CartCheckoutErrorCode.PROMO_CODE_INVALID);
        }
        await storage.setCartPromoCode(r.cart.id, addCode);
      }
      const repriced = await repriceCart((await storage.getCart(r.cart.id))!);
      const pricedItem = repriced.items.find((i) => i.id === item.id);
      res.json({
        ...item,
        promotionId: pricedItem?.promotionId ?? null,
        discountCents: pricedItem?.discountCents ?? 0,
      });
    } catch (e: any) {
      if (e instanceof CartCheckoutError) {
        return sendCartCheckoutError(res, e.code, e.message, e.details);
      }
      res.status(400).json(cartCheckoutErrorBody(
        CartCheckoutErrorCode.INVALID_DATA,
        e?.message || "Failed to add item",
      ));
    }
  });

  app.delete("/api/public/cart/:cartId/items/:itemId", requireApiKey, async (req, res) => {
    try {
      const r = await loadCartForApiKey(req);
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      if (r.cart.status !== "open") return res.status(400).json({ message: "Cart is no longer editable" });
      await storage.removeCartItem(r.cart.id, parseInt(req.params.itemId));
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ message: "Failed to remove item" });
    }
  });

  app.delete("/api/public/cart/:cartId/items", requireApiKey, async (req, res) => {
    try {
      const r = await loadCartForApiKey(req);
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      if (r.cart.status !== "open") return res.status(400).json({ message: "Cart is no longer editable" });
      await storage.clearCart(r.cart.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ message: "Failed to clear cart" });
    }
  });

  app.get("/api/public/tenant/:slug/packages/:pkgId/offerings", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const offerings = await storage.listOfferingsForPackage(tenant.id, parseInt(req.params.pkgId), { onlyPublished: true });
      if (tenant.showPendingInterest) {
        const pending = await storage.getPendingInterestByOffering(tenant.id);
        // Cap the displayed value so the indicator stays a soft hint and never
        // leaks an exact, manipulative count.
        const CAP = 9;
        res.json(offerings.map(o => ({
          ...o,
          pendingInterestCount: Math.min(pending[o.id] || 0, CAP),
        })));
        return;
      }
      res.json(offerings);
    } catch (e) {
      res.status(500).json({ message: "Failed to list offerings" });
    }
  });

  app.get("/api/public/tenant/:slug/add-ons", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const rawLoc = req.query.locationId;
      let locationFilter: number | undefined = undefined;
      if (rawLoc !== undefined && rawLoc !== "") {
        const s = String(rawLoc);
        if (!/^\d+$/.test(s)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
        const parsed = parseInt(s, 10);
        if (!Number.isFinite(parsed)) {
          return res.status(400).json({ message: "Invalid locationId" });
        }
        locationFilter = parsed;
      }
      const rawParent = req.query.parentPackageId;
      let parentFilter: number | undefined = undefined;
      if (rawParent !== undefined && rawParent !== "") {
        const s = String(rawParent);
        if (!/^\d+$/.test(s)) {
          return res.status(400).json({ message: "Invalid parentPackageId" });
        }
        parentFilter = parseInt(s, 10);
      }
      const items = await storage.listAddOnPackages(tenant.id, {
        locationId: locationFilter ?? null,
        parentPackageId: parentFilter ?? null,
      });
      const depsMap = await storage.getUpsellDependenciesMap(tenant.id);
      res.json(items.map((p) => ({
        ...p,
        requiresCohortSelection: p.kind === "COHORT_BASED",
        upsellParentPackageIds: depsMap[p.id] ?? [],
        channels: derivePackageChannels(p),
      })));
    } catch (e) {
      res.status(500).json({ message: "Failed to list add-ons" });
    }
  });

  app.get("/api/public/cart/:cartId/upsells", requireApiKey, async (req, res) => {
    try {
      const r = await loadCartForApiKey(req);
      if (!r.ok) return res.status(r.status).json({ message: r.message });
      const upsells = await storage.listCartUpsells(r.cart.id);
      const depsMap = await storage.getUpsellDependenciesMap(r.cart.tenantId);
      res.json(upsells.map((p) => ({
        ...p,
        requiresCohortSelection: p.kind === "COHORT_BASED",
        upsellParentPackageIds: depsMap[p.id] ?? [],
        channels: derivePackageChannels(p),
      })));
    } catch (e) {
      res.status(500).json({ message: "Failed to load upsells" });
    }
  });

  const cartCheckoutSchema = z.object({
    cartId: z.string().min(1).optional(), // populated by /cart-checkout/start; absent on /headless (server builds the cart)
    provider: z.enum(["STRIPE", "PAYPAL", "CASH", "AUTHORIZE_NET"]),
    student: z.object({
      firstName: z.string().min(1),
      lastName: z.string().min(1),
      email: z.string().email(),
      phone: z.string().optional(),
      dateOfBirth: z.string().optional(),
      parentName: z.string().optional(),
      parentEmail: z.string().optional(),
      parentPhone: z.string().optional(),
    }),
    locationId: z.number().nullable().optional(),
    studentSignature: z.string().optional(),
    receiverSignature: z.string().optional(),
    receiverName: z.string().optional(),
    externalSuccessUrl: z.string().url().optional(),
    externalCancelUrl: z.string().url().optional(),
    // Campaign attribution (C6): where the buyer came from, stored on the
    // payment so ad spend can be tied to paid enrollments.
    utm_source: z.string().max(200).optional(),
    utm_medium: z.string().max(200).optional(),
    utm_campaign: z.string().max(200).optional(),
    gclid: z.string().max(500).optional(),
    // FIX-5: optional promotion code.
    promoCode: z.string().trim().max(40).optional(),
  });

  function attributionOf(d: { utm_source?: string; utm_medium?: string; utm_campaign?: string; gclid?: string }) {
    const a = {
      ...(d.utm_source ? { utmSource: d.utm_source } : {}),
      ...(d.utm_medium ? { utmMedium: d.utm_medium } : {}),
      ...(d.utm_campaign ? { utmCampaign: d.utm_campaign } : {}),
      ...(d.gclid ? { gclid: d.gclid } : {}),
    };
    return Object.keys(a).length ? { attribution: a } : {};
  }

  // Shared execution path for cart checkout — used by both the cartId-based
  // route and the headless one-shot route.
  async function executeCartCheckoutStart(req: any, res: any, tenant: any, cart: any, data: z.infer<typeof cartCheckoutSchema>) {
    try {
      const { provider, student, externalSuccessUrl, externalCancelUrl } = data;
      if (cart.status !== "open") return sendCartCheckoutError(res, CartCheckoutErrorCode.CART_ALREADY_PROCESSED, "Cart already processed");

      const items = await storage.listCartItems(cart.id);
      if (items.length === 0) return sendCartCheckoutError(res, CartCheckoutErrorCode.CART_EMPTY, "Cart is empty");

      // Resolve effective location: prefer the explicit body value, otherwise
      // fall back to the location pinned on the cart at add-item time. If both
      // are present they must agree — a buyer cannot silently swap the cart's
      // location at checkout to bypass an add-on restriction.
      const cartPinnedLocationId = (cart as any).locationId ?? null;
      const requestedLocationId = data.locationId ?? null;
      if (
        requestedLocationId != null &&
        cartPinnedLocationId != null &&
        requestedLocationId !== cartPinnedLocationId
      ) {
        return sendCartCheckoutError(
          res,
          CartCheckoutErrorCode.CART_LOCATION_MISMATCH,
          "This cart is already associated with a different location.",
        );
      }
      const locationId = requestedLocationId ?? cartPinnedLocationId;
      if (locationId != null) {
        const loc = await storage.getLocation(locationId);
        if (!loc || loc.tenantId !== tenant.id) {
          return sendCartCheckoutError(res, CartCheckoutErrorCode.INVALID_LOCATION, "Invalid location");
        }
      }

      // Re-validate every cart item against the effective location. SPECIFIC_LOCATIONS
      // packages REQUIRE a non-null, allowed locationId — a buyer cannot bypass
      // the restriction by leaving the cart's location empty at checkout.
      for (const item of items) {
        const scopeCheck = await storage.assertPackageAllowedAtLocation(item.packageId, locationId ?? null);
        if (!scopeCheck.ok) {
          return sendCartCheckoutError(res, scopeCheck.code, scopeCheck.message);
        }
      }

      const settings = await storage.getTenantPaymentSettings(tenant.id);
      if (!settings) return sendCartCheckoutError(res, CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED, "Payment not configured");
      if (provider === "STRIPE" && (!settings.stripeEnabled || !settings.stripeSecretKey)) return sendCartCheckoutError(res, CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED, "Stripe not enabled", { provider: "STRIPE" });
      if (provider === "AUTHORIZE_NET" && !cardProviderReady(settings, "AUTHORIZE_NET")) return sendCartCheckoutError(res, CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED, "Authorize.net not enabled", { provider: "AUTHORIZE_NET" });
      if (provider === "PAYPAL" && (!settings.paypalEnabled || !settings.paypalClientId || !settings.paypalClientSecret)) return sendCartCheckoutError(res, CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED, "PayPal not enabled", { provider: "PAYPAL" });
      if (provider === "CASH" && !settings.cashEnabled) return sendCartCheckoutError(res, CartCheckoutErrorCode.PAYMENT_PROVIDER_NOT_CONFIGURED, "Cash not enabled", { provider: "CASH" });

      // FIX-5: fix each item's promotion now (the cart freezes below). A code
      // on the checkout body wins over the one saved on the cart.
      const checkoutCode = data.promoCode !== undefined ? normalizePromoCode(data.promoCode) : normalizePromoCode((cart as any).promoCode);
      const { lines: pricedLines } = await repriceCart(cart, { code: checkoutCode, locationId: locationId ?? null });
      if (data.promoCode !== undefined) {
        const promoError = await promoCodeError(tenant.id, checkoutCode, pricedLines);
        if (promoError) return sendCartCheckoutError(res, promoError);
        await storage.setCartPromoCode(cart.id, checkoutCode);
      }
      const promoUsed = paymentPromotion(pricedLines);
      const discountCents = promoUsed.discountCents;
      const subtotalCents = pricedLines.reduce((s, l) => s + l.netPriceCents, 0);

      // Service fee surcharge — only added on STRIPE / PAYPAL when the tenant
      // has configured a non-zero rate. CASH never carries the fee. The
      // payment row stores the gross (`amountCents`) plus the fee component
      // (`serviceFeeCents`) so receipts and refunds can split it back out.
      const serviceFeeCents = computeServiceFeeCents(
        subtotalCents,
        settings.serviceFeeBps ?? 0,
        provider,
        settings.serviceFeeFlatCents ?? 0,
      );
      const totalCents = subtotalCents + serviceFeeCents;

      // Persist student/customer details on the cart so activation can create
      // enrollments at capture time atomically with offering bookings. We do
      // NOT create enrollments here — abandoned/failed checkouts must not
      // leave orphan pending_payment enrollments behind.
      await storage.setCartCustomer(cart.id, student, locationId || null);

      // Snapshot what was bought, including each class and its date, so the
      // payment still says which class it was for if activation never runs.
      const purchaseLocations = new Map<number, Awaited<ReturnType<typeof storage.getLocation>>>();
      for (const id of new Set(items.map((i) => i.offering?.locationId ?? locationId).filter((x): x is number => x != null))) {
        purchaseLocations.set(id, await storage.getLocation(id));
      }
      const purchase = items.map((i, idx) =>
        purchaseItem({
          name: i.package.name,
          priceCents: pricedLines[idx].netPriceCents,
          discountCents: pricedLines[idx].discountCents,
          promotionId: pricedLines[idx].promotionId,
          packageId: i.packageId,
          offering: i.offering,
          location: purchaseLocations.get((i.offering?.locationId ?? locationId) as number) ?? null,
        }),
      );

      const paymentData: InsertPayment = {
        tenantId: tenant.id,
        enrollmentId: null,
        cartId: cart.id,
        provider,
        status: "CREATED",
        amountCents: totalCents,
        serviceFeeCents,
        promotionId: promoUsed.promotionId,
        discountCents,
        currency: "USD",
        idempotencyKey: crypto.randomUUID(),
        metadataJson: {
          tenantId: String(tenant.id),
          cartId: cart.id,
          itemCount: String(items.length),
          purchase,
          ...attributionOf(data),
          ...promotionMetadata(promoUsed, checkoutCode),
          subtotalCents: String(subtotalCents),
          serviceFeeCents: String(serviceFeeCents),
          serviceFeeBps: String(settings.serviceFeeBps ?? 0),
          serviceFeeFlatCents: String(settings.serviceFeeFlatCents ?? 0),
        },
      };
      if (provider === "CASH") {
        if (data.studentSignature) paymentData.studentSignature = data.studentSignature;
        if (data.receiverSignature) paymentData.receiverSignature = data.receiverSignature;
        if (data.receiverName) paymentData.receiverName = data.receiverName;
      }

      // Embed external redirect URLs on the payment metadata up-front so the
      // payment record is created in one shot and the cart is only frozen
      // after the provider session/order is successfully created.
      if (externalSuccessUrl || externalCancelUrl) {
        paymentData.metadataJson = {
          ...(paymentData.metadataJson as Record<string, string>),
          ...(externalSuccessUrl ? { externalSuccessUrl } : {}),
          ...(externalCancelUrl ? { externalCancelUrl } : {}),
        };
      }

      const payment = await storage.createPayment(paymentData);

      // CASH path: nothing external to fail, safe to freeze cart immediately.
      if (provider === "CASH") {
        await storage.updatePayment(payment.id, { status: "PENDING" });
        await storage.setCartStatus(cart.id, "checkout_pending");
        // Re-fetch the cart so customerSnapshotJson (written by setCartCustomer
        // above) is available to the email function — the in-memory `cart`
        // reference is stale and still has a null customerSnapshotJson.
        const cartForEmail = await storage.getCart(cart.id) ?? cart;
        // Send enrollment-received only after the cart is committed to the
        // checkout_pending state (no provider step to fail for cash).
        fireAndForget(
          () => sendEnrollmentReceivedForCart(tenant, cartForEmail, items, payment),
          `enrollment_received cart-checkout-cash cart=${cart.id}`,
        );
        fireAndForget(
          () => sendCheckoutOwnerNotification(payment.id, "cash_due"),
          `owner cash_due cart=${cart.id}`,
        );
        return res.json({ cashPayment: true, cartId: cart.id, paymentId: payment.id, reference: payment.reference, discountCents, promotionId: promoUsed.promotionId });
      }

      const baseUrl = getRequestBaseUrl(req);
      const internalSuccess = `${baseUrl}/site/${tenant.slug}/checkout/success?cart=${cart.id}`;
      const internalCancel = `${baseUrl}/site/${tenant.slug}/cart`;
      const successUrl = `${externalSuccessUrl
        ? `${externalSuccessUrl}${externalSuccessUrl.includes("?") ? "&" : "?"}cart=${cart.id}`
        : internalSuccess}&ref=${encodeURIComponent(payment.reference ?? "")}`;
      const cancelUrl = externalCancelUrl || internalCancel;

      // Try the provider session/order BEFORE freezing the cart, so a
      // provider error leaves the cart editable for retry instead of stuck
      // in checkout_pending.
      let redirectUrl: string;
      try {
        if (provider !== "PAYPAL") {
          const result = await startCardCheckout(provider, settings, payment, {
            amountCents: totalCents,
            currency: "USD",
            description: describePurchase(purchase, payment.reference),
            reference: payment.reference,
            customerEmail: student.email,
            successUrl, cancelUrl,
            metadata: {
              tenantId: String(tenant.id),
              cartId: cart.id,
              paymentId: String(payment.id),
              reference: payment.reference ?? "",
              offeringIds: items.map((i) => i.offeringId).filter(Boolean).join(","),
            },
          });
          await storage.updatePayment(payment.id, { providerOrderId: result.providerOrderId, status: "PENDING" });
          redirectUrl = result.redirectUrl;
        } else {
          const result = await createPayPalOrder({
            clientId: settings.paypalClientId!,
            clientSecret: settings.paypalClientSecret!,
            mode: settings.paypalMode || "sandbox",
            amountCents: totalCents,
            currency: "USD",
            description: describePurchase(purchase, payment.reference, 127),
            returnUrl: `${baseUrl}/api/payments/paypal/return?cartId=${cart.id}&paymentId=${payment.id}`,
            cancelUrl,
            metadata: { tenantId: String(tenant.id), cartId: cart.id, paymentId: String(payment.id) },
          });
          await storage.updatePayment(payment.id, { providerOrderId: result.orderId, status: "PENDING" });
          redirectUrl = result.approvalUrl;
        }
      } catch (providerErr) {
        // Mark the payment FAILED so it can't be reused; cart stays open
        // and the buyer can retry without manual unfreeze.
        await storage.updatePayment(payment.id, { status: "FAILED" }).catch(() => {});
        throw providerErr;
      }

      // Provider session created: now safe to freeze the cart.
      await storage.setCartStatus(cart.id, "checkout_pending");

      // No enrollment-received email is sent for Stripe/PayPal cart checkouts.
      // The payment has not been captured yet; the only student email is the
      // "Payment Received" receipt sent once activateCart() runs after capture.
      // The CASH path does send one at this stage (see above).

      res.json({
        redirectUrl,
        cartId: cart.id,
        paymentId: payment.id,
        reference: payment.reference,
        subtotalCents,
        discountCents,
        promotionId: promoUsed.promotionId,
        serviceFeeCents,
        serviceFeeBps: settings.serviceFeeBps ?? 0,
        serviceFeeFlatCents: settings.serviceFeeFlatCents ?? 0,
        totalCents,
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Failed to start cart checkout";
      console.error("Cart checkout start error:", e);
      res.status(500).json({ message: msg });
    }
  }

  app.post("/api/public/tenant/:slug/cart-checkout/start", requireApiKey, async (req, res) => {
    const tenant = await storage.getTenantBySlug(req.params.slug);
    if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });

    const parsed = cartCheckoutSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(cartCheckoutErrorBody(
      CartCheckoutErrorCode.INVALID_DATA,
      "Invalid data",
      { errors: parsed.error.errors },
    ));

    const cartId = req.body.cartId as string;
    if (!cartId) return sendCartCheckoutError(res, CartCheckoutErrorCode.CART_ID_REQUIRED, "cartId required");
    const cart = await storage.getCart(cartId);
    if (!cart || cart.tenantId !== tenant.id) return res.status(404).json({ message: "Cart not found" });
    if (req.apiKeyTenantId && req.apiKeyTenantId !== cart.tenantId) {
      return res.status(403).json({ message: "Cart does not belong to this school" });
    }
    return executeCartCheckoutStart(req, res, tenant, cart, parsed.data);
  });

  // Headless one-shot cart checkout: build the cart server-side from a
  // payload of {packageId, offeringId?} lines and start a single payment in
  // a single API call. Designed for embedded/external sites.
  const headlessCartCheckoutSchema = cartCheckoutSchema.extend({
    items: z.array(z.object({
      packageId: z.number(),
      offeringId: z.number().nullable().optional(),
    })).min(1),
  });

  app.post("/api/public/tenant/:slug/cart-checkout/headless", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });

      const parsed = headlessCartCheckoutSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json(cartCheckoutErrorBody(
        CartCheckoutErrorCode.INVALID_DATA,
        "Invalid data",
        { errors: parsed.error.errors },
      ));

      const cart = await storage.createCart(tenant.id);
      try {
        for (const it of parsed.data.items) {
          await storage.addCartItem(cart.id, it.packageId, it.offeringId ?? null);
        }
      } catch (e: any) {
        if (e instanceof CartCheckoutError) {
          return sendCartCheckoutError(res, e.code, e.message, e.details);
        }
        return res.status(400).json(cartCheckoutErrorBody(
          CartCheckoutErrorCode.INVALID_DATA,
          e?.message || "Failed to build cart",
        ));
      }

      const { items: _ignored, ...checkoutData } = parsed.data;
      return executeCartCheckoutStart(req, res, tenant, cart, checkoutData);
    } catch (e: any) {
      console.error("Headless cart checkout error:", e);
      res.status(500).json({ message: e?.message || "Failed to start headless cart checkout" });
    }
  });

  // Admin: promote a waitlist entry by the enrollment that owns it. This is
  // unambiguous (tied to a specific enrollment row) — preferred over the
  // by-email lookup which could be ambiguous if duplicates exist.
  app.post("/api/tenants/:tenantId/enrollments/:enrollmentId/promote-waitlist", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.enrollmentId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const enr = await storage.getEnrollmentById(enrollmentId, tenantId);
      if (!enr) return res.status(404).json({ message: "Enrollment not found" });
      if (!enr.isWaitlisted || !enr.offeringId) return res.status(400).json({ message: "Enrollment is not waitlisted" });
      // Prefer the deterministic enrollmentId linkage; fall back to email
      // for legacy waitlist rows created before that column existed.
      const wl = await storage.getOfferingWaitlist(enr.offeringId, tenantId);
      const entry = wl.find((w: any) => w.enrollmentId === enr.id) || wl.find((w: any) => w.email === enr.email);
      if (!entry) return res.status(404).json({ message: "Waitlist entry not found" });
      const result = await storage.promoteWaitlistEntry(entry.id, tenantId);
      if (!result.ok) return res.status(400).json({ message: result.reason });
      res.json(result);
    } catch (e) {
      console.error("Promote waitlist by enrollment error:", e);
      res.status(500).json({ message: "Failed to promote" });
    }
  });

  // Admin: promote a waitlist entry into a confirmed booking
  app.post("/api/tenants/:tenantId/offering-waitlist/:id/promote", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const result = await storage.promoteWaitlistEntry(parseInt(req.params.id), tenantId);
      if (!result.ok) return res.status(400).json({ message: result.reason });
      res.json(result);
    } catch (e) {
      console.error("Promote waitlist error:", e);
      res.status(500).json({ message: "Failed to promote" });
    }
  });

  // ===== ONLINE COURSE CHECKOUT =====

  const onlineCourseCheckoutSchema = z.object({
    provider: z.enum(["STRIPE", "PAYPAL", "CASH", "AUTHORIZE_NET"]),
    onlineCourseId: z.number(),
    locationId: z.number().int().positive().optional(),
    student: z.object({
      firstName: z.string().min(1),
      lastName: z.string().min(1),
      email: z.string().email(),
      phone: z.string().optional(),
    }),
    externalSuccessUrl: z.string().url().optional(),
    externalCancelUrl: z.string().url().optional(),
    // Campaign attribution (C6): where the buyer came from, stored on the
    // payment so ad spend can be tied to paid enrollments.
    utm_source: z.string().max(200).optional(),
    utm_medium: z.string().max(200).optional(),
    utm_campaign: z.string().max(200).optional(),
    gclid: z.string().max(500).optional(),
  });

  app.post("/api/public/tenant/:slug/online-course-checkout/start", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) {
        return res.status(404).json({ message: "School not found" });
      }

      const parsed = onlineCourseCheckoutSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }

      const { provider, onlineCourseId, student, externalSuccessUrl, externalCancelUrl, locationId } = parsed.data;

      const course = await storage.getOnlineCourse(onlineCourseId);
      if (!course || course.tenantId !== tenant.id || !course.active) {
        return res.status(400).json({ message: "Invalid online course" });
      }

      // Validate that, if provided, the location belongs to this tenant.
      let resolvedLocationId: number | null = null;
      if (locationId != null) {
        const loc = await storage.getLocation(locationId);
        if (!loc || loc.tenantId !== tenant.id) {
          return res.status(400).json({ message: "Invalid location" });
        }
        resolvedLocationId = locationId;
      }

      // Enforce location-scope guard for SPECIFIC_LOCATIONS courses.
      const guard = await storage.assertOnlineCourseAllowedAtLocation(course.id, resolvedLocationId);
      if (!guard.ok) {
        return res.status(400).json({ message: guard.message });
      }

      const settings = await storage.getTenantPaymentSettings(tenant.id);
      if (!settings) {
        return res.status(400).json({ message: "Payment not configured for this school" });
      }

      if (provider === "STRIPE" && (!settings.stripeEnabled || !settings.stripeSecretKey)) {
        return res.status(400).json({ message: "Stripe is not enabled for this school" });
      }
      if (provider === "AUTHORIZE_NET" && !cardProviderReady(settings, "AUTHORIZE_NET")) {
        return res.status(400).json({ message: "Card payments (Authorize.net) are not enabled for this school" });
      }
      if (provider === "PAYPAL" && (!settings.paypalEnabled || !settings.paypalClientId || !settings.paypalClientSecret)) {
        return res.status(400).json({ message: "PayPal is not enabled for this school" });
      }
      if (provider === "CASH" && !settings.cashEnabled) {
        return res.status(400).json({ message: "Cash payments are not enabled for this school" });
      }

      // Service fee surcharge — STRIPE / PAYPAL only, when the tenant has set
      // a non-zero rate. CASH never carries the fee. Subtotal stays on the
      // enrollment; the gross paid amount lives on the payment row.
      const subtotalCents = course.price;
      const serviceFeeCents = computeServiceFeeCents(
        subtotalCents,
        settings.serviceFeeBps ?? 0,
        provider,
        settings.serviceFeeFlatCents ?? 0,
      );
      const grossAmountCents = subtotalCents + serviceFeeCents;

      const enrollment = await storage.createEnrollment({
        tenantId: tenant.id,
        packageId: null,
        onlineCourseId: course.id,
        locationId: resolvedLocationId,
        firstName: student.firstName,
        lastName: student.lastName,
        email: student.email,
        phone: student.phone || null,
        status: "pending_payment",
        priceSnapshotCents: subtotalCents,
        currencySnapshot: "USD",
        packageSnapshotJson: {
          name: course.name,
          price: subtotalCents,
          onlineCourseId: course.id,
          providerName: course.providerName,
          providerUrl: course.providerUrl,
          isOnlineCourse: true,
        },
        amountPaid: 0,
        notes: `Online Course: ${course.name}${course.providerName ? ` (${course.providerName})` : ""}`,
      });

      const coursePurchase = [purchaseItem({ name: course.name, priceCents: subtotalCents, onlineCourseId: course.id })];

      const paymentData: any = {
        tenantId: tenant.id,
        enrollmentId: enrollment.id,
        provider,
        status: "CREATED",
        amountCents: grossAmountCents,
        serviceFeeCents,
        currency: "USD",
        idempotencyKey: crypto.randomUUID(),
        metadataJson: {
          tenantId: String(tenant.id),
          enrollmentId: String(enrollment.id),
          onlineCourseId: String(course.id),
          onlineCourseName: course.name,
          isOnlineCourse: "true",
          purchase: coursePurchase,
          ...attributionOf(parsed.data),
          subtotalCents: String(subtotalCents),
          serviceFeeCents: String(serviceFeeCents),
          serviceFeeBps: String(settings.serviceFeeBps ?? 0),
          serviceFeeFlatCents: String(settings.serviceFeeFlatCents ?? 0),
          ...(externalSuccessUrl ? { externalSuccessUrl } : {}),
          ...(externalCancelUrl ? { externalCancelUrl } : {}),
        },
      };

      const payment = await storage.createPayment(paymentData);

      // As in checkout/start: card checkouts send nothing until paid.
      if (provider === "CASH") {
        await storage.updatePayment(payment.id, { status: "PENDING" } as any);
        fireAndForget(
          () => sendEnrollmentReceived(enrollment, tenant, payment),
          `enrollment_received online-course #${enrollment.id}`,
        );
        fireAndForget(
          () => sendAdminEnrollmentNotification(enrollment.id, tenant.id),
          `admin_enrollment_notification (cash due) online-course #${enrollment.id}`,
        );
        return res.json({ cashPayment: true, enrollmentId: enrollment.id, paymentId: payment.id, reference: payment.reference });
      }

      const baseUrl = getRequestBaseUrl(req);
      const refParam = `&ref=${encodeURIComponent(payment.reference ?? "")}`;
      const successUrl = externalSuccessUrl
        ? `${externalSuccessUrl}${externalSuccessUrl.includes("?") ? "&" : "?"}enrollment=${enrollment.id}${refParam}`
        : `${baseUrl}/site/${tenant.slug}/checkout/success?enrollment=${enrollment.id}${refParam}`;
      const cancelUrl = externalCancelUrl || `${baseUrl}/site/${tenant.slug}/enroll?cancelled=true`;

      let redirectUrl: string;

      try {
        if (provider !== "PAYPAL") {
          const result = await startCardCheckout(provider, settings, payment, {
            amountCents: grossAmountCents,
            currency: "USD",
            description: describePurchase(coursePurchase, payment.reference),
            reference: payment.reference,
            customerEmail: student.email,
            successUrl,
            cancelUrl,
            metadata: {
              tenantId: String(tenant.id),
              enrollmentId: String(enrollment.id),
              paymentId: String(payment.id),
              onlineCourseId: String(course.id),
              reference: payment.reference ?? "",
            },
          });

          await storage.updatePayment(payment.id, {
            providerOrderId: result.providerOrderId,
            status: "PENDING",
          } as any);

          redirectUrl = result.redirectUrl;
        } else {
          const result = await createPayPalOrder({
            clientId: settings.paypalClientId!,
            clientSecret: settings.paypalClientSecret!,
            mode: settings.paypalMode || "sandbox",
            amountCents: grossAmountCents,
            currency: "USD",
            description: describePurchase(coursePurchase, payment.reference, 127),
            returnUrl: `${baseUrl}/api/payments/paypal/return?enrollmentId=${enrollment.id}`,
            cancelUrl,
            metadata: {
              tenantId: String(tenant.id),
              enrollmentId: String(enrollment.id),
              paymentId: String(payment.id),
              onlineCourseId: String(course.id),
            },
          });

          await storage.updatePayment(payment.id, {
            providerOrderId: result.orderId,
            status: "PENDING",
          } as any);

          redirectUrl = result.approvalUrl;
        }
      } catch (providerError) {
        console.error(
          `Online course checkout: ${provider} provider call failed for enrollment #${enrollment.id}:`,
          providerError,
        );
        // Best-effort cleanup so the school's dashboard doesn't accumulate
        // orphan pending_payment enrollments and CREATED payment rows when
        // Stripe/PayPal are down. Both updates are wrapped so a secondary
        // DB hiccup can't mask the original provider failure.
        try {
          await storage.updatePayment(payment.id, { status: "FAILED" } as any);
        } catch (cleanupErr) {
          console.error(
            `Online course checkout: failed to mark payment #${payment.id} as FAILED after provider error:`,
            cleanupErr,
          );
        }
        try {
          await storage.updateEnrollment(enrollment.id, tenant.id, { status: "cancelled" } as any);
        } catch (cleanupErr) {
          console.error(
            `Online course checkout: failed to mark enrollment #${enrollment.id} as cancelled after provider error:`,
            cleanupErr,
          );
        }
        return res.status(502).json({
          message: "Payment provider is currently unavailable. Please try again in a moment.",
          provider,
        });
      }

      res.json({ redirectUrl, enrollmentId: enrollment.id, paymentId: payment.id, reference: payment.reference });
    } catch (error) {
      console.error("Online course checkout start error:", error);
      res.status(500).json({ message: "Failed to start online course checkout" });
    }
  });

  // ===== STRIPE WEBHOOK =====

  app.post("/api/webhooks/stripe", handleStripeWebhook);

  // Authorize.net: the hosted payment page needs a form POST carrying a token,
  // so checkout's redirectUrl points here and this page submits it.
  app.get("/pay/:reference", renderAuthnetPayPage);
  app.get("/pay/:reference/return", redirectAuthnetReturn);
  app.get("/pay/:reference/cancel", redirectAuthnetReturn);
  app.post("/api/webhooks/authorizenet", handleAuthnetWebhook);

  // ===== PAYPAL CAPTURE =====

  app.get("/api/payments/paypal/return", async (req, res) => {
    try {
      const { enrollmentId, token, cartId, paymentId } = req.query as Record<string, string | undefined>;
      const eId = enrollmentId ? parseInt(enrollmentId) : 0;
      const pId = paymentId ? parseInt(paymentId) : 0;

      let payment: any = null;
      if (pId) {
        payment = await storage.getPayment(pId);
        if (payment && (payment.provider !== "PAYPAL" || payment.status !== "PENDING")) {
          payment = null;
        }
      }
      if (!payment && token) {
        const byOrder = await storage.getPaymentByProviderOrderId("PAYPAL", String(token));
        if (byOrder && byOrder.status === "PENDING") {
          payment = byOrder;
        }
      }
      if (!payment && eId) {
        const eRow = await findEnrollmentDirectly(eId);
        const paymentsList = eRow ? await storage.getPaymentsByEnrollment(eId, eRow.tenantId) : [];
        payment = paymentsList.find((p) => p.provider === "PAYPAL" && p.status === "PENDING") || null;
      }

      if (!payment) {
        if (cartId) {
          const cart = await storage.getCart(String(cartId));
          if (cart) {
            const tenant = await storage.getTenant(cart.tenantId);
            return res.redirect(`/site/${tenant?.slug}/checkout/success?cart=${cartId}`);
          }
        }
        if (eId) {
          const enrollment = await findEnrollmentDirectly(eId);
          if (enrollment) {
            const tenant = await storage.getTenant(enrollment.tenantId);
            return res.redirect(`/site/${tenant?.slug}/checkout/success?enrollment=${eId}`);
          }
        }
        return res.redirect("/");
      }

      const tenantSettings = await storage.getTenantPaymentSettings(payment.tenantId);
      if (!tenantSettings?.paypalClientId || !tenantSettings?.paypalClientSecret) {
        return res.status(400).json({ message: "PayPal not configured" });
      }

      const orderId = payment.providerOrderId || (token as string);
      const captureResult = await capturePayPalOrder(
        tenantSettings.paypalClientId,
        tenantSettings.paypalClientSecret,
        tenantSettings.paypalMode || "sandbox",
        orderId
      );

      if (!captureResult.ok) {
        console.error("PayPal capture failed:", captureResult.error);
        const tenant = await storage.getTenant(payment.tenantId);
        return res.redirect(`/site/${tenant?.slug}/enroll?error=payment_failed`);
      }

      if (captureResult.amountCents && captureResult.amountCents !== payment.amountCents) {
        console.error("PayPal amount mismatch:", captureResult.amountCents, "vs", payment.amountCents);
      }

      await storage.updatePayment(payment.id, {
        status: "COMPLETED",
        providerPaymentId: captureResult.captureId || null,
        rawProviderJson: captureResult.raw,
        completedAt: new Date(),
      } as any);

      if (payment.cartId) {
        const r = await activateCart(payment.id);
        if (!r.ok) console.error("Cart activation errors:", r.errors);
      } else {
        const result = await activateEnrollment(eId, payment.id);
        if (!result.ok) console.error("Enrollment activation failed:", result.error);
      }

      const meta = payment.metadataJson as any;
      const tenant = await storage.getTenant(payment.tenantId);
      // The checkout reference lets a key-less thank-you page read its own receipt.
      const payRef = payment.reference ? `&ref=${encodeURIComponent(payment.reference)}` : "";
      if (payment.cartId) {
        if (meta?.externalSuccessUrl) {
          const extUrl = meta.externalSuccessUrl;
          res.redirect(`${extUrl}${extUrl.includes("?") ? "&" : "?"}cart=${payment.cartId}`);
        } else {
          res.redirect(`/site/${tenant?.slug}/checkout/success?cart=${payment.cartId}`);
        }
      } else if (meta?.externalSuccessUrl) {
        const extUrl = meta.externalSuccessUrl;
        res.redirect(`${extUrl}${extUrl.includes("?") ? "&" : "?"}enrollment=${eId}${payRef}`);
      } else {
        res.redirect(`/site/${tenant?.slug}/checkout/success?enrollment=${eId}${payRef}`);
      }
    } catch (error) {
      console.error("PayPal return error:", error);
      res.redirect("/");
    }
  });

  app.post("/api/payments/paypal/capture", async (req, res) => {
    try {
      const { orderId } = req.body;
      if (!orderId) {
        return res.status(400).json({ message: "orderId required" });
      }

      const payment = await storage.getPaymentByProviderOrderId("PAYPAL", orderId);
      if (!payment) {
        return res.status(404).json({ message: "Payment not found" });
      }

      if (payment.status === "COMPLETED") {
        return res.json({ ok: true, enrollmentId: payment.enrollmentId, status: "ACTIVE", alreadyProcessed: true });
      }

      const tenantSettings = await storage.getTenantPaymentSettings(payment.tenantId);
      if (!tenantSettings?.paypalClientId || !tenantSettings?.paypalClientSecret) {
        return res.status(400).json({ message: "PayPal not configured" });
      }

      const captureResult = await capturePayPalOrder(
        tenantSettings.paypalClientId,
        tenantSettings.paypalClientSecret,
        tenantSettings.paypalMode || "sandbox",
        orderId
      );

      if (!captureResult.ok) {
        return res.status(400).json({ message: captureResult.error || "Capture failed" });
      }

      await storage.updatePayment(payment.id, {
        status: "COMPLETED",
        providerPaymentId: captureResult.captureId || null,
        rawProviderJson: captureResult.raw,
        completedAt: new Date(),
      } as any);

      if (payment.cartId) {
        const r = await activateCart(payment.id);
        return res.json({ ok: r.ok, cartId: payment.cartId, enrollmentIds: r.enrollmentIds, errors: r.errors });
      }
      const result = await activateEnrollment(payment.enrollmentId!, payment.id);
      res.json({ ok: true, enrollmentId: payment.enrollmentId, status: result.ok ? "ACTIVE" : "ERROR" });
    } catch (error) {
      console.error("PayPal capture error:", error);
      res.status(500).json({ message: "Capture failed" });
    }
  });

  // ===== ENROLLMENT STATUS (PUBLIC) =====

  app.get("/api/public/enrollments/:id/status", requireApiKey, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ message: "Invalid ID" });

      const enrollment = await findEnrollmentDirectly(id);
      if (!enrollment) {
        return res.status(404).json({ message: "Enrollment not found" });
      }
      if (!canReadPublicEnrollment(req, enrollment)) {
        return res.status(404).json({ message: "Enrollment not found" });
      }

      const paymentsList = await storage.getPaymentsByEnrollment(id, enrollment.tenantId);
      const latestPayment = paymentsList[0];

      res.json({
        id: enrollment.id,
        reference: enrollment.reference,
        status: enrollment.status,
        firstName: enrollment.firstName,
        lastName: enrollment.lastName,
        packageSnapshot: enrollment.packageSnapshotJson,
        priceSnapshotCents: enrollment.priceSnapshotCents,
        activatedAt: enrollment.activatedAt,
        payment: latestPayment ? {
          provider: latestPayment.provider,
          status: latestPayment.status,
          amountCents: latestPayment.amountCents,
          currency: latestPayment.currency,
        } : null,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch enrollment status" });
    }
  });

  // MNY-1: the Money hub. Collected, refunded and owed for a date range
  // (default: this calendar month), by location and by program.
  app.get("/api/tenants/:tenantId/money", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const scope = await scopeFor(req, tenantId);
      const pick = req.query.locationId ? parseInt(String(req.query.locationId)) : NaN;
      let allowed = scope;
      if (Number.isInteger(pick)) {
        if (!inScope(scope, pick)) return res.status(403).json({ message: "That location is outside your access" });
        allowed = new Set([pick]);
      }
      const now = new Date();
      const parse = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T00:00:00Z`) : null);
      const from = parse(req.query.from) ?? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
      const toDay = parse(req.query.to);
      const to = toDay ? new Date(+toDay + 86400_000) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      if (!(from < to)) return res.status(400).json({ message: "The start date must be before the end date" });
      res.json(await moneySummary(tenantId, allowed, from, to));
    } catch (error) {
      console.error("Failed to build money summary:", error);
      res.status(500).json({ message: "Failed to load money summary" });
    }
  });

  // ===== ADMIN PAYMENTS ROUTES =====

  // A payment's location is its enrollment's (or its cart's first enrollment's).
  async function paymentLocationLookup(tenantId: number): Promise<(p: { enrollmentId: number | null; cartId: string | null }) => number | null | undefined> {
    const enrs = await storage.getEnrollments(tenantId, {});
    const byId = new Map(enrs.map(e => [e.id, e.locationId]));
    const byCart = new Map<string, number | null>();
    for (const e of enrs) if (e.cartId && !byCart.has(e.cartId)) byCart.set(e.cartId, e.locationId);
    return (p) => (p.enrollmentId ? byId.get(p.enrollmentId) : p.cartId ? byCart.get(p.cartId) : null);
  }

  app.get("/api/tenants/:tenantId/payments", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      // include=context adds the customer, items (class + date) and the
      // enrollment, for the admin Payments page.
      const scope = await scopeFor(req, tenantId);
      if (req.query.include === "context") {
        const withContext: any[] = await storage.listPaymentsWithContext(tenantId);
        // FEE-1: a fee payment names its enrollment in metadata only.
        for (const p of withContext) {
          const kind = (p.metadataJson as any)?.kind;
          const id = Number(kind === "charges" || kind === "add_on" ? (p.metadataJson as any).enrollmentId : NaN);
          if (!p.enrollment && Number.isInteger(id)) p.enrollment = (await storage.getEnrollmentById(id, tenantId)) ?? null;
        }
        return res.json(filterToScope(scope, withContext, p => p.enrollment?.locationId));
      }
      const filters: any = {};
      if (req.query.status) filters.status = req.query.status;
      if (req.query.provider) filters.provider = req.query.provider;
      let paymentsList = await storage.getPaymentsByTenant(tenantId, filters);
      if (scope) paymentsList = filterToScope(scope, paymentsList, await paymentLocationLookup(tenantId));
      res.json(paymentsList);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch payments" });
    }
  });

  app.get("/api/tenants/:tenantId/enrollments/:id/payments", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const paymentsList = await storage.getPaymentsByEnrollment(enrollmentId, tenantId);
      res.json(paymentsList);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch payments" });
    }
  });

  // Returns the full purchase record for one enrollment: the enrollment row,
  // the package + location at purchase time, the originating cart's customer
  // snapshot (when applicable), the linked online course (when applicable),
  // and the list of payment attempts. Used by the admin "Purchase details"
  // panel to render every field the buyer submitted at checkout in one view.
  app.get("/api/tenants/:tenantId/enrollments/:id/details", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });

      const [pkg, location, paymentsList, onlineCourse, cart] = await Promise.all([
        enrollment.packageId ? storage.getPackage(enrollment.packageId) : Promise.resolve(undefined),
        enrollment.locationId ? storage.getLocation(enrollment.locationId) : Promise.resolve(undefined),
        storage.getPaymentsByEnrollment(enrollmentId, tenantId),
        enrollment.onlineCourseId ? storage.getOnlineCourse(enrollment.onlineCourseId) : Promise.resolve(undefined),
        enrollment.cartId ? storage.getCart(enrollment.cartId) : Promise.resolve(undefined),
      ]);

      // Cart purchases keep their payment on the cart, not the enrollment.
      const ctx = await loadEnrollmentContext(enrollmentId, tenantId);
      const allPayments = ctx?.payments.length ? ctx.payments : paymentsList;
      const emails = await storage.listEmailsForEnrollment(tenantId, enrollmentId, allPayments.map((p) => p.id));

      res.json({
        enrollment,
        reference: ctx?.reference ?? enrollment.reference ?? null,
        package: pkg ?? null,
        location: location ?? ctx?.location ?? null,
        onlineCourse: onlineCourse ?? null,
        cartCustomerSnapshot: cart?.customerSnapshotJson ?? null,
        cartId: enrollment.cartId ?? null,
        payments: allPayments,
        offering: ctx?.offering
          ? { id: ctx.offering.id, name: ctx.offering.name, startsAt: ctx.offering.startsAt, endsAt: ctx.offering.endsAt }
          : null,
        classDates: ctx ? classDateLines(ctx) : [],
        emails: emails.map((e) => ({
          id: e.id,
          kind: e.kind,
          recipientEmail: e.recipientEmail,
          subject: e.subject,
          status: e.status,
          errorMsg: e.errorMsg,
          deliveryStatus: e.deliveryStatus,
          deliveryUpdatedAt: e.deliveryUpdatedAt,
          providerMessageId: e.providerMessageId,
          sentAt: e.sentAt,
          createdAt: e.createdAt,
        })),
      });
    } catch (error) {
      console.error("Failed to fetch enrollment details:", error);
      res.status(500).json({ message: "Failed to fetch enrollment details" });
    }
  });

  // Resend the customer's confirmation or the owner's notification for one
  // enrollment (e.g. "I never got the email"). Clears the matching "sent"
  // marker and sends again now; the result shows up in the email history.
  app.post("/api/tenants/:tenantId/enrollments/:id/resend-email", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const target = z.enum(["customer", "owner"]).parse(req.body?.target);
      const ctx = await loadEnrollmentContext(enrollmentId, tenantId);
      if (!ctx) return res.status(404).json({ message: "Enrollment not found" });
      const paid = ctx.payment?.status === "COMPLETED";

      if (target === "customer") {
        if (paid) {
          await storage.updateEnrollment(enrollmentId, tenantId, { paymentReceivedEmailSentAt: null } as any);
          await sendPaymentReceived(enrollmentId, tenantId);
        } else {
          await storage.updateEnrollment(enrollmentId, tenantId, { confirmationEmailSentAt: null } as any);
          await sendEnrollmentReceived({ ...ctx.enrollment, confirmationEmailSentAt: null }, ctx.tenant, ctx.payment);
        }
      } else {
        await storage.updateEnrollment(enrollmentId, tenantId, { adminNotificationEmailSentAt: null } as any);
        await sendAdminEnrollmentNotification(enrollmentId, tenantId);
      }

      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "enrollment.resend_email",
          targetType: "ENROLLMENT",
          targetId: enrollmentId,
          details: { target },
        });
      } catch {}

      const emails = await storage.listEmailsForEnrollment(tenantId, enrollmentId, ctx.payments.map((p) => p.id));
      const latest = emails[0];
      res.json({ ok: true, latest: latest ? { status: latest.status, recipientEmail: latest.recipientEmail, errorMsg: latest.errorMsg } : null });
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "target must be customer or owner" });
      console.error("Resend enrollment email error:", error);
      res.status(500).json({ message: "Failed to resend email" });
    }
  });

  // Fetches a tenant logo for embedding in a generated PDF.
  //
  // Uploaded logos live in our object storage and are referenced as
  // "/objects/uploads/<uuid>" (or that path on our own host); those are read
  // straight from the bucket. Anything else is admin-editable free text, so we
  // only fetch https URLs whose hostname is on a small allowlist (the bucket's
  // public domain plus LOGO_FETCH_ALLOWED_HOSTS). Private IPs, localhost,
  // metadata endpoints and unknown hosts are silently ignored — the PDF still
  // renders without a logo.
  const LOGO_MAX_BYTES = 2 * 1024 * 1024;
  function logoAllowedHosts(): string[] {
    const hosts = new Set<string>();
    for (const raw of (process.env.LOGO_FETCH_ALLOWED_HOSTS ?? "").split(",")) {
      const h = raw.trim().toLowerCase();
      if (h) hosts.add(h);
    }
    for (const envUrl of [process.env.R2_PUBLIC_BASE_URL]) {
      if (!envUrl) continue;
      try { hosts.add(new URL(envUrl).hostname.toLowerCase()); } catch {}
    }
    // Legacy: logos pasted before the R2 migration may still point at GCS.
    hosts.add("storage.googleapis.com");
    return Array.from(hosts);
  }
  async function fetchTenantLogoForPdf(rawUrl: string | null | undefined): Promise<Buffer | null> {
    if (!rawUrl) return null;
    const objectPath = extractObjectPath(rawUrl);
    if (objectPath) {
      try {
        const obj = await objectStorage.readObject(objectPath, LOGO_MAX_BYTES);
        if (!obj || !/^image\//i.test(obj.contentType)) return null;
        return obj.buffer;
      } catch (err) {
        console.error("[pdf] failed to read logo from object storage:", err);
        return null;
      }
    }
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== "443") return null;
    const host = parsed.hostname.toLowerCase();
    const allowed = logoAllowedHosts().some((h) => host === h || host.endsWith(`.${h}`));
    if (!allowed) return null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const resp = await fetch(parsed.toString(), {
        signal: ctrl.signal,
        redirect: "error",
      }).finally(() => clearTimeout(timer));
      if (!resp.ok) return null;
      const ct = resp.headers.get("content-type") || "";
      if (!/^image\//i.test(ct)) return null;
      const lenHeader = resp.headers.get("content-length");
      if (lenHeader && Number(lenHeader) > LOGO_MAX_BYTES) return null;
      const arr = await resp.arrayBuffer();
      if (arr.byteLength > LOGO_MAX_BYTES) return null;
      return Buffer.from(arr);
    } catch {
      return null;
    }
  }

  app.get("/api/tenants/:tenantId/enrollments/:id/details.pdf", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });

      const [tenant, pkg, location, paymentsList, onlineCourse, cart] = await Promise.all([
        storage.getTenant(tenantId),
        enrollment.packageId ? storage.getPackage(enrollment.packageId) : Promise.resolve(undefined),
        enrollment.locationId ? storage.getLocation(enrollment.locationId) : Promise.resolve(undefined),
        storage.getPaymentsByEnrollment(enrollmentId, tenantId),
        enrollment.onlineCourseId ? storage.getOnlineCourse(enrollment.onlineCourseId) : Promise.resolve(undefined),
        enrollment.cartId ? storage.getCart(enrollment.cartId) : Promise.resolve(undefined),
      ]);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });

      const logoBuffer = await fetchTenantLogoForPdf(tenant.logoUrl);

      const pdfEnrollment: PdfEnrollment = {
        id: enrollment.id,
        firstName: enrollment.firstName ?? null,
        lastName: enrollment.lastName ?? null,
        email: enrollment.email ?? null,
        phone: enrollment.phone ?? null,
        dateOfBirth: enrollment.dateOfBirth ?? null,
        parentName: enrollment.parentName ?? null,
        parentEmail: enrollment.parentEmail ?? null,
        parentPhone: enrollment.parentPhone ?? null,
        notes: enrollment.notes ?? null,
        createdAt: enrollment.createdAt ?? null,
        updatedAt: enrollment.updatedAt ?? null,
        activatedAt: enrollment.activatedAt ?? null,
        confirmationEmailSentAt: enrollment.confirmationEmailSentAt ?? null,
        paymentReceivedEmailSentAt: enrollment.paymentReceivedEmailSentAt ?? null,
        priceSnapshotCents: enrollment.priceSnapshotCents ?? null,
        currencySnapshot: enrollment.currencySnapshot ?? null,
        packageSnapshotJson:
          (enrollment.packageSnapshotJson as PdfPackageSnapshot | null | undefined) ?? null,
      };

      const pdfPayments: PdfPayment[] = paymentsList.map((p) => ({
        id: p.id,
        provider: p.provider,
        status: p.status,
        amountCents: p.amountCents,
        currency: p.currency ?? null,
        providerPaymentId: p.providerPaymentId ?? null,
        createdAt: p.createdAt ?? new Date(0),
        completedAt: p.completedAt ?? null,
        receiverName: p.receiverName ?? null,
      }));

      const cartCustomerSnapshot =
        (cart?.customerSnapshotJson as PdfCartCustomerSnapshot | null | undefined) ?? null;

      const pdf = await generateEnrollmentPurchasePDF({
        tenant: { name: tenant.name, logoUrl: tenant.logoUrl },
        logoBuffer,
        enrollment: pdfEnrollment,
        package: pkg ? { name: pkg.name, creditClassroom: pkg.creditClassroom, creditDrive: pkg.creditDrive } : null,
        location: location ? { name: location.name } : null,
        onlineCourse: onlineCourse
          ? {
              name: onlineCourse.name,
              providerName: onlineCourse.providerName ?? null,
              providerUrl: onlineCourse.providerUrl ?? null,
            }
          : null,
        cartCustomerSnapshot,
        cartId: enrollment.cartId ?? null,
        payments: pdfPayments,
      });

      const safeName = `${enrollment.lastName || ""}-${enrollment.firstName || ""}`
        .replace(/[^a-zA-Z0-9-]+/g, "_")
        .replace(/^_+|_+$/g, "") || `enrollment-${enrollmentId}`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="purchase-${enrollmentId}-${safeName}.pdf"`,
      );
      res.send(pdf);
    } catch (error) {
      console.error("Failed to generate enrollment PDF:", error);
      res.status(500).json({ message: "Failed to generate PDF" });
    }
  });

  app.get("/api/tenants/:tenantId/enrollments/:id/credits", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const credits = await storage.getCreditsByEnrollment(enrollmentId, tenantId);
      res.json(credits);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch credits" });
    }
  });

  // Refund an enrollment: money back through Stripe / Authorize.net first
  // (void if unsettled, refund if settled), then the records. `recordOnly`
  // = money was already returned outside Drivorata.
  app.post("/api/tenants/:tenantId/enrollments/:id/refund", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollmentId = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const result = await refundEnrollment({
        tenantId,
        enrollmentId,
        actorUserId: req.user.claims.sub,
        recordOnly: req.body?.recordOnly === true,
      });
      res.json({ success: true, ...result });
    } catch (error) {
      if (error instanceof RefundError) return res.status(error.status).json({ message: error.message });
      console.error("Refund error:", error);
      res.status(500).json({ message: "Failed to process refund" });
    }
  });

  // ===== CASH PAYMENT CONFIRMATION (admin) =====
  // Marks a PENDING CASH payment as COMPLETED and runs the right activation
  // path (single enrollment OR full cart). Idempotent.
  app.post("/api/tenants/:tenantId/payments/:paymentId/confirm-cash", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const paymentId = parseInt(req.params.paymentId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }

      const payment = await storage.getPayment(paymentId);
      if (!payment || payment.tenantId !== tenantId) {
        return res.status(404).json({ message: "Payment not found" });
      }
      if (payment.provider !== "CASH") {
        return res.status(400).json({ message: "Only cash payments can be confirmed this way" });
      }
      if (payment.status === "COMPLETED") {
        return res.json({ ok: true, alreadyCompleted: true });
      }
      if (payment.status !== "PENDING") {
        return res.status(400).json({ message: `Cannot confirm a ${payment.status} payment` });
      }

      await storage.updatePayment(paymentId, {
        status: "COMPLETED",
        completedAt: new Date(),
      } as any);

      let activation: any;
      if (payment.cartId) {
        activation = await activateCart(payment.id);
      } else if (payment.enrollmentId) {
        activation = await activateEnrollment(payment.enrollmentId, payment.id);
      }

      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "payment.confirm_cash",
        targetType: "PAYMENT",
        targetId: paymentId,
        details: { cartId: payment.cartId || null, enrollmentId: payment.enrollmentId || null },
      });

      res.json({ ok: true, activation });
    } catch (error) {
      console.error("Confirm cash payment error:", error);
      res.status(500).json({ message: "Failed to confirm cash payment" });
    }
  });

  // ===== CASH PAYMENT CANCELLATION (admin) =====
  // Marks a PENDING CASH payment as CANCELLED and cancels its enrollment(s).
  // Idempotent: re-calling on a non-PENDING payment returns 400.
  app.post("/api/tenants/:tenantId/payments/:paymentId/cancel-cash", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const paymentId = parseInt(req.params.paymentId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const payment = await storage.getPayment(paymentId);
      if (!payment || payment.tenantId !== tenantId) {
        return res.status(404).json({ message: "Payment not found" });
      }
      if (payment.provider !== "CASH") {
        return res.status(400).json({ message: "Only cash payments can be cancelled this way" });
      }
      if (payment.status !== "PENDING") {
        return res.status(400).json({ message: `Cannot cancel a ${payment.status} payment` });
      }
      const result = await storage.cancelCashPayment(paymentId, tenantId);
      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "payment.cancel_cash",
          targetType: "PAYMENT",
          targetId: paymentId,
          details: {
            cartId: payment.cartId || null,
            enrollmentId: payment.enrollmentId || null,
            cancelledEnrollmentIds: result.enrollmentIds,
            reason: req.body?.reason || null,
          },
        });
      } catch {}
      res.json({ ok: result.ok, cancelledEnrollmentIds: result.enrollmentIds });
    } catch (error) {
      console.error("Cancel cash payment error:", error);
      res.status(500).json({ message: "Failed to cancel cash payment" });
    }
  });

  // Resends the "Enrollment Received" confirmation email for a cart-based CASH
  // payment. Useful when the email was missed at checkout (e.g. the original
  // bug where customerSnapshotJson was stale). Idempotent — does not block if
  // the email was already sent; Resend deduplication handles any true dups.
  app.post("/api/tenants/:tenantId/payments/:paymentId/resend-enrollment-received-email", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const paymentId = parseInt(req.params.paymentId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const payment = await storage.getPayment(paymentId);
      if (!payment || payment.tenantId !== tenantId) {
        return res.status(404).json({ message: "Payment not found" });
      }
      if (payment.provider !== "CASH") {
        return res.status(400).json({ message: "Only CASH payments support resending the enrollment confirmation" });
      }
      if (!payment.cartId) {
        return res.status(400).json({ message: "This payment is not cart-based" });
      }
      const tenant = await storage.getTenant(tenantId);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      const cart = await storage.getCart(payment.cartId);
      if (!cart) return res.status(404).json({ message: "Cart not found" });
      const items = await storage.listCartItems(payment.cartId);
      await sendEnrollmentReceivedForCart(tenant, cart, items, payment);
      res.json({ ok: true });
    } catch (error) {
      console.error("Resend enrollment received email error:", error);
      res.status(500).json({ message: "Failed to resend enrollment confirmation email" });
    }
  });

  // ===== PENDING CASH / ABANDONED CARTS (admin) =====

  app.get("/api/tenants/:tenantId/pending-cash-payments/count", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const count = await storage.countPendingCashPayments(tenantId);
      res.json({ count });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch pending cash count" });
    }
  });

  app.get("/api/tenants/:tenantId/pending-cash-payments", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const list = await storage.listPendingCashPayments(tenantId);
      const stages = await storage.getCartReminderStagesByTenant(tenantId);
      const unsubs = await storage.getUnsubscribedEmailsForTenant(tenantId);
      res.json(list.map(p => {
        const slot = stages.byPaymentId.get(p.id);
        const email = ((p.enrollment?.email || (p.cartCustomer as any)?.email) || "").trim().toLowerCase();
        const suppressionReason = email ? (unsubs.get(email) ?? null) : null;
        return {
          ...p,
          lastReminderAt: slot?.lastSentAt ?? null,
          remindersSent: slot?.stagesSent.length ?? 0,
          unsubscribed: email ? unsubs.has(email) : false,
          suppressionReason,
          reminderOpens: slot?.totalOpens ?? 0,
          reminderClicks: slot?.totalClicks ?? 0,
          reminderHasOpened: !!slot?.hasOpened,
          reminderHasClicked: !!slot?.hasClicked,
          reminderRecoveredAt: slot?.recoveredAt ?? null,
        };
      }));
    } catch (error) {
      console.error("List pending cash payments error:", error);
      res.status(500).json({ message: "Failed to fetch pending cash payments" });
    }
  });

  // ===== UNCONFIRMED CARD PAYMENTS (recovery) =====
  // Card checkouts the provider may have charged but Drivorata never
  // confirmed. The admin checks them against Stripe, then recovers the paid
  // ones; see server/payments/payment-recovery.ts.
  async function requirePaymentAdmin(req: any, res: any): Promise<number | null> {
    const tenantId = parseInt(req.params.tenantId);
    const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
    if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
      res.status(403).json({ message: "Forbidden" });
      return null;
    }
    return tenantId;
  }

  app.get("/api/tenants/:tenantId/unconfirmed-card-payments", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = await requirePaymentAdmin(req, res);
      if (tenantId == null) return;
      res.json(await storage.listUnconfirmedCardPayments(tenantId));
    } catch (error) {
      console.error("List unconfirmed card payments error:", error);
      res.status(500).json({ message: "Failed to fetch unconfirmed card payments" });
    }
  });

  app.post("/api/tenants/:tenantId/unconfirmed-card-payments/check", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = await requirePaymentAdmin(req, res);
      if (tenantId == null) return;
      const summary = await checkUnconfirmedPayments(tenantId, { onlyUnchecked: req.body?.onlyUnchecked === true });
      res.json(summary);
    } catch (error) {
      console.error("Check unconfirmed card payments error:", error);
      res.status(500).json({ message: "Failed to check payments with the provider" });
    }
  });

  app.post("/api/tenants/:tenantId/payments/:paymentId/recover", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = await requirePaymentAdmin(req, res);
      if (tenantId == null) return;
      const body = req.body || {};
      const result = await recoverPayment({
        tenantId,
        paymentId: parseInt(req.params.paymentId),
        actorUserId: req.user.claims.sub,
        notifyCustomer: body.notifyCustomer === true,
        notifyAdmin: body.notifyAdmin === true,
        bookSeat: typeof body.bookSeat === "boolean" ? body.bookSeat : undefined,
        note: typeof body.note === "string" ? body.note.slice(0, 500) : undefined,
      });
      res.status(result.ok ? 200 : 207).json(result);
    } catch (error) {
      if (error instanceof RecoveryError) {
        return res.status(error.status).json({ message: error.message });
      }
      console.error("Recover payment error:", error);
      res.status(500).json({ message: "Failed to recover payment" });
    }
  });

  app.get("/api/tenants/:tenantId/abandoned-carts", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const list = await storage.listAbandonedCarts(tenantId);
      const stages = await storage.getCartReminderStagesByTenant(tenantId);
      const unsubs = await storage.getUnsubscribedEmailsForTenant(tenantId);
      res.json(list.map(c => {
        const slot = stages.byCartId.get(c.id);
        const email = (((c.customerSnapshotJson as any)?.email) || "").trim().toLowerCase();
        const suppressionReason = email ? (unsubs.get(email) ?? null) : null;
        return {
          ...c,
          lastReminderAt: slot?.lastSentAt ?? null,
          remindersSent: slot?.stagesSent.length ?? 0,
          unsubscribed: email ? unsubs.has(email) : false,
          suppressionReason,
          reminderOpens: slot?.totalOpens ?? 0,
          reminderClicks: slot?.totalClicks ?? 0,
          reminderHasOpened: !!slot?.hasOpened,
          reminderHasClicked: !!slot?.hasClicked,
          reminderRecoveredAt: slot?.recoveredAt ?? null,
        };
      }));
    } catch (error) {
      console.error("List abandoned carts error:", error);
      res.status(500).json({ message: "Failed to fetch abandoned carts" });
    }
  });

  // Owner enrollment notification settings: on/off, extra inboxes on top of
  // the school's admins, and the NOT PAID follow-up for abandoned checkouts.
  function ownerNotificationSettings(tenant: { adminEnrollmentNotificationsEnabled: boolean | null; enrollmentNotificationEmails: string[] | null; abandonedCheckoutNotificationsEnabled: boolean | null }) {
    return {
      enabled: tenant.adminEnrollmentNotificationsEnabled !== false,
      extraRecipients: tenant.enrollmentNotificationEmails ?? [],
      notifyAbandonedCheckouts: tenant.abandonedCheckoutNotificationsEnabled !== false,
    };
  }
  app.get("/api/tenants/:tenantId/admin-enrollment-notifications/settings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const tenant = await storage.getTenant(tenantId);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      res.json(ownerNotificationSettings(tenant));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch settings" });
    }
  });

  app.patch("/api/tenants/:tenantId/admin-enrollment-notifications/settings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireAdminMember(req, tenantId, res))) return;
      const schema = z.object({
        enabled: z.boolean().optional(),
        extraRecipients: z.array(z.string().trim().email()).max(10).optional(),
        notifyAbandonedCheckouts: z.boolean().optional(),
      });
      const parsed = schema.parse(req.body || {});
      const patch: Record<string, unknown> = {};
      if (parsed.enabled !== undefined) patch.adminEnrollmentNotificationsEnabled = parsed.enabled;
      if (parsed.extraRecipients !== undefined) {
        patch.enrollmentNotificationEmails = Array.from(new Set(parsed.extraRecipients.map((e) => e.toLowerCase())));
      }
      if (parsed.notifyAbandonedCheckouts !== undefined) {
        patch.abandonedCheckoutNotificationsEnabled = parsed.notifyAbandonedCheckouts;
      }
      const updated = await storage.updateTenant(tenantId, patch as any);
      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "admin_enrollment_notifications.settings_updated",
          targetType: "TENANT",
          targetId: tenantId,
          details: parsed,
        });
      } catch {}
      res.json(updated ? ownerNotificationSettings(updated) : { enabled: true, extraRecipients: [], notifyAbandonedCheckouts: true });
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid input", errors: error.errors });
      res.status(500).json({ message: "Failed to update settings" });
    }
  });

  // Cart reminder settings + manual run
  app.get("/api/tenants/:tenantId/cart-reminders/settings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const tenant = await storage.getTenant(tenantId);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      res.json({
        enabled: !!tenant.cartReminderEnabled,
        hoursStage1: tenant.cartReminderHoursStage1 ?? CART_REMINDER_DEFAULT_STAGE1,
        hoursStage2: tenant.cartReminderHoursStage2 ?? CART_REMINDER_DEFAULT_STAGE2,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch settings" });
    }
  });

  app.patch("/api/tenants/:tenantId/cart-reminders/settings", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const schema = z.object({
        enabled: z.boolean().optional(),
        hoursStage1: z.number().int().min(1).max(720).optional(),
        hoursStage2: z.number().int().min(1).max(720).optional(),
      });
      const parsed = schema.parse(req.body || {});
      const updates: any = {};
      if (parsed.enabled !== undefined) updates.cartReminderEnabled = parsed.enabled;
      if (parsed.hoursStage1 !== undefined) updates.cartReminderHoursStage1 = parsed.hoursStage1;
      if (parsed.hoursStage2 !== undefined) updates.cartReminderHoursStage2 = parsed.hoursStage2;
      const updated = await storage.updateTenant(tenantId, updates);
      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "cart_reminders.settings_updated",
          targetType: "TENANT",
          targetId: tenantId,
          details: parsed,
        });
      } catch {}
      res.json({
        enabled: !!updated?.cartReminderEnabled,
        hoursStage1: updated?.cartReminderHoursStage1 ?? CART_REMINDER_DEFAULT_STAGE1,
        hoursStage2: updated?.cartReminderHoursStage2 ?? CART_REMINDER_DEFAULT_STAGE2,
      });
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid input", errors: error.errors });
      console.error("Update cart-reminder settings error:", error);
      res.status(500).json({ message: "Failed to update settings" });
    }
  });

  app.post("/api/tenants/:tenantId/cart-reminders/run", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const tenant = await storage.getTenant(tenantId);
      if (!tenant) return res.status(404).json({ message: "Tenant not found" });
      const result = await runCartRemindersForTenant(tenant, {
        force: true,
        triggeredBy: "manual",
        actorUserId: req.user.claims.sub,
      });
      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "cart_reminders.run_manual",
          targetType: "TENANT",
          targetId: tenantId,
          details: result,
        });
      } catch {}
      res.json(result);
    } catch (error) {
      console.error("Run cart reminders error:", error);
      res.status(500).json({ message: "Failed to run cart reminders" });
    }
  });

  app.post("/api/tenants/:tenantId/cart-reminders/send-now", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const schema = z.object({
        kind: z.enum(["abandoned_cart", "pending_cash"]),
        cartId: z.string().optional().nullable(),
        paymentId: z.number().int().optional().nullable(),
      });
      const body = schema.parse(req.body || {});
      const result = await sendCartReminderManual({
        tenantId,
        kind: body.kind,
        cartId: body.cartId ?? null,
        paymentId: body.paymentId ?? null,
        actorUserId: req.user.claims.sub,
      });
      if (!result.ok) return res.status(400).json({ message: result.reason });
      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "cart_reminders.send_now",
          targetType: body.kind === "abandoned_cart" ? "CART" : "PAYMENT",
          targetId: body.paymentId ?? 0,
          details: { kind: body.kind, cartId: body.cartId ?? null, paymentId: body.paymentId ?? null, status: result.status },
        });
      } catch {}
      res.json({ ok: true, status: result.status });
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Invalid input", errors: error.errors });
      console.error("Send cart reminder error:", error);
      res.status(500).json({ message: "Failed to send reminder" });
    }
  });

  // Public unsubscribe (no auth) — supports one-click via GET, and POST per RFC 8058.
  const handleUnsubscribe = async (req: any, res: any) => {
    const token = (req.query?.token || req.body?.token || "") as string;
    const result = verifyUnsubscribeToken(token);
    const wantsHtml = (req.headers.accept || "").includes("text/html") && req.method === "GET";
    if (!result) {
      if (wantsHtml) {
        return res.status(400).type("html").send(`<!doctype html><meta charset="utf-8"><title>Unsubscribe</title>
<body style="font-family:system-ui,sans-serif;max-width:520px;margin:60px auto;padding:24px;color:#222">
<h1 style="font-size:20px">Invalid unsubscribe link</h1>
<p>This link is not valid or has been tampered with. If you keep receiving emails you don't want, reply to one and ask to be removed.</p>
</body>`);
      }
      return res.status(400).json({ ok: false, message: "Invalid token" });
    }
    try {
      await storage.addEmailUnsubscribe({
        tenantId: result.tenantId,
        email: result.email,
        source: "cart_reminder",
      });
      try {
        await storage.createAuditEvent({
          tenantId: result.tenantId,
          actorUserId: "system:unsubscribe",
          action: "email.unsubscribed",
          targetType: "EMAIL",
          targetId: 0,
          details: { email: result.email, source: "cart_reminder" },
        });
      } catch {}
      const tenant = await storage.getTenant(result.tenantId);
      const tenantName = tenant?.name || "this school";
      if (wantsHtml) {
        return res.status(200).type("html").send(`<!doctype html><meta charset="utf-8"><title>Unsubscribed</title>
<body style="font-family:system-ui,sans-serif;max-width:520px;margin:60px auto;padding:24px;color:#222">
<h1 style="font-size:20px">You're unsubscribed</h1>
<p><strong>${result.email}</strong> will no longer receive cart reminder emails from ${tenantName}.</p>
<p style="color:#666;font-size:14px">If this was a mistake, contact ${tenantName} directly to resume.</p>
</body>`);
      }
      return res.json({ ok: true, email: result.email });
    } catch (err) {
      console.error("Unsubscribe error:", err);
      if (wantsHtml) {
        return res.status(500).type("html").send(`<!doctype html><meta charset="utf-8"><title>Unsubscribe</title>
<body style="font-family:system-ui,sans-serif;max-width:520px;margin:60px auto;padding:24px;color:#222">
<h1 style="font-size:20px">Something went wrong</h1>
<p>We couldn't record your unsubscribe right now. Please try again in a moment.</p>
</body>`);
      }
      return res.status(500).json({ ok: false, message: "Failed to unsubscribe" });
    }
  };
  app.get("/api/unsubscribe", handleUnsubscribe);
  app.post("/api/unsubscribe", handleUnsubscribe);

  // Resend webhook — receives email.bounced, email.complained, email.delivered
  // events and auto-suppresses bad addresses so we stop emailing them.
  app.post("/api/webhooks/resend", handleResendWebhook);
  app.post("/api/webhooks/inbound-email", handleInboundEmailWebhook);

  // Tenant-level summary of reminder open/click/recovery rates.
  app.get("/api/tenants/:tenantId/cart-reminders/summary", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const summary = await storage.getCartReminderTrackingSummary(tenantId);
      res.json(summary);
    } catch (error) {
      console.error("Get cart-reminders summary error:", error);
      res.status(500).json({ message: "Failed to fetch summary" });
    }
  });

  // Public tracking pixel — increments open count. Returns a 1x1 transparent
  // GIF regardless of token validity so we never leak information about which
  // tokens exist. Cache headers prevent caches from suppressing repeat fetches.
  const TRANSPARENT_GIF = Buffer.from(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
    "base64",
  );
  app.get("/track/cart-reminder/open/:token.gif", async (req, res) => {
    try {
      await storage.recordCartReminderOpen(req.params.token);
    } catch (err) {
      console.error("[CartReminders] open tracking failed:", err);
    }
    res.setHeader("Content-Type", "image/gif");
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.status(200).send(TRANSPARENT_GIF);
  });

  // Public tracking redirect — increments click count and forwards to the
  // appropriate resume URL. Falls back to the tenant homepage when the cart
  // can no longer be resolved (cart deleted, tenant gone, etc.).
  app.get("/track/cart-reminder/click/:token", async (req, res) => {
    try {
      const reminder = await storage.recordCartReminderClick(req.params.token);
      if (!reminder) {
        return res.redirect(302, "/");
      }
      const tenant = await storage.getTenant(reminder.tenantId);
      if (!tenant) return res.redirect(302, "/");
      const target = buildResumeUrl(tenant, reminder.cartId);
      return res.redirect(302, target);
    } catch (err) {
      console.error("[CartReminders] click tracking failed:", err);
      return res.redirect(302, "/");
    }
  });

  app.get("/api/tenants/:tenantId/cart-reminders/history", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const cartId = (req.query.cartId as string | undefined) || undefined;
      const paymentId = req.query.paymentId ? parseInt(req.query.paymentId as string) : undefined;
      const rows = await storage.getCartReminderHistory(tenantId, { cartId, paymentId });
      res.json(rows);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch history" });
    }
  });

  app.get("/api/tenants/:tenantId/enrollments/attention-count", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const scope = await scopeFor(req, tenantId);
      // FIX-6: paid enrollments waiting for approval need the office too.
      const awaitingRows = await db.select({ locationId: enrollments.locationId }).from(enrollments)
        .where(and(eq(enrollments.tenantId, tenantId), eq(enrollments.status, "awaiting_approval")));
      if (!scope) return res.json({ ...(await storage.countAttentionEnrollments(tenantId)), awaitingApproval: awaitingRows.length });
      // SEC-4 follow-up: a location-scoped office manager's badge counts
      // cover only their locations.
      const locOf = await paymentLocationLookup(tenantId);
      const cash = await storage.getPaymentsByTenant(tenantId, { status: "PENDING", provider: "CASH" });
      const abandonedCarts = await db.select({ locationId: carts.locationId }).from(carts)
        .where(and(eq(carts.tenantId, tenantId), eq(carts.status, "abandoned")));
      res.json({
        pendingCash: filterToScope(scope, cash, locOf).length,
        abandoned: filterToScope(scope, abandonedCarts).length,
        awaitingApproval: filterToScope(scope, awaitingRows).length,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch attention counts" });
    }
  });

  // ===== PAYMENT CLEANUP =====

  app.get("/api/tenants/:tenantId/payments/stale-count", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const settings = await storage.getTenantPaymentSettings(tenantId);
      const hours = settings?.expireAfterHours ?? 2;
      const scope = await scopeFor(req, tenantId);
      const count = scope
        ? filterToScope(scope, await storage.getExpiredPendingEnrollmentsByTenant(tenantId, hours)).length
        : await storage.countPendingPaymentEnrollments(tenantId, hours);
      res.json({ count, expireAfterHours: hours });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch stale count" });
    }
  });

  app.post("/api/tenants/:tenantId/payments/cleanup", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const settings = await storage.getTenantPaymentSettings(tenantId);
      const hours = settings?.expireAfterHours ?? 2;
      const stale = await storage.getExpiredPendingEnrollmentsByTenant(tenantId, hours);
      let expired = 0;
      for (const enrollment of stale) {
        await storage.expireEnrollment(enrollment.id, tenantId);
        expired++;
      }
      const abandonedCarts = await storage.expireAbandonedCarts(tenantId, hours);
      for (const a of abandonedCarts) {
        try {
          await storage.createAuditEvent({
            tenantId,
            actorUserId: req.user.claims.sub,
            action: "cart.abandoned",
            targetType: "CART",
            targetId: 0,
            details: { cartId: a.cartId, source: "manual_cleanup" },
          });
        } catch {}
      }
      if (expired > 0 || abandonedCarts.length > 0) {
        console.log(`[Cleanup] Manual: Expired ${expired} pending enrollments, ${abandonedCarts.length} carts for tenant ${tenantId}`);
      }
      res.json({ expired, abandonedCarts: abandonedCarts.length });
    } catch (error) {
      console.error("Cleanup error:", error);
      res.status(500).json({ message: "Failed to run cleanup" });
    }
  });

  // Background jobs (expiry cleanup, reminders) live in server/jobs/scheduler.ts
  // and are started from server/index.ts, not from registerRoutes().
  // ===== PUBLIC PAYMENT CONFIG (for checkout form) =====

  app.get("/api/public/tenant/:slug/payment-methods", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant) return res.status(404).json({ message: "School not found" });
      const settings = await storage.getTenantPaymentSettings(tenant.id);
      const methods: string[] = [];
      // One card processor at a time: the school's choice (Settings → Payments),
      // falling back to whichever is configured. Switching back is the rollback.
      const card = preferredCardProvider(settings);
      if (card) methods.push(card);
      if (settings?.paypalEnabled && settings?.paypalClientId && settings?.paypalClientSecret) methods.push("PAYPAL");
      if (settings?.cashEnabled) methods.push("CASH");
      res.json({
        methods,
        paypalClientId: settings?.paypalEnabled ? settings.paypalClientId : null,
        cashRequireSignature: settings?.cashEnabled ? (settings.cashRequireSignature ?? false) : false,
        // Surface the service-fee rate so the storefront can render a
        // "+ X% service fee on card payments" line in the cart summary
        // before the buyer is redirected.
        serviceFeeBps: settings?.serviceFeeBps ?? 0,
        serviceFeeFlatCents: settings?.serviceFeeFlatCents ?? 0,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch payment methods" });
    }
  });

  app.get("/api/tenants/:tenantId/saved-blocks", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const blocks = await storage.getSavedBlocks(tenantId);
      res.json(blocks);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch saved blocks" });
    }
  });

  app.post("/api/tenants/:tenantId/saved-blocks", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const { name, section } = req.body;
      if (!name || !section) return res.status(400).json({ message: "Name and section data required" });
      const block = await storage.createSavedBlock({ tenantId, name, section });
      res.json(block);
    } catch (error) {
      res.status(500).json({ message: "Failed to save block" });
    }
  });

  app.delete("/api/tenants/:tenantId/saved-blocks/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const id = parseInt(req.params.id);
      await storage.deleteSavedBlock(id, tenantId);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete saved block" });
    }
  });

  // ===== TENANT API KEY MANAGEMENT =====

  app.get("/api/tenants/:tenantId/api-keys", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const [pmResult] = await db.select().from(platformMembers).where(and(eq(platformMembers.userId, userId), eq(platformMembers.active, true)));
      const isPlatformAdmin = pmResult && pmResult.role === "admin";
      if (!isPlatformAdmin) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const keys = await storage.getTenantApiKeys(tenantId);
      res.json(keys.map(k => ({
        id: k.id,
        name: k.name,
        keyPrefix: k.keyPrefix,
        lastUsedAt: k.lastUsedAt,
        revokedAt: k.revokedAt,
        createdAt: k.createdAt,
      })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch API keys" });
    }
  });

  app.post("/api/tenants/:tenantId/api-keys", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const [pmResult] = await db.select().from(platformMembers).where(and(eq(platformMembers.userId, userId), eq(platformMembers.active, true)));
      const isPlatformAdmin = pmResult && pmResult.role === "admin";
      if (!isPlatformAdmin) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const { name } = req.body;
      if (!name || typeof name !== "string" || !name.trim()) {
        return res.status(400).json({ message: "Key name is required" });
      }
      const rawKey = `drv_live_${crypto.randomBytes(24).toString("hex")}`;
      const keyHash = await bcrypt.hash(rawKey, 10);
      const keyPrefix = rawKey.substring(0, 16);
      const apiKey = await storage.createTenantApiKey({ tenantId, name: name.trim(), keyHash, keyPrefix });
      res.status(201).json({
        id: apiKey.id,
        name: apiKey.name,
        keyPrefix: apiKey.keyPrefix,
        createdAt: apiKey.createdAt,
        plainTextKey: rawKey,
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to create API key" });
    }
  });

  app.delete("/api/tenants/:tenantId/api-keys/:keyId", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const keyId = parseInt(req.params.keyId);
      const userId = req.user.claims.sub;
      const [pmResult] = await db.select().from(platformMembers).where(and(eq(platformMembers.userId, userId), eq(platformMembers.active, true)));
      const isPlatformAdmin = pmResult && pmResult.role === "admin";
      if (!isPlatformAdmin) {
        return res.status(403).json({ message: "Forbidden" });
      }
      await storage.revokeTenantApiKey(keyId, tenantId);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to revoke API key" });
    }
  });

  // ===== PUBLIC HEADLESS API ENDPOINTS =====

  app.get("/api/public/tenant/:slug/locations", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const locs = await storage.getLocations(tenant.id);
      res.json(locs.filter(l => l.active).map(l => ({
        id: l.id,
        name: l.name,
        address: l.address,
        city: l.city,
        state: l.state,
        zip: l.zip,
        phone: l.phone,
        email: l.email,
      })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch locations" });
    }
  });

  app.get("/api/public/tenant/:slug/sessions", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const filters: any = { status: "SCHEDULED" };
      if (req.query.type) filters.type = req.query.type;
      if (req.query.locationId) filters.locationId = parseInt(req.query.locationId as string);
      // A class's own sessions (the enroll wizard's schedule preview).
      if (req.query.offeringId !== undefined && req.query.offeringId !== "") {
        const offeringId = Number(req.query.offeringId);
        if (!Number.isInteger(offeringId) || offeringId <= 0) {
          return res.status(400).json({ message: "Invalid offeringId" });
        }
        filters.offeringId = offeringId;
      }
      if (req.query.from) filters.from = new Date(req.query.from as string);
      else filters.from = new Date();
      if (req.query.to) filters.to = new Date(req.query.to as string);
      const sessions = await storage.getScheduleSessions(tenant.id, filters);
      const members = await storage.getTenantMembers(tenant.id);
      const memberMap = new Map(members.map(m => [m.userId, m]));
      res.json(sessions.map(s => {
        const instructor = memberMap.get(s.instructorId);
        return {
          id: s.id,
          type: s.type,
          startAt: s.startAt,
          endAt: s.endAt,
          locationId: s.locationId,
          offeringId: s.offeringId ?? null,
          capacity: s.capacity,
          bookedCount: s.bookedCount,
          availableSpots: (s.capacity || 0) - (s.bookedCount || 0),
          instructorName: instructor ? `${instructor.firstName || ""} ${instructor.lastName || ""}`.trim() || null : null,
        };
      }));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch sessions" });
    }
  });

  app.get("/api/public/tenant/:slug/instructors", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const members = await storage.getTenantMembers(tenant.id);
      const instructors = members.filter(m => m.role === "instructor" && m.active);
      res.json(instructors.map(i => ({
        id: i.userId,
        firstName: i.user?.firstName || null,
        lastName: i.user?.lastName || null,
        profileImageUrl: i.user?.profileImageUrl || null,
        instructorType: i.instructorType || null,
      })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch instructors" });
    }
  });

  app.post("/api/tenants/:tenantId/tickets", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const member = await storage.getTenantMember(tenantId, userId);
      if (!member) return res.status(403).json({ message: "Forbidden" });
      const { type, subject, description } = req.body;
      if (!type || !description) return res.status(400).json({ message: "Type and description are required" });
      if (!["bug", "feature_request", "design", "content", "other"].includes(type)) return res.status(400).json({ message: "Invalid ticket type" });
      const autoSubject = subject || description.substring(0, 60).trim() + (description.length > 60 ? "..." : "");
      const ticket = await storage.createSupportTicket({ tenantId, submittedByUserId: userId, type, subject: autoSubject, description });
      const user = await storage.getUser(userId);
      const tenant = await storage.getTenant(tenantId);
      await notifyPlatformTeam(
        "New Feedback",
        `${user?.firstName || user?.email || "A user"} from ${tenant?.name || "a school"} submitted: ${autoSubject}`,
        tenant ? `/platform/tenants/${tenant.id}` : undefined,
      );
      res.json(ticket);
    } catch (error) {
      console.error("Error creating ticket:", error);
      res.status(500).json({ message: "Failed to create ticket" });
    }
  });

  app.get("/api/tenants/:tenantId/tickets", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const userId = req.user.claims.sub;
      const member = await storage.getTenantMember(tenantId, userId);
      if (!member) return res.status(403).json({ message: "Forbidden" });
      const isAdmin = ["tenant_admin", "office_manager"].includes(member.role);
      const tickets = isAdmin
        ? await storage.getSupportTicketsByTenant(tenantId)
        : await storage.getSupportTicketsByUser(tenantId, userId);
      res.json(tickets);
    } catch (error) {
      console.error("Error fetching tickets:", error);
      res.status(500).json({ message: "Failed to fetch tickets" });
    }
  });

  app.get("/api/tenants/:tenantId/tickets/:ticketId", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const ticketId = parseInt(req.params.ticketId);
      const userId = req.user.claims.sub;
      const member = await storage.getTenantMember(tenantId, userId);
      if (!member) return res.status(403).json({ message: "Forbidden" });
      const ticket = await storage.getSupportTicket(ticketId);
      if (!ticket || ticket.tenantId !== tenantId) return res.status(404).json({ message: "Ticket not found" });
      const isAdmin = ["tenant_admin", "office_manager"].includes(member.role);
      if (!isAdmin && ticket.submittedByUserId !== userId) return res.status(403).json({ message: "Forbidden" });
      const responses = await storage.getTicketResponses(ticketId, false);
      res.json({ ...ticket, responses });
    } catch (error) {
      console.error("Error fetching ticket:", error);
      res.status(500).json({ message: "Failed to fetch ticket" });
    }
  });

  app.post("/api/tenants/:tenantId/tickets/:ticketId/responses", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const ticketId = parseInt(req.params.ticketId);
      const userId = req.user.claims.sub;
      const member = await storage.getTenantMember(tenantId, userId);
      if (!member) return res.status(403).json({ message: "Forbidden" });
      const ticket = await storage.getSupportTicket(ticketId);
      if (!ticket || ticket.tenantId !== tenantId) return res.status(404).json({ message: "Ticket not found" });
      const isAdmin = ["tenant_admin", "office_manager"].includes(member.role);
      if (!isAdmin && ticket.submittedByUserId !== userId) return res.status(403).json({ message: "Forbidden" });
      const { content } = req.body;
      if (!content) return res.status(400).json({ message: "Content is required" });
      const response = await storage.createTicketResponse({ ticketId, authorUserId: userId, content, isInternal: false });
      await notifyPlatformTeam(
        "New Comment",
        `A feedback provider commented on ticket: ${ticket.subject}`,
        `/platform/tenants/${ticket.tenantId}`,
      );
      res.json(response);
    } catch (error) {
      console.error("Error creating ticket response:", error);
      res.status(500).json({ message: "Failed to create response" });
    }
  });

  app.patch("/api/tenants/:tenantId/tickets/:ticketId/status", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const ticketId = parseInt(req.params.ticketId);
      const userId = req.user.claims.sub;
      const member = await storage.getTenantMember(tenantId, userId);
      if (!member) return res.status(403).json({ message: "Forbidden" });
      const ticket = await storage.getSupportTicket(ticketId);
      if (!ticket || ticket.tenantId !== tenantId) return res.status(404).json({ message: "Ticket not found" });
      const isAdmin = ["tenant_admin", "office_manager"].includes(member.role);
      if (!isAdmin && ticket.submittedByUserId !== userId) return res.status(403).json({ message: "Forbidden" });
      const { status, comment } = req.body;
      const allowedStatuses = ["open", "resolved", "closed", "cancelled"];
      if (!status || !allowedStatuses.includes(status)) return res.status(400).json({ message: "Invalid status. Allowed: open, resolved, closed, cancelled" });
      if ((status === "open" || status === "resolved") && ticket.status !== "ready") {
        return res.status(400).json({ message: "Can only reopen or resolve when ticket is marked as ready" });
      }
      const terminalStatuses = ["closed", "cancelled", "resolved"];
      if ((status === "closed" || status === "cancelled") && terminalStatuses.includes(ticket.status)) {
        return res.status(400).json({ message: "Ticket is already in a final status" });
      }
      const updated = await storage.updateSupportTicket(ticketId, { status });
      if (comment && typeof comment === "string" && comment.trim()) {
        await storage.createTicketResponse({ ticketId, authorUserId: userId, content: comment.trim(), isInternal: false });
      }
      const statusLabels: Record<string, string> = { open: "Reopened", resolved: "Resolved", closed: "Closed", cancelled: "Cancelled" };
      await notifyPlatformTeam(
        `Ticket ${statusLabels[status] || status}`,
        `A feedback provider ${statusLabels[status]?.toLowerCase() || "updated"} ticket: ${ticket.subject}`,
        `/platform/tenants/${ticket.tenantId}`,
      );
      res.json(updated);
    } catch (error) {
      console.error("Error updating ticket status:", error);
      res.status(500).json({ message: "Failed to update ticket status" });
    }
  });

  app.get("/api/notifications", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const [notifs, unreadCount] = await Promise.all([
        storage.getNotificationsForUser(userId, 50),
        storage.getUnreadNotificationCount(userId),
      ]);
      res.json({ notifications: notifs, unreadCount });
    } catch (error) {
      console.error("Error fetching notifications:", error);
      res.status(500).json({ message: "Failed to fetch notifications" });
    }
  });

  app.patch("/api/notifications/:id/read", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const id = parseInt(req.params.id);
      await storage.markNotificationRead(id, userId);
      res.json({ success: true });
    } catch (error) {
      console.error("Error marking notification read:", error);
      res.status(500).json({ message: "Failed to mark notification read" });
    }
  });

  app.post("/api/notifications/read-all", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      await storage.markAllNotificationsRead(userId);
      res.json({ success: true });
    } catch (error) {
      console.error("Error marking all notifications read:", error);
      res.status(500).json({ message: "Failed to mark all notifications read" });
    }
  });

  // ─── Promotions Admin Routes ───────────────────────────────────────
  // FIX-5: checks the discount fields of a promotion about to be saved.
  async function promotionDiscountError(
    tenantId: number,
    p: { discountType?: string | null; discountValue?: number | null; appliesToPackageIds?: number[] | null },
  ): Promise<string | null> {
    const type = p.discountType ?? "NONE";
    const value = p.discountValue ?? 0;
    if (type === "PERCENT" && (value < 1 || value > 100)) return "A percent discount must be between 1 and 100";
    if (type === "FIXED" && value < 1) return "A fixed discount must be at least 1 cent";
    for (const id of p.appliesToPackageIds ?? []) {
      const pkg = await storage.getPackage(id);
      if (!pkg || pkg.tenantId !== tenantId) return `Package ${id} not found for this tenant`;
    }
    return null;
  }

  app.get("/api/tenants/:tenantId/promotions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const promos = await storage.getPromotions(tenantId);
      res.json(promos);
    } catch (error) {
      console.error("Error fetching promotions:", error);
      res.status(500).json({ message: "Failed to fetch promotions" });
    }
  });

  app.post("/api/tenants/:tenantId/promotions", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const body = { ...req.body, tenantId };
      if (body.validFrom) body.validFrom = new Date(body.validFrom);
      if (body.validUntil) body.validUntil = new Date(body.validUntil);
      const data = insertPromotionSchema.parse(body);
      const discountErr = await promotionDiscountError(tenantId, data);
      if (discountErr) return res.status(400).json({ message: discountErr });
      if (data.code !== undefined) data.code = normalizePromoCode(data.code);
      if (data.locationId) {
        const loc = await storage.getLocation(data.locationId);
        if (!loc || loc.tenantId !== tenantId) return res.status(400).json({ message: "Location not found for this tenant" });
      }
      if (data.packageId) {
        const pkg = await storage.getPackage(data.packageId);
        if (!pkg || pkg.tenantId !== tenantId) return res.status(400).json({ message: "Package not found for this tenant" });
      }
      const promo = await storage.createPromotion(data);
      res.status(201).json(promo);
    } catch (error: any) {
      if (error.name === "ZodError") return res.status(400).json({ message: "Validation error", errors: error.errors });
      console.error("Error creating promotion:", error);
      res.status(500).json({ message: "Failed to create promotion" });
    }
  });

  app.patch("/api/tenants/:tenantId/promotions/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getPromotion(id);
      if (!existing || existing.tenantId !== tenantId) return res.status(404).json({ message: "Not found" });
      const { tenantId: _t, id: _i, createdAt: _c, updatedAt: _u, ...safeBody } = req.body;
      if (safeBody.validFrom) safeBody.validFrom = new Date(safeBody.validFrom);
      if (safeBody.validUntil) safeBody.validUntil = new Date(safeBody.validUntil);
      const partialSchema = insertPromotionSchema.partial().omit({ tenantId: true });
      const parsed = partialSchema.safeParse(safeBody);
      if (!parsed.success) return res.status(400).json({ message: "Validation error", errors: parsed.error.errors });
      const validData = parsed.data;
      const discountErr = await promotionDiscountError(tenantId, { ...existing, ...validData });
      if (discountErr) return res.status(400).json({ message: discountErr });
      if (validData.code !== undefined) validData.code = normalizePromoCode(validData.code);
      if (validData.locationId) {
        const loc = await storage.getLocation(validData.locationId);
        if (!loc || loc.tenantId !== tenantId) return res.status(400).json({ message: "Location not found for this tenant" });
      }
      if (validData.packageId) {
        const pkg = await storage.getPackage(validData.packageId);
        if (!pkg || pkg.tenantId !== tenantId) return res.status(400).json({ message: "Package not found for this tenant" });
      }
      const updated = await storage.updatePromotion(id, tenantId, validData);
      res.json(updated);
    } catch (error) {
      console.error("Error updating promotion:", error);
      res.status(500).json({ message: "Failed to update promotion" });
    }
  });

  // ─── Announcement Banner Admin Routes ──────────────────────────────
  function normaliseAnnouncementBody(body: any, tenantId: number, mode: "create" | "patch") {
    const next: any = { ...body, tenantId };
    const coerce = (key: "validFrom" | "validUntil") => {
      if (!(key in next)) {
        if (mode === "create") next[key] = null;
        return;
      }
      const v = next[key];
      if (v === null || v === "" || v === undefined) next[key] = null;
      else next[key] = new Date(v);
    };
    coerce("validFrom");
    coerce("validUntil");
    return next;
  }

  function validateAnnouncementBusinessRules(data: { validFrom?: Date | null; validUntil?: Date | null; ctaHref?: string | null }): string | null {
    if (data.validFrom && data.validUntil && data.validFrom > data.validUntil) {
      return "'Show from' must be before 'Show until'";
    }
    if (data.ctaHref) {
      const href = data.ctaHref.trim();
      const ok = href.startsWith("/") || /^https?:\/\//i.test(href) || href.startsWith("tel:") || href.startsWith("mailto:");
      if (!ok) return "CTA link must start with /, http://, https://, tel:, or mailto:";
    }
    return null;
  }

  // Backward-compatible single-active endpoint (returns the currently live one)
  // ─── Email templates (enrollment + payment confirmation) ─────────────────
  app.get("/api/tenants/:tenantId/email-templates", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const overrides = await storage.listEmailTemplates(tenantId);
      const overrideMap = new Map(overrides.map(o => [o.templateKey, o]));
      const items = (Object.keys(TEMPLATE_DEFS) as EnrollmentEmailKey[]).map(key => {
        const def = TEMPLATE_DEFS[key];
        const override = overrideMap.get(key);
        return {
          key,
          label: def.label,
          description: def.description,
          defaultSubject: def.defaultSubject,
          defaultBody: def.defaultBody,
          placeholders: def.placeholders,
          subjectOverride: override?.subjectOverride ?? null,
          bodyOverride: override?.bodyOverride ?? null,
          updatedAt: override?.updatedAt ?? null,
        };
      });
      res.json({ items });
    } catch (error) {
      console.error("Error fetching email templates:", error);
      res.status(500).json({ message: "Failed to fetch email templates" });
    }
  });

  app.put("/api/tenants/:tenantId/email-templates/:key", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const key = req.params.key as EnrollmentEmailKey;
      if (!(key in TEMPLATE_DEFS)) {
        return res.status(400).json({ message: "Unknown template key" });
      }
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const bodySchema = insertTenantEmailTemplateSchema.pick({
        subjectOverride: true,
        bodyOverride: true,
      });
      const parsed = bodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const subj = (parsed.data.subjectOverride ?? "").toString().trim();
      const body = (parsed.data.bodyOverride ?? "").toString().trim();
      const saved = await storage.upsertEmailTemplate({
        tenantId,
        templateKey: key,
        subjectOverride: subj || null,
        bodyOverride: body || null,
      });
      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "email_template.updated",
          targetType: "tenant_email_template",
          targetId: saved.id,
          details: { templateKey: key, hasSubjectOverride: !!subj, hasBodyOverride: !!body },
        });
      } catch {}
      res.json(saved);
    } catch (error) {
      console.error("Error updating email template:", error);
      res.status(500).json({ message: "Failed to update email template" });
    }
  });

  app.get("/api/tenants/:tenantId/announcement", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const announcement = await storage.getTenantAnnouncement(tenantId);
      res.json(announcement ?? null);
    } catch (error) {
      console.error("Error fetching announcement:", error);
      res.status(500).json({ message: "Failed to fetch announcement" });
    }
  });

  app.get("/api/tenants/:tenantId/announcements", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const items = await storage.getTenantAnnouncements(tenantId);
      const live = await storage.getTenantAnnouncement(tenantId);
      res.json({ items, activeId: live?.id ?? null });
    } catch (error) {
      console.error("Error fetching announcements:", error);
      res.status(500).json({ message: "Failed to fetch announcements" });
    }
  });

  app.post("/api/tenants/:tenantId/announcements", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const body = normaliseAnnouncementBody(req.body, tenantId, "create");
      const data = insertTenantAnnouncementSchema.parse(body);
      const err = validateAnnouncementBusinessRules(data);
      if (err) return res.status(400).json({ message: err });
      const created = await storage.createTenantAnnouncement(data);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "announcement.created",
        targetType: "tenant_announcement",
        targetId: created.id,
        details: { enabled: created.enabled, title: created.title },
      });
      res.status(201).json(created);
    } catch (error: any) {
      if (error.name === "ZodError") return res.status(400).json({ message: "Validation error", errors: error.errors });
      console.error("Error creating announcement:", error);
      res.status(500).json({ message: "Failed to create announcement" });
    }
  });

  app.patch("/api/tenants/:tenantId/announcements/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getTenantAnnouncementById(id, tenantId);
      if (!existing) return res.status(404).json({ message: "Not found" });
      const body = normaliseAnnouncementBody(req.body, tenantId, "patch");
      const partial = insertTenantAnnouncementSchema.partial().omit({ tenantId: true });
      const parsed = partial.safeParse(body);
      if (!parsed.success) return res.status(400).json({ message: "Validation error", errors: parsed.error.errors });
      const merged = {
        validFrom: parsed.data.validFrom !== undefined ? parsed.data.validFrom : existing.validFrom,
        validUntil: parsed.data.validUntil !== undefined ? parsed.data.validUntil : existing.validUntil,
        ctaHref: parsed.data.ctaHref !== undefined ? parsed.data.ctaHref : existing.ctaHref,
      };
      const err = validateAnnouncementBusinessRules(merged as any);
      if (err) return res.status(400).json({ message: err });
      const updated = await storage.updateTenantAnnouncement(id, tenantId, parsed.data);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "announcement.updated",
        targetType: "tenant_announcement",
        targetId: id,
        details: { enabled: updated?.enabled, title: updated?.title },
      });
      res.json(updated);
    } catch (error: any) {
      if (error.name === "ZodError") return res.status(400).json({ message: "Validation error", errors: error.errors });
      console.error("Error updating announcement:", error);
      res.status(500).json({ message: "Failed to update announcement" });
    }
  });

  app.delete("/api/tenants/:tenantId/announcements/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getTenantAnnouncementById(id, tenantId);
      if (!existing) return res.status(404).json({ message: "Not found" });
      await storage.deleteTenantAnnouncement(id, tenantId);
      await storage.createAuditEvent({
        tenantId,
        actorUserId: req.user.claims.sub,
        action: "announcement.deleted",
        targetType: "tenant_announcement",
        targetId: id,
        details: { title: existing.title },
      });
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting announcement:", error);
      res.status(500).json({ message: "Failed to delete announcement" });
    }
  });

  app.delete("/api/tenants/:tenantId/promotions/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getPromotion(id);
      if (!existing || existing.tenantId !== tenantId) return res.status(404).json({ message: "Not found" });
      await storage.deletePromotion(id, tenantId);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting promotion:", error);
      res.status(500).json({ message: "Failed to delete promotion" });
    }
  });

  // ─── Testimonials Admin Routes ─────────────────────────────────────
  app.get("/api/tenants/:tenantId/testimonials", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const allowedStatuses = ["pending", "approved", "rejected", "featured"] as const;
      type Status = (typeof allowedStatuses)[number];
      let status: Status | undefined;
      if (typeof req.query.status === "string") {
        if (!(allowedStatuses as readonly string[]).includes(req.query.status)) {
          return res.status(400).json({ message: "Invalid status filter" });
        }
        status = req.query.status as Status;
      }
      const items = await storage.getTestimonials(tenantId, { status });
      res.json(items);
    } catch (error) {
      console.error("Error fetching testimonials:", error);
      res.status(500).json({ message: "Failed to fetch testimonials" });
    }
  });

  app.post("/api/tenants/:tenantId/testimonials", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const body = { ...req.body, tenantId };
      const data = insertTestimonialSchema.parse(body);
      if (data.locationId) {
        const loc = await storage.getLocation(data.locationId);
        if (!loc || loc.tenantId !== tenantId) return res.status(400).json({ message: "Invalid location" });
      }
      const created = await storage.createTestimonial(data);
      res.status(201).json(created);
    } catch (error: any) {
      if (error.name === "ZodError") return res.status(400).json({ message: "Validation error", errors: error.errors });
      console.error("Error creating testimonial:", error);
      res.status(500).json({ message: "Failed to create testimonial" });
    }
  });

  app.patch("/api/tenants/:tenantId/testimonials/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getTestimonial(id);
      if (!existing || existing.tenantId !== tenantId) return res.status(404).json({ message: "Not found" });
      const { tenantId: _t, id: _i, createdAt: _c, approvedAt: _a, approvedByUserId: _b, submittedFromIp: _s, ...safeBody } = req.body;
      const partial = insertTestimonialSchema.partial().omit({ tenantId: true });
      const parsed = partial.safeParse(safeBody);
      if (!parsed.success) return res.status(400).json({ message: "Validation error", errors: parsed.error.errors });
      if (parsed.data.locationId) {
        const loc = await storage.getLocation(parsed.data.locationId);
        if (!loc || loc.tenantId !== tenantId) return res.status(400).json({ message: "Invalid location" });
      }
      const update: Partial<InsertTestimonial> & { approvedByUserId?: string | null; approvedAt?: Date | null } = { ...parsed.data };
      const becameApproved =
        !!parsed.data.status &&
        ["approved", "featured"].includes(parsed.data.status) &&
        !["approved", "featured"].includes(existing.status);
      if (becameApproved) {
        update.approvedAt = new Date();
        update.approvedByUserId = req.user.claims.sub;
      }
      const updated = await storage.updateTestimonial(id, tenantId, update);
      res.json(updated);
    } catch (error) {
      console.error("Error updating testimonial:", error);
      res.status(500).json({ message: "Failed to update testimonial" });
    }
  });

  app.delete("/api/tenants/:tenantId/testimonials/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const existing = await storage.getTestimonial(id);
      if (!existing || existing.tenantId !== tenantId) return res.status(404).json({ message: "Not found" });
      await storage.deleteTestimonial(id, tenantId);
      res.status(204).send();
    } catch (error) {
      console.error("Error deleting testimonial:", error);
      res.status(500).json({ message: "Failed to delete testimonial" });
    }
  });

  // ─── FAQ Admin Routes ───────────────────────────────────────────────
  app.get("/api/tenants/:tenantId/faqs", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const items = await storage.getFaqs(tenantId);
      res.json(items);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch FAQs" });
    }
  });

  app.post("/api/tenants/:tenantId/faqs", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const data = insertFaqSchema.parse({ ...req.body, tenantId });
      const created = await storage.createFaq(data);
      res.status(201).json(created);
    } catch (error: any) {
      if (error?.name === "ZodError") return res.status(400).json({ message: "Validation error", errors: error.errors });
      res.status(500).json({ message: "Failed to create FAQ" });
    }
  });

  app.patch("/api/tenants/:tenantId/faqs/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const partial = insertFaqSchema.partial().omit({ tenantId: true });
      const parsed = partial.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Validation error", errors: parsed.error.errors });
      const updated = await storage.updateFaq(id, tenantId, parsed.data);
      if (!updated) return res.status(404).json({ message: "FAQ not found" });
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to update FAQ" });
    }
  });

  app.delete("/api/tenants/:tenantId/faqs/:id", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const id = parseInt(req.params.id);
      const member = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!member || !["tenant_admin", "office_manager", "platform_admin"].includes(member.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      await storage.deleteFaq(id, tenantId);
      res.status(204).send();
    } catch (error) {
      res.status(500).json({ message: "Failed to delete FAQ" });
    }
  });

  // ─── Public FAQs API (API key protected) ────────────────────────────
  app.get("/api/public/tenant/:slug/faqs", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const all = await storage.getFaqs(tenant.id);
      const active = all
        .filter((f) => f.isActive)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
      res.json(active.map(({ id, question, answer, category, sortOrder, isActive }) => ({
        id, question, answer, category, sortOrder, isActive,
      })));
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch FAQs" });
    }
  });

  // ─── Public Testimonials API (API key protected) ───────────────────
  const testimonialSubmitBuckets = new Map<string, number[]>();
  function rateLimitTestimonialSubmit(ip: string): boolean {
    const now = Date.now();
    const windowMs = 60 * 60 * 1000;
    const max = 5;
    const arr = (testimonialSubmitBuckets.get(ip) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) {
      testimonialSubmitBuckets.set(ip, arr);
      return false;
    }
    arr.push(now);
    testimonialSubmitBuckets.set(ip, arr);
    return true;
  }

  app.get("/api/public/tenant/:slug/testimonials", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const opts: { locationId?: number; featured?: boolean } = {};
      if (req.query.featured === "true") opts.featured = true;
      if (req.query.location) {
        const locId = parseInt(req.query.location as string);
        if (isNaN(locId)) return res.status(400).json({ message: "Invalid location parameter" });
        opts.locationId = locId;
      }
      const items = await storage.listPublicTestimonials(tenant.id, opts);
      res.json({ testimonials: items });
    } catch (error) {
      console.error("Error fetching public testimonials:", error);
      res.status(500).json({ message: "Failed to fetch testimonials" });
    }
  });

  const publicTestimonialSubmitSchema = z.object({
    name: z.string().min(1, "Name is required").max(120),
    email: z.string().email().optional().nullable(),
    rating: z.coerce.number().int().min(1).max(5),
    quote: z.string().min(5).max(2000),
    photoUrl: z.string().url().optional().nullable(),
    locationId: z.coerce.number().int().optional().nullable(),
  });

  app.post("/api/public/tenant/:slug/testimonials", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const ip = getClientIp(req);
      if (!rateLimitTestimonialSubmit(ip)) {
        return res.status(429).json({ message: "Too many submissions. Please try again later." });
      }
      const parsed = publicTestimonialSubmitSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      if (parsed.data.locationId) {
        const loc = await storage.getLocation(parsed.data.locationId);
        if (!loc || loc.tenantId !== tenant.id) return res.status(400).json({ message: "Invalid location" });
      }
      const newTestimonial: InsertTestimonial = {
        tenantId: tenant.id,
        name: parsed.data.name,
        email: parsed.data.email || null,
        rating: parsed.data.rating,
        quote: parsed.data.quote,
        photoUrl: parsed.data.photoUrl || null,
        videoUrl: null,
        locationId: parsed.data.locationId || null,
        source: "public_form",
        status: "pending",
        sortOrder: 0,
        submittedFromIp: ip,
      };
      const created = await storage.createTestimonial(newTestimonial);

      // Notify tenant admins + office managers
      try {
        const members = await storage.getTenantMembers(tenant.id);
        const recipients = Array.from(
          new Set(
            members
              .filter((m) => m.userId && ["tenant_admin", "office_manager"].includes(m.role))
              .map((m) => m.userId as string),
          ),
        );
        if (recipients.length > 0) {
          await storage.createNotifications(
            recipients.map((userId) => ({
              userId,
              type: "testimonial_submitted",
              title: "New testimonial submitted",
              message: `${parsed.data.name} (${parsed.data.rating}★): ${parsed.data.quote.slice(0, 80)}${parsed.data.quote.length > 80 ? "…" : ""}`,
              link: "/admin/testimonials",
              read: false,
            })),
          );
        }
      } catch (notifyErr) {
        console.error("Error sending testimonial notifications:", notifyErr);
      }

      res.status(201).json({
        id: created.id,
        status: created.status,
        message: "Thank you! Your testimonial has been submitted for review.",
      });
    } catch (error) {
      console.error("Error submitting public testimonial:", error);
      res.status(500).json({ message: "Failed to submit testimonial" });
    }
  });

  // ─── Public Promotions API (API key protected) ─────────────────────
  app.get("/api/public/tenant/:slug/promotions", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) {
        return res.status(404).json({ message: "School not found" });
      }
      const allPromos = await storage.getPromotions(tenant.id);
      let filtered = allPromos;
      if (req.query.active === "true") {
        const now = new Date();
        filtered = filtered.filter((p) => {
          if (!p.active) return false;
          if (p.validFrom && new Date(p.validFrom) > now) return false;
          if (p.validUntil && new Date(p.validUntil) < now) return false;
          return true;
        });
      }
      if (req.query.locationId) {
        const locId = parseInt(req.query.locationId as string);
        if (isNaN(locId)) return res.status(400).json({ message: "Invalid locationId parameter" });
        filtered = filtered.filter((p) => p.locationId === null || p.locationId === locId);
      }
      // FIX-5: never publish a promo code; say only that one is needed.
      res.json({ promotions: filtered.map(({ code, maxRedemptions: _m, ...p }) => ({ ...p, requiresCode: !!code })) });
    } catch (error) {
      console.error("Error fetching public promotions:", error);
      res.status(500).json({ message: "Failed to fetch promotions" });
    }
  });

  app.get("/api/public/tenant/:slug/announcement", requireApiKey, async (req, res) => {
    try {
      const tenant = await storage.getTenantBySlug(req.params.slug);
      if (!tenant || !tenant.active) return res.status(404).json({ message: "School not found" });
      const announcement = await storage.getTenantAnnouncement(tenant.id);
      if (!announcement || !announcement.enabled || !announcement.message?.trim()) {
        return res.json({ announcement: null });
      }
      const now = new Date();
      if (announcement.validFrom && new Date(announcement.validFrom) > now) {
        return res.json({ announcement: null });
      }
      if (announcement.validUntil && new Date(announcement.validUntil) < now) {
        return res.json({ announcement: null });
      }
      res.json({ announcement });
    } catch (error) {
      console.error("Error fetching public announcement:", error);
      res.status(500).json({ message: "Failed to fetch announcement" });
    }
  });

  // Broadcast message wizard (Quick Actions on the admin dashboard).
  // Resolves an audience server-side and fans out email + in-app notifications.
  const broadcastAudienceEnum = z.enum([
    "ALL_MEMBERS",
    "ALL_ACTIVE_STUDENTS",
    "ROLE_STUDENT",
    "ROLE_PARENT",
    "ROLE_INSTRUCTOR",
    "ROLE_OFFICE_MANAGER",
    "ROLE_TENANT_ADMIN",
    "ROSTER_OF_OFFERING",
    "STALE_CREDIT_STUDENTS",
    "CUSTOM_EMAIL_LIST",
  ]);
  const broadcastPreviewSchema = z.object({
    audience: broadcastAudienceEnum,
    locationIds: z.array(z.number().int().positive()).optional(),
    offeringId: z.number().int().positive().optional(),
    customEmails: z.array(z.string().email()).max(500).optional(),
    staleDays: z.number().int().min(1).max(365).optional(),
  });
  const broadcastSendSchema = broadcastPreviewSchema.extend({
    channels: z.object({
      email: z.boolean(),
      inApp: z.boolean(),
    }).refine((c) => c.email || c.inApp, "At least one channel required"),
    subject: z.string().min(1).max(150),
    body: z.string().min(1).max(5000),
  });

  type BroadcastRecipient = {
    userId: string | null;
    email: string | null;
    name: string;
  };

  async function resolveBroadcastRecipients(
    tenantId: number,
    audience: z.infer<typeof broadcastAudienceEnum>,
    locationIds: number[] | undefined,
    extras?: { offeringId?: number; customEmails?: string[]; staleDays?: number },
  ): Promise<BroadcastRecipient[]> {
    const { db } = await import("./db");
    const { tenantMembers, users, enrollments } = await import("@shared/schema");
    const { and, eq, inArray, sql } = await import("drizzle-orm");

    const out = new Map<string, BroadcastRecipient>();

    // Helper: append a recipient under a stable key (userId || email)
    const add = (r: BroadcastRecipient) => {
      const key = r.userId || (r.email ? `email:${r.email.toLowerCase()}` : null);
      if (!key) return;
      if (!out.has(key)) out.set(key, r);
    };

    if (audience === "CUSTOM_EMAIL_LIST") {
      const emails = (extras?.customEmails ?? []).map((e) => e.trim()).filter(Boolean);
      for (const email of emails) {
        // Resolve to a user only when that user is an active member of THIS
        // tenant. Otherwise treat as an email-only recipient so we never deliver
        // an in-app notification to a user from a different tenant.
        const rows = await db
          .select({ user: users })
          .from(users)
          .innerJoin(tenantMembers, eq(tenantMembers.userId, users.id))
          .where(
            and(
              eq(users.email, email),
              eq(tenantMembers.tenantId, tenantId),
              eq(tenantMembers.status, "ACTIVE" as any),
            ),
          )
          .limit(1);
        const user = rows[0]?.user;
        add({
          userId: user?.id ?? null,
          email,
          name: user ? `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || email : email,
        });
      }
      return Array.from(out.values());
    }

    if (audience === "ROSTER_OF_OFFERING") {
      if (!extras?.offeringId) return [];
      const enr = await db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.tenantId, tenantId),
            eq(enrollments.offeringId, extras.offeringId),
          ),
        );
      for (const e of enr) {
        add({
          userId: e.userId ?? null,
          email: e.email ?? null,
          name: `${e.firstName ?? ""} ${e.lastName ?? ""}`.trim() || e.email,
        });
        if (e.parentEmail) {
          add({ userId: null, email: e.parentEmail, name: e.parentName || `Parent of ${e.firstName}` });
        }
      }
      return Array.from(out.values());
    }

    if (audience === "STALE_CREDIT_STUDENTS") {
      const staleDays = extras?.staleDays ?? 30;
      const cutoff = new Date(Date.now() - staleDays * 86400000);
      const enr = await db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.tenantId, tenantId),
            inArray(enrollments.status, ["confirmed", "active", "in_progress"] as any),
          ),
        );
      for (const e of enr) {
        if (locationIds && locationIds.length > 0) {
          if (!e.locationId || !locationIds.includes(e.locationId)) continue;
        }
        const drive = await storage.getCreditBalance(e.id, "DRIVE");
        if (drive <= 0) continue;
        // Check last booking activity within staleDays — fall back to enrollment.updatedAt
        const lastTouched = (e as any).updatedAt ? new Date((e as any).updatedAt) : null;
        if (lastTouched && lastTouched > cutoff) continue;
        add({
          userId: e.userId ?? null,
          email: e.email ?? null,
          name: `${e.firstName ?? ""} ${e.lastName ?? ""}`.trim() || e.email,
        });
      }
      return Array.from(out.values());
    }

    if (audience === "ALL_ACTIVE_STUDENTS") {
      // Source: enrollments with confirmed/active/in_progress status
      const enr = await db
        .select()
        .from(enrollments)
        .where(
          and(
            eq(enrollments.tenantId, tenantId),
            inArray(enrollments.status, ["confirmed", "active", "in_progress"] as any),
          ),
        );
      for (const e of enr) {
        if (locationIds && locationIds.length > 0) {
          if (!e.locationId || !locationIds.includes(e.locationId)) continue;
        }
        add({
          userId: e.userId ?? null,
          email: e.email ?? null,
          name: `${e.firstName ?? ""} ${e.lastName ?? ""}`.trim() || e.email,
        });
      }
      return Array.from(out.values());
    }

    // Member-based audiences
    const roleMap: Record<string, string> = {
      ROLE_STUDENT: "student",
      ROLE_PARENT: "parent",
      ROLE_INSTRUCTOR: "instructor",
      ROLE_OFFICE_MANAGER: "office_manager",
      ROLE_TENANT_ADMIN: "tenant_admin",
    };
    const conditions: any[] = [
      eq(tenantMembers.tenantId, tenantId),
      eq(tenantMembers.status, "ACTIVE" as any),
    ];
    if (audience !== "ALL_MEMBERS") {
      const role = roleMap[audience];
      if (role) conditions.push(eq(tenantMembers.role, role as any));
    }
    const rows = await db
      .select({
        member: tenantMembers,
        user: users,
      })
      .from(tenantMembers)
      .leftJoin(users, eq(tenantMembers.userId, users.id))
      .where(and(...conditions));

    for (const row of rows) {
      const m = row.member;
      if (locationIds && locationIds.length > 0) {
        const scope = m.locationScope;
        if (scope !== "ALL") {
          const arr = Array.isArray(scope) ? scope : [];
          if (!arr.some((id) => locationIds.includes(id))) continue;
        }
      }
      const fn = row.user?.firstName || m.firstName || "";
      const ln = row.user?.lastName || m.lastName || "";
      const name = `${fn} ${ln}`.trim() || row.user?.email || m.emailInvited || "Member";
      add({
        userId: m.userId ?? null,
        email: row.user?.email || m.emailInvited || null,
        name,
      });
    }
    return Array.from(out.values());
  }

  app.post("/api/tenants/:tenantId/broadcasts/preview", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const actor = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const parsed = broadcastPreviewSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const recipients = await resolveBroadcastRecipients(
        tenantId,
        parsed.data.audience,
        parsed.data.locationIds,
        {
          offeringId: parsed.data.offeringId,
          customEmails: parsed.data.customEmails,
          staleDays: parsed.data.staleDays,
        },
      );
      res.json({
        recipientCount: recipients.length,
        emailCount: recipients.filter((r) => !!r.email).length,
        inAppCount: recipients.filter((r) => !!r.userId).length,
        sampleNames: recipients.slice(0, 5).map((r) => r.name),
      });
    } catch (err) {
      console.error("Failed to preview broadcast:", err);
      res.status(500).json({ message: "Failed to preview broadcast" });
    }
  });

  app.post("/api/tenants/:tenantId/broadcasts", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const actor = await storage.getTenantMember(tenantId, req.user.claims.sub);
      if (!actor || !["tenant_admin", "office_manager", "platform_admin"].includes(actor.role)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const parsed = broadcastSendSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid data", errors: parsed.error.errors });
      }
      const { audience, locationIds, channels, subject, body } = parsed.data;

      const recipients = await resolveBroadcastRecipients(tenantId, audience, locationIds, {
        offeringId: parsed.data.offeringId,
        customEmails: parsed.data.customEmails,
        staleDays: parsed.data.staleDays,
      });
      if (recipients.length === 0) {
        return res.status(400).json({ message: "No recipients match this audience." });
      }

      const tally = {
        sent: 0,
        skippedUnsubscribed: 0,
        skippedNoProvider: 0,
        failed: 0,
        noEmail: 0,
      };
      let notifications = 0;

      const { sendEmail } = await import("./email-service");

      for (const r of recipients) {
        if (channels.email) {
          if (!r.email) {
            tally.noEmail++;
          } else {
            try {
              const result = await sendEmail({
                tenantId,
                to: r.email,
                recipientUserId: r.userId,
                subject,
                body,
                actorUserId: req.user.claims.sub,
              });
              if (result.status === "sent") tally.sent++;
              else if (result.status === "skipped_unsubscribed") tally.skippedUnsubscribed++;
              else if (result.status === "skipped_no_provider") tally.skippedNoProvider++;
              else tally.failed++;
            } catch (e) {
              tally.failed++;
            }
          }
        }
        if (channels.inApp && r.userId) {
          // Defensive cross-tenant guard: even if a recipient slipped through
          // with a userId from a different tenant, never deliver an in-app
          // notification to a user who is not an active member of THIS tenant.
          const isMember = await storage.getTenantMember(tenantId, r.userId);
          if (!isMember) {
            continue;
          }
          try {
            await storage.createNotification({
              userId: r.userId,
              type: "ticket_update",
              title: subject,
              message: body.length > 240 ? body.substring(0, 237) + "..." : body,
              link: "/notifications",
              read: false,
            });
            notifications++;
          } catch (e) {
            // best-effort
          }
        }
      }

      try {
        await storage.createAuditEvent({
          tenantId,
          actorUserId: req.user.claims.sub,
          action: "BROADCAST_SENT",
          targetType: "TENANT",
          targetId: tenantId,
          details: {
            audience,
            locationIds: locationIds ?? null,
            channels,
            subjectPreview: subject.substring(0, 100),
            recipients: recipients.length,
            email: tally,
            notifications,
          },
        });
      } catch {}

      res.json({
        recipients: recipients.length,
        email: tally,
        notifications,
      });
    } catch (err) {
      console.error("Failed to send broadcast:", err);
      res.status(500).json({ message: "Failed to send broadcast" });
    }
  });

  return httpServer;
}

async function notifyPlatformTeam(title: string, message: string, link?: string) {
  try {
    const members = await db.select({ userId: platformMembers.userId }).from(platformMembers).where(eq(platformMembers.active, true));
    if (members.length === 0) return;
    const notifs = members.map((m) => ({
      userId: m.userId,
      type: "ticket_update",
      title,
      message,
      link: link || "/platform/tickets",
      read: false,
    }));
    await storage.createNotifications(notifs);
  } catch (error) {
    console.error("Error notifying platform team:", error);
  }
}

async function notifyUser(userId: string, title: string, message: string, link?: string) {
  try {
    await storage.createNotification({
      userId,
      type: "ticket_update",
      title,
      message,
      link: link || "/admin/tickets",
      read: false,
    });
  } catch (error) {
    console.error("Error notifying user:", error);
  }
}

function maskKey(key: string): string {
  if (key.length <= 8) return "****";
  return key.substring(0, 4) + "****" + key.substring(key.length - 4);
}

// Public enrollment status/receipt (SEC-3 follow-up). With an API key, the
// enrollment must belong to the key's school. Without one (same-origin), the
// caller must also send the checkout reference from the success URL
// (?ref=AA-7K3F9Q), so enrollment IDs can't be enumerated for names.
function canReadPublicEnrollment(req: Request, enrollment: { tenantId: number; reference: string | null }): boolean {
  if (req.apiKeyTenantId) return enrollment.tenantId === req.apiKeyTenantId;
  const ref = typeof req.query.ref === "string" ? req.query.ref.trim().toUpperCase() : "";
  return !!ref && !!enrollment.reference && enrollment.reference.toUpperCase() === ref;
}

async function findEnrollmentDirectly(id: number) {
  const { db } = await import("./db");
  const { enrollments } = await import("@shared/schema");
  const { eq } = await import("drizzle-orm");
  const [e] = await db.select().from(enrollments).where(eq(enrollments.id, id));
  return e;
}
