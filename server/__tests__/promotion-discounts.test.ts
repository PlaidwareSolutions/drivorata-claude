// FIX-5: promotions discount at checkout.
process.env.TEST_AUTH_BYPASS = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-secret-fix5";
process.env.NODE_ENV = process.env.NODE_ENV || "test";

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer, type Server } from "http";
import { AddressInfo } from "net";
import { eq, inArray } from "drizzle-orm";

import { registerRoutes } from "../routes";
import { db } from "../db";
import { activateCart } from "../payments/activation-service";
import { storage } from "../storage";
import {
  tenants,
  packages,
  locations,
  carts,
  cartItems,
  enrollments,
  payments,
  promotions,
  tenantPaymentSettings,
  type Promotion,
} from "@shared/schema";
import {
  __setStripeCheckoutSessionForTests,
  __resetStripeCheckoutSessionForTests,
  type StripeStartInput,
} from "../payments/stripe-adapter";
import { bestPromotion, discountFor } from "../lib/promotions";

let server: Server;
let baseUrl: string;
let tenantId: number;
let slug: string;
let loc1: number;
let loc2: number;
let teen: number;
let roadTest: number;
let teenAtLoc2Promo: number;
const stripeCalls: StripeStartInput[] = [];

const student = { firstName: "Promo", lastName: "Student", email: "promo.student@example.com" };
const DAY = 86400000;

before(async () => {
  const app = express();
  app.use(express.json());
  server = createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve) => server.listen({ port: 0, host: "127.0.0.1" }, () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  slug = `fix5-${Date.now()}`;
  const [t] = await db.insert(tenants).values({ name: "Promo School", slug }).returning();
  tenantId = t.id;
  await db.insert(tenantPaymentSettings).values({
    tenantId, stripeEnabled: true, stripeSecretKey: "sk_test_fake_fix5", cashEnabled: true,
  });
  const [a] = await db.insert(locations).values({ tenantId, name: "Plano", address: "1 A St", city: "Plano", state: "TX", zip: "75023" }).returning();
  const [b] = await db.insert(locations).values({ tenantId, name: "Frisco", address: "2 B St", city: "Frisco", state: "TX", zip: "75035" }).returning();
  loc1 = a.id;
  loc2 = b.id;
  const [p1] = await db.insert(packages).values({
    tenantId, name: "Teen", price: 50000, classroomHoursRequired: 0, driveHoursRequired: 0, active: true, locationScopeMode: "ALL_LOCATIONS",
  }).returning();
  const [p2] = await db.insert(packages).values({
    tenantId, name: "Road Test", price: 9000, classroomHoursRequired: 0, driveHoursRequired: 0, active: true, locationScopeMode: "ALL_LOCATIONS",
  }).returning();
  teen = p1.id;
  roadTest = p2.id;

  // The acceptance case: 10% off Teen at location 2.
  const [promo] = await db.insert(promotions).values({
    tenantId, locationId: loc2, packageId: teen, headline: "10% off Teen", description: "Frisco only", badgeText: "10% OFF",
    discountType: "PERCENT", discountValue: 10, validFrom: new Date(Date.now() - DAY), validUntil: new Date(Date.now() + 30 * DAY),
  }).returning();
  teenAtLoc2Promo = promo.id;
  // Banner-only promotion on Road Test: never discounts.
  await db.insert(promotions).values({
    tenantId, packageId: roadTest, headline: "Road tests", description: "banner", badgeText: "NEW",
    discountType: "NONE", discountValue: 0,
  });

  let n = 0;
  __setStripeCheckoutSessionForTests(async (input) => {
    stripeCalls.push(input);
    return { sessionId: `cs_fix5_${++n}`, redirectUrl: "https://stripe.test/checkout" };
  });
});

after(async () => {
  __resetStripeCheckoutSessionForTests();
  try {
    await db.delete(payments).where(eq(payments.tenantId, tenantId));
    const cartIds = (await db.select({ id: carts.id }).from(carts).where(eq(carts.tenantId, tenantId))).map((c) => c.id);
    if (cartIds.length) await db.delete(cartItems).where(inArray(cartItems.cartId, cartIds));
    await db.delete(enrollments).where(eq(enrollments.tenantId, tenantId));
    await db.delete(carts).where(eq(carts.tenantId, tenantId));
    await db.delete(promotions).where(eq(promotions.tenantId, tenantId));
    await db.delete(packages).where(eq(packages.tenantId, tenantId));
    await db.delete(locations).where(eq(locations.tenantId, tenantId));
    await db.delete(tenantPaymentSettings).where(eq(tenantPaymentSettings.tenantId, tenantId));
    await db.delete(tenants).where(eq(tenants.id, tenantId));
  } catch (e) {
    console.error("teardown error:", e);
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function post(path: string, body: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const startExpress = (extra: Record<string, unknown>) =>
  post(`/api/public/tenant/${slug}/checkout/start`, { provider: "STRIPE", packageId: teen, student, ...extra });

async function newCart(items: Array<{ packageId: number; locationId?: number }>) {
  const cart = (await post(`/api/public/tenant/${slug}/cart`, {})).body;
  for (const it of items) {
    const r = await post(`/api/public/cart/${cart.id}/items`, it);
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  return cart.id as string;
}

test("discount math: percent rounds, fixed never goes below zero, NONE is zero", () => {
  assert.equal(discountFor({ discountType: "PERCENT", discountValue: 10 }, 12345), 1235);
  assert.equal(discountFor({ discountType: "FIXED", discountValue: 9999 }, 5000), 5000);
  assert.equal(discountFor({ discountType: "NONE", discountValue: 50 }, 5000), 0);
  const base = { active: true, validFrom: null, validUntil: null, locationId: null, packageId: null, appliesToPackageIds: null, code: null, maxRedemptions: null, sortOrder: 0 };
  const best = bestPromotion(
    [
      { ...base, id: 1, discountType: "PERCENT", discountValue: 10 } as Promotion,
      { ...base, id: 2, discountType: "FIXED", discountValue: 7000 } as Promotion,
      { ...base, id: 3, discountType: "FIXED", discountValue: 9000, code: "SECRET" } as Promotion,
    ],
    { packageId: 1, listPriceCents: 50000 },
    { locationId: null, code: null, now: new Date(), redemptions: new Map() },
  );
  assert.equal(best?.promotion.id, 2, "the biggest saving without a code wins");
});

test("10% Teen promotion charges 90% at location 2", async () => {
  const before = stripeCalls.length;
  const r = await startExpress({ locationId: loc2 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.subtotalCents, 45000);
  assert.equal(r.body.discountCents, 5000);
  assert.equal(r.body.promotionId, teenAtLoc2Promo);
  assert.equal(r.body.totalCents, 45000);
  assert.equal(stripeCalls[before].amountCents, 45000);

  const [p] = await db.select().from(payments).where(eq(payments.id, r.body.paymentId));
  assert.equal(p.amountCents, 45000);
  assert.equal(p.discountCents, 5000);
  assert.equal(p.promotionId, teenAtLoc2Promo);
  const [e] = await db.select().from(enrollments).where(eq(enrollments.id, r.body.enrollmentId));
  assert.equal(e.priceSnapshotCents, 45000);
  assert.equal(e.discountCents, 5000);
  assert.equal(e.promotionId, teenAtLoc2Promo);

  const receipt = await (await fetch(`${baseUrl}/api/public/enrollments/${e.id}/receipt?ref=${encodeURIComponent(r.body.reference)}`)).json();
  assert.equal(receipt.totals.discountCents, 5000);
  assert.equal(receipt.items[0].discountCents, 5000);
});

test("the same package is full price at location 1", async () => {
  const r = await startExpress({ locationId: loc1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.subtotalCents, 50000);
  assert.equal(r.body.discountCents, 0);
  assert.equal(r.body.promotionId, null);
});

test("a storefront request with no code and no discount promotion is unchanged", async () => {
  const r = await post(`/api/public/tenant/${slug}/checkout/start`, { provider: "STRIPE", packageId: roadTest, student });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.subtotalCents, 9000, "a banner-only (NONE) promotion takes nothing off");
  assert.equal(r.body.totalCents, r.body.subtotalCents + r.body.serviceFeeCents);
  assert.equal(r.body.discountCents, 0);
  const [p] = await db.select().from(payments).where(eq(payments.id, r.body.paymentId));
  assert.equal((p.metadataJson as any).promotionIds, undefined);
});

test("the promotion stops after validUntil", async () => {
  await db.update(promotions).set({ validUntil: new Date(Date.now() - 1000) }).where(eq(promotions.id, teenAtLoc2Promo));
  try {
    const r = await startExpress({ locationId: loc2 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.subtotalCents, 50000);
    assert.equal(r.body.discountCents, 0);
  } finally {
    await db.update(promotions).set({ validUntil: new Date(Date.now() + 30 * DAY) }).where(eq(promotions.id, teenAtLoc2Promo));
  }
});

test("promo codes: invalid code is refused, valid code re-prices the cart and the activated enrollment", async () => {
  const [coded] = await db.insert(promotions).values({
    tenantId, headline: "$50 off", description: "code", badgeText: "CODE",
    discountType: "FIXED", discountValue: 5000, code: "SAVE50", appliesToPackageIds: [teen],
  }).returning();
  try {
    const cartId = await newCart([{ packageId: teen, locationId: loc1 }, { packageId: roadTest }]);

    const bad = await post(`/api/public/cart/${cartId}/promo-code`, { code: "NOPE" });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.code, "PROMO_CODE_INVALID");

    const ok = await post(`/api/public/cart/${cartId}/promo-code`, { code: "save50" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.promoCode, "SAVE50");
    assert.equal(ok.body.promoCodeApplies, true);
    assert.equal(ok.body.discountCents, 5000);
    assert.equal(ok.body.subtotalCents, 50000 + 9000 - 5000);
    const teenItem = ok.body.items.find((i: any) => i.packageId === teen);
    assert.equal(teenItem.priceCents, 50000, "priceCents stays the list price");
    assert.equal(teenItem.netPriceCents, 45000);

    const before = stripeCalls.length;
    const co = await post(`/api/public/tenant/${slug}/cart-checkout/start`, { cartId, provider: "STRIPE", student });
    assert.equal(co.status, 200, JSON.stringify(co.body));
    assert.equal(co.body.subtotalCents, 54000);
    assert.equal(co.body.discountCents, 5000);
    assert.equal(co.body.promotionId, coded.id);
    assert.equal(stripeCalls[before].amountCents, 54000);

    const [p] = await db.select().from(payments).where(eq(payments.id, co.body.paymentId));
    assert.equal(p.discountCents, 5000);
    assert.equal((p.metadataJson as any).promoCode, "SAVE50");
    await storage.updatePayment(p.id, { status: "COMPLETED", completedAt: new Date() } as any);
    const act = await activateCart(p.id, { notifyCustomer: false, notifyAdmin: false });
    assert.equal(act.ok, true, JSON.stringify(act));
    const enrs = await db.select().from(enrollments).where(eq(enrollments.cartId, cartId));
    const teenEnr = enrs.find((e) => e.packageId === teen)!;
    assert.equal(teenEnr.priceSnapshotCents, 45000);
    assert.equal(teenEnr.amountPaid, 45000, "refunds work from what was paid");
    assert.equal(teenEnr.discountCents, 5000);
    assert.equal(teenEnr.promotionId, coded.id);
    const roadEnr = enrs.find((e) => e.packageId === roadTest)!;
    assert.equal(roadEnr.discountCents, 0);
    assert.equal(roadEnr.amountPaid, 9000);

    const receipt = await (await fetch(`${baseUrl}/api/public/cart/${cartId}/receipt`)).json();
    assert.equal(receipt.totals.discountCents, 5000);
    assert.equal(receipt.totals.subtotalCents, 54000);
  } finally {
    await db.update(promotions).set({ active: false }).where(eq(promotions.id, coded.id));
  }
});

test("a code that fits nothing in the order is refused at checkout", async () => {
  const [coded] = await db.insert(promotions).values({
    tenantId, headline: "Teen only", description: "code", badgeText: "CODE",
    discountType: "PERCENT", discountValue: 20, code: "TEEN20", packageId: teen,
  }).returning();
  try {
    const r = await post(`/api/public/tenant/${slug}/checkout/start`, {
      provider: "STRIPE", packageId: roadTest, student, promoCode: "TEEN20",
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, "PROMO_CODE_NOT_APPLICABLE");
    const unknown = await startExpress({ promoCode: "WHAT" });
    assert.equal(unknown.body.code, "PROMO_CODE_INVALID");
    const good = await startExpress({ promoCode: "teen20" });
    assert.equal(good.status, 200, JSON.stringify(good.body));
    assert.equal(good.body.discountCents, 10000);
  } finally {
    await db.update(promotions).set({ active: false }).where(eq(promotions.id, coded.id));
  }
});

test("maxRedemptions stops the discount once used up", async () => {
  const [limited] = await db.insert(promotions).values({
    tenantId, headline: "First one", description: "limited", badgeText: "1x",
    discountType: "FIXED", discountValue: 1000, packageId: roadTest, maxRedemptions: 1,
  }).returning();
  try {
    const first = await post(`/api/public/tenant/${slug}/checkout/start`, { provider: "STRIPE", packageId: roadTest, student });
    assert.equal(first.body.discountCents, 1000);
    await storage.updatePayment(first.body.paymentId, { status: "COMPLETED", completedAt: new Date() } as any);
    const second = await post(`/api/public/tenant/${slug}/checkout/start`, { provider: "STRIPE", packageId: roadTest, student });
    assert.equal(second.body.discountCents, 0);
    assert.equal(second.body.subtotalCents, 9000);
  } finally {
    await db.update(promotions).set({ active: false }).where(eq(promotions.id, limited.id));
  }
});

test("the public promotions list never shows a code", async () => {
  const [coded] = await db.insert(promotions).values({
    tenantId, headline: "Secret", description: "code", badgeText: "CODE",
    discountType: "PERCENT", discountValue: 5, code: "HIDDEN5",
  }).returning();
  try {
    const res = await fetch(`${baseUrl}/api/public/tenant/${slug}/promotions`);
    const body = await res.json();
    assert.equal(res.status, 200);
    const row = body.promotions.find((p: any) => p.id === coded.id);
    assert.equal(row.code, undefined);
    assert.equal(row.requiresCode, true);
    assert.ok(!JSON.stringify(body).includes("HIDDEN5"));
  } finally {
    await db.update(promotions).set({ active: false }).where(eq(promotions.id, coded.id));
  }
});
