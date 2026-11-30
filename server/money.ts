// MNY-1: the Money hub. Balances owed (from the Students list), refunds, and
// revenue by location and by program for a date range. A cart payment is
// split across the cart's enrollments by their price, so a family buying two
// programs at two locations counts once in each. A fee payment (FEE-1) names
// its enrollment in metadata. Location-scoped staff see only their locations.

import { and, eq, inArray } from "drizzle-orm";
import { db } from "./db";
import { storage } from "./storage";
import { listStudents } from "./students-list";
import { payments, type Enrollment } from "@shared/schema";

export interface MoneyRow { key: string; name: string; cents: number; payments: number }
export interface MoneyRefund { paymentId: number; reference: string | null; at: string; amountCents: number; enrollmentId: number | null; studentName: string | null; method: string | null }
export interface MoneyBalance { key: string; studentId: number | null; name: string; email: string | null; phone: string | null; locationIds: number[]; balanceCents: number }
export interface MoneySummary {
  from: string;
  to: string;
  collectedCents: number;
  refundedCents: number;
  netCents: number;
  owedCents: number;
  byLocation: MoneyRow[];
  byProgram: MoneyRow[];
  refunds: MoneyRefund[];
  balances: MoneyBalance[];
}

type Share = { enrollment: Enrollment; weight: number };

export async function moneySummary(tenantId: number, allowed: Set<number> | null, from: Date, to: Date): Promise<MoneySummary> {
  const inLoc = (id: number | null | undefined) => allowed === null || (id != null && allowed.has(id));
  const all = await storage.getEnrollments(tenantId, {});
  const byId = new Map(all.map((e) => [e.id, e]));
  const byCart = new Map<string, Enrollment[]>();
  for (const e of all) if (e.cartId) byCart.set(e.cartId, [...(byCart.get(e.cartId) ?? []), e]);
  const locNames = new Map((await storage.getLocations(tenantId)).map((l) => [l.id, l.name]));
  const pkgNames = new Map((await storage.getPackages(tenantId)).map((p) => [p.id, p.name]));

  // Which enrollments a payment paid for, weighted by price.
  const sharesOf = (p: { enrollmentId: number | null; cartId: string | null; metadataJson: unknown }): Share[] => {
    const meta = (p.metadataJson ?? {}) as Record<string, unknown>;
    const metaId = Number(meta.enrollmentId);
    const list = p.enrollmentId && byId.has(p.enrollmentId) ? [byId.get(p.enrollmentId)!]
      : p.cartId && byCart.has(p.cartId) ? byCart.get(p.cartId)!
      : Number.isInteger(metaId) && byId.has(metaId) ? [byId.get(metaId)!]
      : [];
    const total = list.reduce((n, e) => n + Math.max(0, e.priceSnapshotCents ?? 0), 0);
    return list.map((e) => ({ enrollment: e, weight: total > 0 ? Math.max(0, e.priceSnapshotCents ?? 0) / total : 1 / list.length }));
  };

  const rows = await db.select().from(payments)
    .where(and(eq(payments.tenantId, tenantId), inArray(payments.status, ["COMPLETED", "REFUNDED"])));

  const locAgg = new Map<string, MoneyRow>();
  const pkgAgg = new Map<string, MoneyRow>();
  const add = (m: Map<string, MoneyRow>, key: string, name: string, cents: number, paymentId: number, seen: Map<string, Set<number>>) => {
    const r = m.get(key) ?? { key, name, cents: 0, payments: 0 };
    r.cents += cents;
    const s = seen.get(key) ?? new Set<number>();
    if (!s.has(paymentId)) { s.add(paymentId); r.payments += 1; }
    seen.set(key, s);
    m.set(key, r);
  };
  const locSeen = new Map<string, Set<number>>();
  const pkgSeen = new Map<string, Set<number>>();

  let collected = 0;
  let refunded = 0;
  const refunds: MoneyRefund[] = [];
  for (const p of rows) {
    const shares = sharesOf(p);
    const visible = allowed === null ? shares : shares.filter((s) => inLoc(s.enrollment.locationId));
    if (allowed !== null && visible.length === 0) continue;
    const at = p.completedAt ?? p.createdAt;
    if (at && at >= from && at < to) {
      const cents = shares.length ? visible.reduce((n, s) => n + Math.round(p.amountCents * s.weight), 0) : p.amountCents;
      collected += cents;
      if (!shares.length) {
        add(locAgg, "none", "No location", p.amountCents, p.id, locSeen);
        add(pkgAgg, "none", "No program", p.amountCents, p.id, pkgSeen);
      }
      for (const s of visible) {
        const c = Math.round(p.amountCents * s.weight);
        const lid = s.enrollment.locationId;
        add(locAgg, lid ? String(lid) : "none", lid ? locNames.get(lid) ?? "Location" : "No location", c, p.id, locSeen);
        const pid = s.enrollment.packageId;
        add(pkgAgg, pid ? String(pid) : "none", pid ? pkgNames.get(pid) ?? "Program" : (s.enrollment.onlineCourseId ? "Online course" : "No program"), c, p.id, pkgSeen);
      }
    }
    // Refunds are recorded on the payment's metadata, one entry per enrollment refunded.
    const list = (((p.metadataJson ?? {}) as any).refunds ?? []) as Array<Record<string, any>>;
    for (const r of list) {
      const rAt = r.at ? new Date(r.at) : null;
      if (!rAt || !(rAt >= from && rAt < to)) continue;
      const e = r.enrollmentId ? byId.get(Number(r.enrollmentId)) : undefined;
      if (allowed !== null && !(e && inLoc(e.locationId))) continue;
      const cents = Number(r.amountCents) || 0;
      refunded += cents;
      refunds.push({
        paymentId: p.id, reference: p.reference ?? null, at: rAt.toISOString(), amountCents: cents,
        enrollmentId: e?.id ?? null, studentName: e ? `${e.firstName} ${e.lastName}`.trim() : null, method: r.method ?? null,
      });
    }
  }
  refunds.sort((a, b) => b.at.localeCompare(a.at));

  const { students } = await listStudents(tenantId, allowed);
  const balances: MoneyBalance[] = students.filter((s) => s.balanceCents > 0)
    .map((s) => ({ key: s.key, studentId: s.studentId, name: s.name, email: s.email, phone: s.phone, locationIds: s.locationIds, balanceCents: s.balanceCents }))
    .sort((a, b) => b.balanceCents - a.balanceCents);

  const sorted = (m: Map<string, MoneyRow>) => Array.from(m.values()).sort((a, b) => b.cents - a.cents);
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    collectedCents: collected,
    refundedCents: refunded,
    netCents: collected - refunded,
    owedCents: balances.reduce((n, b) => n + b.balanceCents, 0),
    byLocation: sorted(locAgg),
    byProgram: sorted(pkgAgg),
    refunds,
    balances,
  };
}
