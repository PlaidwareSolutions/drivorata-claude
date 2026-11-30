import type { Express, RequestHandler } from "express";
import crypto from "crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { enrollmentAddOns, packageComponents, type AddOnComponent, type Enrollment, type EnrollmentAddOn, type Package } from "@shared/schema";
import { storage } from "../storage";
import { ROLE_GROUPS, canActOnEnrollment, requireTenantRole } from "../auth/tenant-access";
import { inScope, scopeFor } from "../auth/location-scope";
import { preferredCardProvider, startCardCheckout } from "../payments/card-checkout";
import { getRequestBaseUrl } from "../lib/request";
import { syncJourneySoon } from "../lib/journey";
import { enrollmentsForEmail } from "../slots/service";
import { studentFromToken } from "../slots/routes";

// SHOP-1: a student buys more (extra driving hours, a road test) for the
// enrollment they already have. The same add-on rules as checkout upsells
// decide what's offered; paying adds the hours to that enrollment (a
// PACKAGE_GRANT on it) instead of creating a new student record.

const BUYABLE = new Set(["confirmed", "active", "in_progress", "awaiting_approval", "completed"]);

export interface AddOnOffer {
  packageId: number;
  name: string;
  description: string | null;
  priceCents: number;
  components: AddOnComponent[];
  creditDrive: number;
  creditClassroom: number;
}

/** What an add-on package gives: its components, else its classroom/drive hours. */
async function contentsOf(pkg: Package): Promise<Pick<AddOnOffer, "components" | "creditDrive" | "creditClassroom">> {
  const rows = await db.select().from(packageComponents).where(eq(packageComponents.packageId, pkg.id));
  const classroom = pkg.creditClassroom || pkg.classroomHoursRequired || 0;
  const drive = pkg.creditDrive || pkg.driveHoursRequired || 0;
  let components: AddOnComponent[] = rows
    .filter((c) => c.type !== "STUDY_GUIDE" && c.type !== "ONLINE_PERMIT")
    .map((c) => ({ type: c.type, hours: c.type === "ROAD_TEST" ? Math.max(1, c.hours ?? 0) : c.hours ?? 0 }))
    .filter((c) => c.hours > 0);
  if (components.length === 0) {
    components = [
      ...(drive > 0 ? [{ type: "BTW_PRACTICE", hours: drive }] : []),
      ...(classroom > 0 ? [{ type: "IN_CLASS", hours: classroom }] : []),
    ];
  }
  const driveFromComponents = components.filter((c) => c.type.startsWith("BTW_") || c.type === "ROAD_TEST").reduce((n, c) => n + c.hours, 0);
  const classroomFromComponents = components.filter((c) => c.type === "IN_CLASS").reduce((n, c) => n + c.hours, 0);
  return { components, creditDrive: drive || driveFromComponents, creditClassroom: classroom || classroomFromComponents };
}

/** Add-ons this enrollment can buy now, priced for its location. */
export async function offersFor(tenantId: number, enrollment: Enrollment): Promise<AddOnOffer[]> {
  if (!enrollment.packageId || !BUYABLE.has(enrollment.status ?? "")) return [];
  const pkgs = await storage.listUpsellsForPackages(tenantId, [enrollment.packageId], enrollment.locationId ?? null);
  const out: AddOnOffer[] = [];
  for (const p of pkgs) {
    if (!p.active) continue;
    const c = await contentsOf(p);
    if (c.components.length === 0) continue;
    out.push({ packageId: p.id, name: p.name, description: p.description ?? null, priceCents: p.price ?? 0, ...c });
  }
  return out;
}

class ShopError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

async function newAddOn(tenantId: number, enrollment: Enrollment, packageId: number, createdBy: string): Promise<EnrollmentAddOn> {
  const offer = (await offersFor(tenantId, enrollment)).find((o) => o.packageId === packageId);
  if (!offer) throw new ShopError(404, "That isn't available for this enrollment.", "ADD_ON_NOT_AVAILABLE");
  const [row] = await db.insert(enrollmentAddOns).values({
    tenantId, enrollmentId: enrollment.id, packageId, packageName: offer.name, components: offer.components,
    creditDrive: offer.creditDrive, creditClassroom: offer.creditClassroom, amountCents: offer.priceCents,
    status: "PENDING", createdBy,
  }).returning();
  return row;
}

/**
 * Paid: add the hours to the enrollment. Idempotent, since only the update
 * from PENDING to APPLIED grants credits.
 */
export async function applyAddOn(tenantId: number, addOnId: number, paymentId: number): Promise<boolean> {
  const [won] = await db.update(enrollmentAddOns)
    .set({ status: "APPLIED", paymentId, appliedAt: new Date() })
    .where(and(eq(enrollmentAddOns.id, addOnId), eq(enrollmentAddOns.tenantId, tenantId), eq(enrollmentAddOns.status, "PENDING")))
    .returning();
  if (!won) return false;
  const entries = [
    ...(won.creditDrive > 0 ? [{ type: "DRIVE" as const, delta: won.creditDrive }] : []),
    ...(won.creditClassroom > 0 ? [{ type: "CLASSROOM" as const, delta: won.creditClassroom }] : []),
  ].map((e) => ({ tenantId, enrollmentId: won.enrollmentId, ...e, reason: "PACKAGE_GRANT" as const, refId: `add-on-${won.id}` }));
  if (entries.length) await storage.createCreditLedgerEntries(entries as any);
  await storage.createAuditEvent({
    tenantId, actorUserId: won.createdBy, action: "enrollment_add_on_applied", targetType: "enrollment", targetId: won.enrollmentId,
    details: { addOnId: won.id, packageId: won.packageId, paymentId, components: won.components },
  } as any).catch(() => {});
  syncJourneySoon(tenantId, won.enrollmentId);
  return true;
}

/** SHOP-1: a payment for an add-on carries { kind: "add_on", addOnId } in its metadata. */
export function addOnIdOf(metadata: unknown): number | null {
  const m = metadata as { kind?: unknown; addOnId?: unknown } | null;
  if (!m || m.kind !== "add_on") return null;
  const id = Number(m.addOnId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** The card processor; tests stand in for it. */
export const shopCheckout = {
  async processor(tenantId: number) {
    const settings = await storage.getTenantPaymentSettings(tenantId);
    const provider = preferredCardProvider(settings);
    return settings && provider ? { settings, provider } : null;
  },
  start: startCardCheckout,
};

async function startCheckout(req: any, tenantId: number, enrollment: Enrollment, packageId: number, actor: string, urls: { success: string; cancel: string }) {
  const proc = await shopCheckout.processor(tenantId);
  if (!proc) throw new ShopError(400, "Card payments aren't set up. Please buy this at the office.", "PAYMENT_PROVIDER_NOT_CONFIGURED");
  const addOn = await newAddOn(tenantId, enrollment, packageId, actor);
  if (addOn.amountCents <= 0) throw new ShopError(400, "This has no price; ask the office to add it.", "ADD_ON_NOT_AVAILABLE");
  const payment = await storage.createPayment({
    tenantId, enrollmentId: null, provider: proc.provider, status: "CREATED", amountCents: addOn.amountCents, currency: "USD",
    idempotencyKey: crypto.randomUUID(),
    metadataJson: { kind: "add_on", addOnId: addOn.id, enrollmentId: enrollment.id },
  } as any);
  await db.update(enrollmentAddOns).set({ paymentId: payment.id }).where(eq(enrollmentAddOns.id, addOn.id));
  const result = await shopCheckout.start(proc.provider, proc.settings, payment, {
    amountCents: addOn.amountCents, currency: "USD",
    description: `${addOn.packageName}${payment.reference ? ` (${payment.reference})` : ""}`,
    reference: payment.reference,
    customerEmail: enrollment.email,
    successUrl: withRef(urls.success, payment.reference),
    cancelUrl: urls.cancel,
    metadata: { tenantId: String(tenantId), paymentId: String(payment.id), reference: payment.reference ?? "", kind: "add_on" },
  });
  await storage.updatePayment(payment.id, { providerOrderId: result.providerOrderId, status: "PENDING" } as any);
  return { redirectUrl: result.redirectUrl, paymentId: payment.id, reference: payment.reference ?? null, addOnId: addOn.id, amountCents: addOn.amountCents };
}

/** The return URL carries the payment reference, so the page can ask for its status. */
export function withRef(url: string, reference: string | null | undefined): string {
  if (!reference) return url;
  const u = new URL(url);
  u.searchParams.set("ref", reference);
  return u.toString();
}

const sendError = (res: any, err: unknown, fallback: string) => {
  if (err instanceof ShopError) return res.status(err.status).json({ message: err.message, code: err.code });
  console.error(`[Shop] ${fallback}:`, err);
  return res.status(500).json({ message: fallback });
};

const history = async (tenantId: number, enrollmentId: number) =>
  (await db.select().from(enrollmentAddOns).where(and(eq(enrollmentAddOns.tenantId, tenantId), eq(enrollmentAddOns.enrollmentId, enrollmentId))))
    .filter((a) => a.status === "APPLIED")
    .map((a) => ({ id: a.id, packageName: a.packageName, components: a.components, amountCents: a.amountCents, appliedAt: a.appliedAt }));

const httpsUrl = z.string().url().max(2000).refine((u) => /^https:\/\//.test(u) || /^http:\/\/localhost[:/]/.test(u), "Use an https URL");

export function registerShopRoutes(app: Express, isAuthenticated: RequestHandler, requireApiKey: RequestHandler) {
  const ownEnrollment = async (req: any, res: any, tenantId: number, id: number) => {
    const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ANY);
    if (!access) return null;
    const enrollment = Number.isInteger(id) ? await storage.getEnrollmentById(id, tenantId) : undefined;
    if (!enrollment || !canActOnEnrollment(access, enrollment)) {
      res.status(404).json({ message: "Enrollment not found" });
      return null;
    }
    return enrollment;
  };

  // Student portal.
  app.get("/api/tenants/:tenantId/student/add-ons", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollment = await ownEnrollment(req, res, tenantId, Number(req.query.enrollmentId));
      if (!enrollment) return;
      res.json({ enrollmentId: enrollment.id, addOns: await offersFor(tenantId, enrollment), purchased: await history(tenantId, enrollment.id) });
    } catch (err) {
      sendError(res, err, "Failed to load add-ons");
    }
  });

  app.post("/api/tenants/:tenantId/student/add-ons/checkout", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const enrollment = await ownEnrollment(req, res, tenantId, Number(req.body?.enrollmentId));
      if (!enrollment) return;
      const back = `${getRequestBaseUrl(req)}/admin/my-bookings`;
      res.json(await startCheckout(req, tenantId, enrollment, Number(req.body?.packageId), req.user.claims.sub,
        { success: `${back}?addOnPaid=1`, cancel: `${back}?addOnCancelled=1` }));
    } catch (err) {
      sendError(res, err, "Could not start the payment");
    }
  });

  // Office: list, and sell one for cash at the desk.
  app.get("/api/tenants/:tenantId/enrollments/:id/add-ons", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      if (!(await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN))) return;
      const enrollment = await storage.getEnrollmentById(parseInt(req.params.id), tenantId);
      if (!enrollment || !inScope(await scopeFor(req, tenantId), enrollment.locationId)) return res.status(404).json({ message: "Enrollment not found" });
      res.json({ enrollmentId: enrollment.id, addOns: await offersFor(tenantId, enrollment), purchased: await history(tenantId, enrollment.id) });
    } catch (err) {
      sendError(res, err, "Failed to load add-ons");
    }
  });

  app.post("/api/tenants/:tenantId/enrollments/:id/add-ons/record-cash", isAuthenticated, async (req: any, res) => {
    try {
      const tenantId = parseInt(req.params.tenantId);
      const access = await requireTenantRole(req, res, tenantId, ROLE_GROUPS.ADMIN);
      if (!access) return;
      const enrollment = await storage.getEnrollmentById(parseInt(req.params.id), tenantId);
      if (!enrollment || !inScope(await scopeFor(req, tenantId), enrollment.locationId)) return res.status(404).json({ message: "Enrollment not found" });
      const addOn = await newAddOn(tenantId, enrollment, Number(req.body?.packageId), access.userId);
      const payment = await storage.createPayment({
        tenantId, enrollmentId: null, provider: "CASH", status: "COMPLETED", amountCents: addOn.amountCents, currency: "USD",
        receiverName: typeof req.body?.receiverName === "string" ? req.body.receiverName.slice(0, 120) : null,
        completedAt: new Date(),
        metadataJson: { kind: "add_on", addOnId: addOn.id, enrollmentId: enrollment.id, recordedBy: access.userId },
      } as any);
      await applyAddOn(tenantId, addOn.id, payment.id);
      res.status(201).json({ addOnId: addOn.id, paymentId: payment.id, amountCents: addOn.amountCents });
    } catch (err) {
      sendError(res, err, "Failed to record the sale");
    }
  });

  // Storefront (signed in with SCH-4's emailed code).
  const storefrontEnrollment = async (req: any, res: any, enrollmentId: unknown) => {
    const tenant = await storage.getTenantBySlug(req.params.slug);
    if (!tenant || !tenant.active) { res.status(404).json({ message: "School not found" }); return null; }
    const email = await studentFromToken(tenant.id, req.headers["x-student-token"] as string | undefined);
    if (!email) { res.status(401).json({ message: "Sign in again.", code: "STUDENT_SIGN_IN_REQUIRED" }); return null; }
    const enrollment = (await enrollmentsForEmail(tenant.id, email)).find((e) => e.id === Number(enrollmentId));
    if (!enrollment) { res.status(404).json({ message: "Enrollment not found" }); return null; }
    return { tenant, email, enrollment };
  };

  app.get("/api/public/tenant/:slug/student/add-ons", requireApiKey, async (req: any, res) => {
    try {
      const me = await storefrontEnrollment(req, res, req.query.enrollmentId);
      if (!me) return;
      res.json({ enrollmentId: me.enrollment.id, addOns: await offersFor(me.tenant.id, me.enrollment), purchased: await history(me.tenant.id, me.enrollment.id) });
    } catch (err) {
      sendError(res, err, "Failed to load add-ons");
    }
  });

  app.post("/api/public/tenant/:slug/student/add-ons/checkout", requireApiKey, async (req: any, res) => {
    try {
      const me = await storefrontEnrollment(req, res, req.body?.enrollmentId);
      if (!me) return;
      const success = req.body?.successUrl === undefined ? null : httpsUrl.safeParse(req.body.successUrl);
      const cancel = req.body?.cancelUrl === undefined ? null : httpsUrl.safeParse(req.body.cancelUrl);
      if ((success && !success.success) || (cancel && !cancel.success)) return res.status(400).json({ message: "successUrl and cancelUrl must be https URLs", code: "INVALID_DATA" });
      const base = `${getRequestBaseUrl(req)}/site/${me.tenant.slug}`;
      res.json(await startCheckout(req, me.tenant.id, me.enrollment, Number(req.body?.packageId), me.enrollment.userId ?? `storefront:${me.email}`, {
        success: success?.data ?? `${base}?addOnPaid=1`,
        cancel: cancel?.data ?? `${base}?addOnCancelled=1`,
      }));
    } catch (err) {
      sendError(res, err, "Could not start the payment");
    }
  });
}
