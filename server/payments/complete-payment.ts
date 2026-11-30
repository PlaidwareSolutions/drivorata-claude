import { and, eq, ne } from "drizzle-orm";
import { db } from "../db";
import { payments } from "@shared/schema";
import { storage } from "../storage";
import { activateCart, activateEnrollment, type ActivationOptions } from "./activation-service";
import { syncJourneySoon } from "../lib/journey";

// The one way a provider payment becomes COMPLETED: the Stripe webhook, the
// reconciliation job and admin recovery all come through here. The status
// change is a single conditional UPDATE, so when the webhook and the job see
// the same payment at once only one of them activates it.

export interface CompletionDetails {
  providerPaymentId: string | null;
  completedAt?: Date | null;
  raw?: unknown;
}

export interface CompletionResult {
  completed: boolean;
  alreadyCompleted?: boolean;
  enrollmentIds: number[];
  /** FEE-1: charges this payment settled. */
  chargeIds?: number[];
  errors?: string[];
}

/** FEE-1: a payment for owed charges carries { kind: "charges", chargeIds } in its metadata. */
export function chargeIdsOf(metadata: unknown): number[] | null {
  const m = metadata as { kind?: unknown; chargeIds?: unknown } | null;
  if (!m || m.kind !== "charges" || !Array.isArray(m.chargeIds)) return null;
  return m.chargeIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
}

export async function completeProviderPayment(
  paymentId: number,
  details: CompletionDetails,
  opts: ActivationOptions = {},
): Promise<CompletionResult> {
  const [won] = await db
    .update(payments)
    .set({
      status: "COMPLETED",
      providerPaymentId: details.providerPaymentId,
      completedAt: details.completedAt ?? new Date(),
      updatedAt: new Date(),
      ...(details.raw !== undefined ? { rawProviderJson: details.raw } : {}),
    } as any)
    .where(and(eq(payments.id, paymentId), ne(payments.status, "COMPLETED")))
    .returning();
  if (!won) return { completed: false, alreadyCompleted: true, enrollmentIds: [] };

  const chargeIds = chargeIdsOf(won.metadataJson);
  if (chargeIds) {
    const paid = await storage.markChargesPaid(won.tenantId, chargeIds, won.id);
    if (paid.length !== chargeIds.length) {
      // Waived or paid another way meanwhile: the money arrived anyway, so the office must refund or credit it.
      console.error(`[Payments] payment ${won.id} settled ${paid.length} of ${chargeIds.length} charges; the rest were no longer owed`);
    }
    return { completed: true, enrollmentIds: [], chargeIds: paid.map((c) => c.id) };
  }

  // SHOP-1: hours bought for an existing enrollment.
  const meta = won.metadataJson as { kind?: unknown; addOnId?: unknown } | null;
  if (meta?.kind === "add_on") {
    const { applyAddOn, addOnIdOf } = await import("../shop/add-ons");
    const addOnId = addOnIdOf(meta);
    const applied = addOnId ? await applyAddOn(won.tenantId, addOnId, won.id) : false;
    if (!applied) console.error(`[Payments] payment ${won.id} is for add-on ${addOnId}, which was already applied or not found`);
    const enrollmentId = Number((meta as any).enrollmentId);
    return { completed: true, enrollmentIds: Number.isInteger(enrollmentId) ? [enrollmentId] : [] };
  }

  // FEE-2: what's left of a program price, for an enrollment that is already
  // running. The payment row is the record; there is nothing to activate.
  if ((won.metadataJson as { kind?: unknown } | null)?.kind === "balance") {
    if (won.enrollmentId) syncJourneySoon(won.tenantId, won.enrollmentId);
    return { completed: true, enrollmentIds: won.enrollmentId ? [won.enrollmentId] : [] };
  }

  // A Stripe Checkout page stays payable for 24h, but the expiry job gives up
  // on a single-package enrollment after expireAfterHours. Paying late must
  // still enrol the customer, so bring the enrollment back first.
  if (won.enrollmentId) {
    const enrollment = await storage.getEnrollmentById(won.enrollmentId, won.tenantId);
    if (enrollment?.status === "expired") {
      await storage.updateEnrollment(enrollment.id, enrollment.tenantId, { status: "pending_payment" } as any);
    }
  }

  if (won.cartId) {
    const r = await activateCart(won.id, opts);
    if (!r.ok) console.error(`[Payments] cart activation errors for payment ${won.id}:`, r.errors);
    return { completed: true, enrollmentIds: r.enrollmentIds, errors: r.errors };
  }
  if (won.enrollmentId) {
    const r = await activateEnrollment(won.enrollmentId, won.id, opts);
    if (!r.ok) console.error(`[Payments] enrollment activation failed for payment ${won.id}:`, r.error);
    return { completed: true, enrollmentIds: r.ok ? [r.enrollmentId] : [], errors: r.ok ? undefined : [r.error || "Activation failed"] };
  }
  console.error(`[Payments] payment ${won.id} has neither cartId nor enrollmentId`);
  return { completed: true, enrollmentIds: [], errors: ["Payment has no cart or enrollment"] };
}

/**
 * FEE-1: the office takes cash for owed charges. Records a COMPLETED cash
 * payment and settles the charges with it, like a provider payment would.
 */
export async function recordCashForCharges(params: {
  tenantId: number;
  enrollmentId: number;
  chargeIds: number[];
  amountCents: number;
  receiverName: string | null;
  actorUserId: string;
}): Promise<{ paymentId: number; chargeIds: number[] }> {
  const payment = await storage.createPayment({
    tenantId: params.tenantId,
    enrollmentId: null,
    provider: "CASH",
    status: "COMPLETED",
    amountCents: params.amountCents,
    currency: "USD",
    receiverName: params.receiverName,
    completedAt: new Date(),
    metadataJson: { kind: "charges", chargeIds: params.chargeIds, enrollmentId: params.enrollmentId, recordedBy: params.actorUserId },
  } as any);
  const paid = await storage.markChargesPaid(params.tenantId, params.chargeIds, payment.id);
  return { paymentId: payment.id, chargeIds: paid.map((c) => c.id) };
}

/**
 * Cash at the office toward what's left of a program price (the same
 * "balance" a family can pay by card). Recorded COMPLETED at once, like cash
 * for fees: the office has the money in hand. Partial amounts are fine.
 */
export async function recordCashForBalance(params: {
  tenantId: number;
  enrollmentId: number;
  amountCents: number;
  receiverName: string | null;
  actorUserId: string;
}): Promise<{ paymentId: number; reference: string | null }> {
  const payment = await storage.createPayment({
    tenantId: params.tenantId,
    enrollmentId: params.enrollmentId,
    provider: "CASH",
    status: "COMPLETED",
    amountCents: params.amountCents,
    currency: "USD",
    receiverName: params.receiverName,
    completedAt: new Date(),
    metadataJson: { kind: "balance", enrollmentId: params.enrollmentId, recordedBy: params.actorUserId },
  } as any);
  syncJourneySoon(params.tenantId, params.enrollmentId);
  return { paymentId: payment.id, reference: payment.reference ?? null };
}
