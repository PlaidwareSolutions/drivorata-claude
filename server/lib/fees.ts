import type { Booking, StudentCharge, Tenant } from "@shared/schema";
import { storage } from "../storage";
import { formatSessionTime } from "./availability";
import { fireAndForget, sendChargeNotice } from "../enrollment-emails";

// FEE-1: no-show and late-change fees. Amounts and rules are school settings
// (tenants.noShowFeeCents, lateChangeFeeCents, lateChangeWindowHours,
// noShowForfeitsHours, feesBlockBooking); a fee of 0 means no charge.

export function lateWindowHours(tenant: Pick<Tenant, "lateChangeWindowHours" | "cancellationWindowHours">): number {
  return tenant.lateChangeWindowHours ?? tenant.cancellationWindowHours ?? 24;
}

/** True when a change made `now` to a lesson starting at `startAt` is inside the late window. */
export function isLateChange(tenant: Pick<Tenant, "lateChangeWindowHours" | "cancellationWindowHours">, startAt: Date | string, now = new Date()): boolean {
  return new Date(startAt).getTime() - now.getTime() < lateWindowHours(tenant) * 3600_000;
}

async function lessonLabel(tenantId: number, sessionId: number): Promise<string | null> {
  const session = await storage.getScheduleSession(sessionId, tenantId);
  if (!session) return null;
  const tz = (await storage.getTimeZoneResolver(tenantId))(session.locationId);
  return formatSessionTime(session.startAt, tz);
}

async function charge(tenant: Tenant, booking: Booking, type: StudentCharge["type"], amountCents: number, actor: string | null) {
  if (amountCents <= 0) return null;
  const created = await storage.createCharge({
    tenantId: tenant.id,
    enrollmentId: booking.enrollmentId,
    bookingId: booking.id,
    type,
    amountCents,
    description: await lessonLabel(tenant.id, booking.sessionId),
    createdBy: actor,
  });
  if (created) fireAndForget(() => sendChargeNotice(created.id, tenant.id), `charge notice #${created.id}`);
  return created;
}

/**
 * Attendance changed. A no-show gets the no-show fee (once per booking) and,
 * if the school lets no-shows keep their hours, the debit back. Correcting a
 * no-show to attended waives the fee and takes the hours again.
 */
export async function onAttendanceChange(tenant: Tenant, booking: Booking, from: Booking["status"], to: Booking["status"], actor: string) {
  if (to === "NO_SHOW" && from !== "NO_SHOW") {
    const c = await charge(tenant, booking, "NO_SHOW", tenant.noShowFeeCents, actor);
    if (!tenant.noShowForfeitsHours) await storage.setNoShowCreditRestored(booking, true);
    return c;
  }
  if (from === "NO_SHOW" && to !== "NO_SHOW") {
    const owed = (await storage.listCharges(tenant.id, { enrollmentIds: [booking.enrollmentId], status: "OWED" }))
      .find((c) => c.bookingId === booking.id && c.type === "NO_SHOW");
    if (owed) await storage.waiveCharge(owed.id, tenant.id, actor, "Attendance corrected");
    await storage.setNoShowCreditRestored(booking, false);
  }
  return null;
}

/** A booking was cancelled or moved inside the late window. */
export async function chargeLateChange(tenant: Tenant, booking: Booking, kind: "LATE_CANCEL" | "LATE_RESCHEDULE", actor: string) {
  return charge(tenant, booking, kind, tenant.lateChangeFeeCents, actor);
}

/** Null when the student may book; otherwise why not. */
export async function feesBlock(tenant: Pick<Tenant, "id" | "feesBlockBooking">, enrollmentId: number): Promise<{ code: "FEES_OWED"; message: string; amountOwedCents: number } | null> {
  if (!tenant.feesBlockBooking) return null;
  const owed = await storage.amountOwedCents(enrollmentId, tenant.id);
  if (owed <= 0) return null;
  return {
    code: "FEES_OWED",
    message: `This student owes $${(owed / 100).toFixed(2)} in fees. New lessons can be booked once it's paid or waived.`,
    amountOwedCents: owed,
  };
}
