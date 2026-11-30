// FEE-2: pay owed fees (FEE-1 student charges) by card, from the in-app
// student portal or a storefront account. One checkout pays every OWED charge
// on one enrollment; completeProviderPayment marks them PAID.

import type { Express, RequestHandler } from "express";
import crypto from "crypto";
import { z } from "zod";
import type { Enrollment, StudentCharge } from "@shared/schema";
import { storage } from "../storage";
import { getRequestBaseUrl } from "../lib/request";
import { enrollmentsForEmail } from "../slots/service";
import { studentFromToken } from "../slots/routes";
import { familyFor } from "../family";
import { shopCheckout, withRef } from "./add-ons";

export class ChargeError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

export interface ChargesCheckout { redirectUrl: string; paymentId: number; reference: string | null; amountCents: number }

/** Start a card checkout for every OWED charge on this enrollment. */
export async function startChargesCheckout(tenantId: number, enrollment: Enrollment, urls: { success: string; cancel: string }): Promise<ChargesCheckout> {
  const owed = await storage.listCharges(tenantId, { enrollmentIds: [enrollment.id], status: "OWED" });
  if (owed.length === 0) throw new ChargeError(400, "Nothing owed", "NOTHING_OWED");
  const proc = await shopCheckout.processor(tenantId);
  if (!proc) throw new ChargeError(400, "Card payments aren't set up. Please pay at the office.", "PAYMENT_PROVIDER_NOT_CONFIGURED");
  const amountCents = owed.reduce((n, c) => n + c.amountCents, 0);
  const payment = await storage.createPayment({
    tenantId, enrollmentId: null, provider: proc.provider, status: "CREATED", amountCents, currency: "USD",
    idempotencyKey: crypto.randomUUID(),
    metadataJson: { kind: "charges", chargeIds: owed.map((c) => c.id), enrollmentId: enrollment.id },
  } as any);
  const result = await shopCheckout.start(proc.provider, proc.settings, payment, {
    amountCents, currency: "USD",
    description: `Fees${payment.reference ? ` (${payment.reference})` : ""}`,
    reference: payment.reference,
    customerEmail: enrollment.email,
    successUrl: withRef(urls.success, payment.reference),
    cancelUrl: urls.cancel,
    metadata: { tenantId: String(tenantId), paymentId: String(payment.id), reference: payment.reference ?? "", kind: "charges" },
  });
  await storage.updatePayment(payment.id, { providerOrderId: result.providerOrderId, status: "PENDING" } as any);
  return { redirectUrl: result.redirectUrl, paymentId: payment.id, reference: payment.reference ?? null, amountCents };
}

/** Enrollments whose program is already running; a pending one pays through its own checkout. */
const BALANCE_PAYABLE = new Set(["confirmed", "active", "in_progress", "awaiting_approval", "completed"]);

/** What's left of the program prices for the child this enrollment belongs to (the family view's figure). */
export async function programBalanceCents(tenantId: number, email: string, enrollment: Enrollment): Promise<number> {
  if (!BALANCE_PAYABLE.has(enrollment.status ?? "")) return 0;
  const child = (await familyFor(tenantId, email)).children.find((c) => c.enrollments.some((e) => e.id === enrollment.id));
  return child?.tuitionCents ?? 0;
}

/**
 * FEE-2: pay what's left of a child's program prices by card. The amount is
 * the family view's tuitionCents for the child this enrollment belongs to;
 * the payment is tied to the enrollment, so every balance (family view,
 * Students list, Money) counts it. Completing it activates nothing: the
 * enrollment is already running.
 */
export async function startBalanceCheckout(tenantId: number, email: string, enrollment: Enrollment, urls: { success: string; cancel: string }): Promise<ChargesCheckout> {
  if (!BALANCE_PAYABLE.has(enrollment.status ?? "")) throw new ChargeError(400, "Nothing owed", "NOTHING_OWED");
  const child = (await familyFor(tenantId, email)).children.find((c) => c.enrollments.some((e) => e.id === enrollment.id));
  const amountCents = child?.tuitionCents ?? 0;
  if (amountCents <= 0) throw new ChargeError(400, "Nothing owed", "NOTHING_OWED");
  const proc = await shopCheckout.processor(tenantId);
  if (!proc) throw new ChargeError(400, "Card payments aren't set up. Please pay at the office.", "PAYMENT_PROVIDER_NOT_CONFIGURED");
  const payment = await storage.createPayment({
    tenantId, enrollmentId: enrollment.id, provider: proc.provider, status: "CREATED", amountCents, currency: "USD",
    idempotencyKey: crypto.randomUUID(),
    metadataJson: { kind: "balance", enrollmentId: enrollment.id },
  } as any);
  const result = await shopCheckout.start(proc.provider, proc.settings, payment, {
    amountCents, currency: "USD",
    description: `Program balance${payment.reference ? ` (${payment.reference})` : ""}`,
    reference: payment.reference,
    customerEmail: enrollment.email,
    successUrl: withRef(urls.success, payment.reference),
    cancelUrl: urls.cancel,
    metadata: { tenantId: String(tenantId), paymentId: String(payment.id), reference: payment.reference ?? "", kind: "balance" },
  });
  await storage.updatePayment(payment.id, { providerOrderId: result.providerOrderId, status: "PENDING" } as any);
  return { redirectUrl: result.redirectUrl, paymentId: payment.id, reference: payment.reference ?? null, amountCents };
}

/** What a family sees: no office notes or staff ids. */
export const publicCharge = (c: StudentCharge, studentName: string | null) => ({
  id: c.id, enrollmentId: c.enrollmentId, studentName, type: c.type, description: c.description,
  amountCents: c.amountCents, status: c.status, createdAt: c.createdAt, paidAt: c.paidAt, waivedAt: c.waivedAt,
});

const httpsUrl = z.string().url().max(2000).refine((u) => /^https:\/\//.test(u) || /^http:\/\/localhost[:/]/.test(u), "Use an https URL");

const sendError = (res: any, err: unknown, fallback: string) => {
  if (err instanceof ChargeError) return res.status(err.status).json({ message: err.message, code: err.code });
  console.error(`[Charges] ${fallback}:`, err);
  return res.status(500).json({ message: fallback });
};

/** The storefront's return URLs (https), or the school's page on drivorata.com. Null after a 400. */
function returnUrls(req: any, res: any, slug: string, what: "fees" | "balance"): { success: string; cancel: string } | null {
  const success = req.body?.successUrl === undefined ? null : httpsUrl.safeParse(req.body.successUrl);
  const cancel = req.body?.cancelUrl === undefined ? null : httpsUrl.safeParse(req.body.cancelUrl);
  if ((success && !success.success) || (cancel && !cancel.success)) {
    res.status(400).json({ message: "successUrl and cancelUrl must be https URLs", code: "INVALID_DATA" });
    return null;
  }
  const base = `${getRequestBaseUrl(req)}/site/${slug}`;
  return { success: success?.data ?? `${base}?${what}Paid=1`, cancel: cancel?.data ?? `${base}?${what}Cancelled=1` };
}

export function registerStorefrontChargeRoutes(app: Express, requireApiKey: RequestHandler) {
  const signedIn = async (req: any, res: any) => {
    const tenant = await storage.getTenantBySlug(req.params.slug);
    if (!tenant || !tenant.active) { res.status(404).json({ message: "School not found" }); return null; }
    const email = await studentFromToken(tenant.id, req.headers["x-student-token"] as string | undefined);
    if (!email) { res.status(401).json({ message: "Sign in again.", code: "STUDENT_SIGN_IN_REQUIRED" }); return null; }
    return { tenant, email, enrollments: await enrollmentsForEmail(tenant.id, email) };
  };

  // Every fee on the family's enrollments, newest first.
  app.get("/api/public/tenant/:slug/student/charges", requireApiKey, async (req: any, res) => {
    try {
      const me = await signedIn(req, res);
      if (!me) return;
      const names = new Map(me.enrollments.map((e) => [e.id, `${e.firstName ?? ""} ${e.lastName ?? ""}`.trim() || null]));
      const rows = me.enrollments.length ? await storage.listCharges(me.tenant.id, { enrollmentIds: me.enrollments.map((e) => e.id) }) : [];
      rows.sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
      res.json({
        charges: rows.map((c) => publicCharge(c, names.get(c.enrollmentId) ?? null)),
        owedCents: rows.filter((c) => c.status === "OWED").reduce((n, c) => n + c.amountCents, 0),
      });
    } catch (err) {
      sendError(res, err, "Failed to load fees");
    }
  });

  app.post("/api/public/tenant/:slug/student/balance/checkout", requireApiKey, async (req: any, res) => {
    try {
      const me = await signedIn(req, res);
      if (!me) return;
      const enrollment = me.enrollments.find((e) => e.id === Number(req.body?.enrollmentId));
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      const urls = returnUrls(req, res, me.tenant.slug, "balance");
      if (!urls) return;
      res.json(await startBalanceCheckout(me.tenant.id, me.email, enrollment, urls));
    } catch (err) {
      sendError(res, err, "Could not start the payment");
    }
  });

  app.post("/api/public/tenant/:slug/student/charges/checkout", requireApiKey, async (req: any, res) => {
    try {
      const me = await signedIn(req, res);
      if (!me) return;
      const enrollment = me.enrollments.find((e) => e.id === Number(req.body?.enrollmentId));
      if (!enrollment) return res.status(404).json({ message: "Enrollment not found" });
      const urls = returnUrls(req, res, me.tenant.slug, "fees");
      if (!urls) return;
      res.json(await startChargesCheckout(me.tenant.id, enrollment, urls));
    } catch (err) {
      sendError(res, err, "Could not start the payment");
    }
  });
}
