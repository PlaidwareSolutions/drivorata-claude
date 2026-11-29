// FIX-5: promotions that take money off at checkout.
//
// A promotion matches a line when it is active, inside its validFrom /
// validUntil window, at the buyer's location (or has no location), for the
// line's package, and either has no code or the buyer entered its code.
// NONE promotions never discount; they stay banner-only. When several match,
// the one that saves the buyer the most wins. maxRedemptions counts completed
// payments that used the promotion.

import { and, eq, sql } from "drizzle-orm";
import { db } from "../db";
import { payments, promotions, type Promotion } from "@shared/schema";

export interface PricedLine {
  packageId: number;
  listPriceCents: number;
  promotionId: number | null;
  discountCents: number;
  netPriceCents: number;
  /** True when a promotion with the buyer's code could discount this line. */
  codeApplies: boolean;
}

export function normalizePromoCode(code: string | null | undefined): string | null {
  const c = (code ?? "").trim().toUpperCase();
  return c ? c : null;
}

export function promotionAppliesToPackage(p: Pick<Promotion, "appliesToPackageIds" | "packageId">, packageId: number): boolean {
  const ids = Array.isArray(p.appliesToPackageIds) ? p.appliesToPackageIds.filter(Number.isInteger) : [];
  if (ids.length > 0) return ids.includes(packageId);
  if (p.packageId != null) return p.packageId === packageId;
  return true;
}

export function discountFor(p: Pick<Promotion, "discountType" | "discountValue">, listPriceCents: number): number {
  const price = Math.max(0, listPriceCents | 0);
  const value = Math.max(0, p.discountValue ?? 0);
  if (p.discountType === "PERCENT") return Math.min(price, Math.round((price * Math.min(value, 100)) / 100));
  if (p.discountType === "FIXED") return Math.min(price, value);
  return 0;
}

/**
 * Pure matcher: the promotions (already loaded, with their redemption counts)
 * that can discount this line.
 */
export function isPromotionEligible(
  p: Promotion,
  ctx: { packageId: number; locationId: number | null; code: string | null; now: Date; redemptions: number },
): boolean {
  if (!p.active || p.discountType === "NONE" || (p.discountValue ?? 0) <= 0) return false;
  if (p.validFrom && ctx.now < new Date(p.validFrom)) return false;
  if (p.validUntil && ctx.now > new Date(p.validUntil)) return false;
  if (p.locationId != null && p.locationId !== ctx.locationId) return false;
  const promoCode = normalizePromoCode(p.code);
  if (promoCode && promoCode !== ctx.code) return false;
  if (p.maxRedemptions != null && ctx.redemptions >= p.maxRedemptions) return false;
  return promotionAppliesToPackage(p, ctx.packageId);
}

export function bestPromotion(
  candidates: Promotion[],
  line: { packageId: number; listPriceCents: number },
  ctx: { locationId: number | null; code: string | null; now: Date; redemptions: Map<number, number> },
): { promotion: Promotion; discountCents: number } | null {
  let best: { promotion: Promotion; discountCents: number } | null = null;
  for (const p of candidates) {
    if (!isPromotionEligible(p, { ...ctx, packageId: line.packageId, redemptions: ctx.redemptions.get(p.id) ?? 0 })) continue;
    const d = discountFor(p, line.listPriceCents);
    if (d <= 0) continue;
    if (!best || d > best.discountCents || (d === best.discountCents && p.sortOrder < best.promotion.sortOrder)) {
      best = { promotion: p, discountCents: d };
    }
  }
  return best;
}

async function loadCandidates(tenantId: number): Promise<{ list: Promotion[]; redemptions: Map<number, number> }> {
  const list = await db.select().from(promotions).where(and(
    eq(promotions.tenantId, tenantId),
    eq(promotions.active, true),
    sql`${promotions.discountType} <> 'NONE'`,
  ));
  const redemptions = new Map<number, number>();
  const limited = list.filter((p) => p.maxRedemptions != null).map((p) => p.id);
  // A cart payment can use several promotions: the first is on
  // payments.promotion_id and all of them are in metadata promotionIds.
  for (const id of limited) {
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(payments).where(and(
      eq(payments.tenantId, tenantId),
      eq(payments.status, "COMPLETED"),
      sql`(${payments.promotionId} = ${id} OR ${payments.metadataJson}->'promotionIds' @> ${JSON.stringify([id])}::jsonb)`,
    ));
    redemptions.set(id, Number(row?.n ?? 0));
  }
  return { list, redemptions };
}

/** Prices each line with its best promotion. */
export async function priceLines(
  tenantId: number,
  lines: Array<{ packageId: number; listPriceCents: number }>,
  opts: { locationId: number | null; code?: string | null; now?: Date },
): Promise<PricedLine[]> {
  const { list, redemptions } = lines.length ? await loadCandidates(tenantId) : { list: [], redemptions: new Map() };
  const ctx = { locationId: opts.locationId, code: normalizePromoCode(opts.code), now: opts.now ?? new Date(), redemptions };
  return lines.map((l) => {
    const best = bestPromotion(list, l, ctx);
    const discountCents = best?.discountCents ?? 0;
    const codeApplies = ctx.code != null && list.some((p) =>
      normalizePromoCode(p.code) === ctx.code &&
      isPromotionEligible(p, { ...ctx, packageId: l.packageId, redemptions: redemptions.get(p.id) ?? 0 }) &&
      discountFor(p, l.listPriceCents) > 0);
    return {
      packageId: l.packageId,
      listPriceCents: l.listPriceCents,
      promotionId: best?.promotion.id ?? null,
      discountCents,
      netPriceCents: l.listPriceCents - discountCents,
      codeApplies,
    };
  });
}

/** True when `code` names an active, in-window promotion of this school. */
export async function promoCodeExists(tenantId: number, code: string, now = new Date()): Promise<boolean> {
  const c = normalizePromoCode(code);
  if (!c) return false;
  const rows = await db.select().from(promotions).where(and(
    eq(promotions.tenantId, tenantId),
    eq(promotions.active, true),
    sql`upper(${promotions.code}) = ${c}`,
  ));
  return rows.some((p) => (!p.validFrom || now >= new Date(p.validFrom)) && (!p.validUntil || now <= new Date(p.validUntil)));
}

/** Totals for the payment row: the first promotion used, every one used, and the summed discount. */
export function paymentPromotion(lines: PricedLine[]): { promotionId: number | null; promotionIds: number[]; discountCents: number } {
  const discountCents = lines.reduce((s, l) => s + l.discountCents, 0);
  const promotionIds = Array.from(new Set(lines.map((l) => l.promotionId).filter((x): x is number => x != null)));
  return { promotionId: promotionIds[0] ?? null, promotionIds, discountCents };
}

/**
 * Error code for a buyer-entered promo code: unknown or expired, or valid but
 * not usable on any of these lines. Null when no code was entered or it applies.
 */
export async function promoCodeError(
  tenantId: number,
  code: string | null,
  lines: PricedLine[],
): Promise<"PROMO_CODE_INVALID" | "PROMO_CODE_NOT_APPLICABLE" | null> {
  if (!code) return null;
  if (!(await promoCodeExists(tenantId, code))) return "PROMO_CODE_INVALID";
  return lines.some((l) => l.codeApplies) ? null : "PROMO_CODE_NOT_APPLICABLE";
}

/** Payment metadata for the promotions used (empty when none). */
export function promotionMetadata(
  used: { promotionIds: number[]; discountCents: number },
  code: string | null,
): Record<string, unknown> {
  if (used.discountCents <= 0) return code ? { promoCode: code } : {};
  return { promotionIds: used.promotionIds, discountCents: String(used.discountCents), ...(code ? { promoCode: code } : {}) };
}
