import { familyEnrollments } from "../family";
import { and, eq, gte, inArray, lt } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { db } from "../db";
import { publishedSlots, type Enrollment, type PublishedSlot, type Tenant } from "@shared/schema";
import { storage } from "../storage";
import { feesBlock, chargeLateChange, isLateChange } from "../lib/fees";
import { roadTestBlock } from "../lib/road-test";
import { fitsPreferences } from "../lib/slot-suggestions";
import type { TimeWindow } from "../lib/availability";
import { checkDrivingDrop, checkPairJoin, loadDrivingResources, studentBusy, vehiclesFor } from "../scheduling/driving";

// SCH-4: the school publishes driving slots; students book them.
//
// Publishing cuts instructors' free availability into lesson-length slots
// (or the office adds one by hand). A student sees only open slots at their
// enrollment's location, of lesson types they still have hours for, inside
// the school's limits, and only while nothing blocks them. Booking runs the
// same checks as the office's calendar and creates the session and booking.

export const SLOT_TYPES = ["BTW_PRACTICE", "BTW_OBSERVATION", "ROAD_TEST", "BTW_PAIR"] as const;
export type SlotType = (typeof SLOT_TYPES)[number];
const BOOKABLE_STATUSES = new Set(["confirmed", "active", "in_progress"]);
const MAX_PUBLISH_DAYS = 62;

const hoursOf = (start: Date, end: Date) => Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 3600000));
const overlaps = (list: TimeWindow[], start: Date, end: Date) => list.some((b) => b.startAt < end && b.endAt > start);

export interface PublishRequest {
  locationId: number;
  instructorIds?: string[];
  componentType: SlotType;
  /** YYYY-MM-DD, location time, inclusive. */
  fromDate: string;
  toDate: string;
  durationMin: number;
  days?: number[];
  earliest?: string;
  latest?: string;
  dryRun?: boolean;
  actorUserId: string;
}

/** Cut free availability into slots. Skips busy times and slots already published. */
export async function publishSlots(tenantId: number, r: PublishRequest): Promise<{ created: number; slots: Array<Pick<PublishedSlot, "instructorId" | "startAt" | "endAt">> }> {
  const tzFor = await storage.getTimeZoneResolver(tenantId);
  const tz = tzFor(r.locationId);
  const from = fromZonedTime(`${r.fromDate}T00:00:00`, tz);
  const to = fromZonedTime(`${r.toDate}T23:59:59`, tz);
  if (!(to > from)) throw new SlotError(400, "The end date must be on or after the start date.");
  if (to.getTime() - from.getTime() > MAX_PUBLISH_DAYS * 86400000) throw new SlotError(400, `Publish at most ${MAX_PUBLISH_DAYS} days at a time.`);

  const res = await loadDrivingResources(tenantId, r.locationId, from, to);
  // SCH-5: no point publishing road tests when no car here is used for them.
  if (vehiclesFor(res.vehicles, r.componentType).length === 0) {
    throw new SlotError(400, r.componentType === "ROAD_TEST" ? "No active car at this location is used for road tests." : "No active car at this location is used for this kind of lesson.", "NO_VEHICLE");
  }
  const chosen = res.instructors.filter((i) => !r.instructorIds?.length || r.instructorIds.includes(i.id));
  if (chosen.length === 0) throw new SlotError(400, "None of those instructors teach driving at this location.");
  const existing = await db.select().from(publishedSlots).where(and(
    eq(publishedSlots.tenantId, tenantId),
    inArray(publishedSlots.status, ["OPEN", "BOOKED"]),
    lt(publishedSlots.startAt, to),
    gte(publishedSlots.endAt, from),
  ));
  const now = new Date();
  const prefs = r.days?.length || r.earliest || r.latest ? { daysOfWeek: r.days, earliest: r.earliest, latest: r.latest } : null;
  const len = r.durationMin * 60000;
  const out: Array<{ instructorId: string; startAt: Date; endAt: Date }> = [];
  for (const inst of chosen) {
    const taken = existing.filter((x) => x.instructorId === inst.id).map((x) => ({ startAt: x.startAt, endAt: x.endAt }));
    for (const w of inst.windows) {
      for (let t = w.startAt.getTime(); t + len <= w.endAt.getTime(); t += len) {
        const startAt = new Date(t);
        const endAt = new Date(t + len);
        if (startAt < now || startAt < from || endAt > to) continue;
        if (overlaps(inst.busy, startAt, endAt) || overlaps(taken, startAt, endAt)) continue;
        if (prefs && !fitsPreferences(startAt, endAt, prefs, tz)) continue;
        out.push({ instructorId: inst.id, startAt, endAt });
      }
    }
  }
  out.sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
  if (!r.dryRun && out.length) {
    await db.insert(publishedSlots).values(out.map((x) => ({
      tenantId, locationId: r.locationId, instructorId: x.instructorId, componentType: r.componentType,
      startAt: x.startAt, endAt: x.endAt, status: "OPEN", createdBy: r.actorUserId,
    })));
  }
  return { created: r.dryRun ? 0 : out.length, slots: out };
}

export class SlotError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

export interface StudentSlot {
  id: number;
  /** SLOT: an open slot. PAIR_SEAT: the free seat in a pair lesson someone booked from a slot. */
  kind: "SLOT" | "PAIR_SEAT";
  componentType: SlotType;
  startAt: string;
  endAt: string;
  hours: number;
  instructorId: string;
  instructorName: string;
  locationId: number;
  sessionId: number | null;
}

export interface StudentSlotList {
  enrollmentId: number;
  blocked: { code: string; message: string } | null;
  limits: { bookAheadDays: number; minNoticeHours: number; maxFutureBookings: number; futureBookings: number };
  remainingHours: Record<string, number>;
  slots: StudentSlot[];
}

function limitsOf(t: Tenant) {
  return { bookAheadDays: t.studentBookAheadDays ?? 14, minNoticeHours: t.studentMinNoticeHours ?? 24, maxFutureBookings: t.studentMaxFutureBookings ?? 3 };
}

async function futureBookings(tenantId: number, enrollmentId: number, now: Date) {
  const own = await storage.getBookings(tenantId, { enrollmentId, status: "BOOKED" });
  if (own.length === 0) return 0;
  const sessions = await storage.getScheduleSessions(tenantId, { from: now });
  const ids = new Set(sessions.filter((s) => s.status !== "CANCELLED" && new Date(s.startAt) > now).map((s) => s.id));
  return own.filter((b) => ids.has(b.sessionId)).length;
}

/**
 * The slots this enrollment may book now. `freedHours` adds back the hours of
 * a lesson being rescheduled, when cancelling it returns them.
 */
export async function studentSlots(tenantId: number, enrollment: Enrollment, opts: { now?: Date; freedHours?: number; ignoreBookingId?: number; ignoreSessionId?: number } = {}): Promise<StudentSlotList> {
  const now = opts.now ?? new Date();
  const tenant = (await storage.getTenant(tenantId))!;
  const limits = limitsOf(tenant);
  const outstanding = await storage.getOutstandingComponents(enrollment.id, tenantId);
  const drive = (await storage.getCreditBalance(enrollment.id, "DRIVE")) + (opts.freedHours ?? 0);
  const remainingHours: Record<string, number> = {};
  for (const c of outstanding.components) remainingHours[c.type] = c.remainingHours;
  const count = (await futureBookings(tenantId, enrollment.id, now)) - (opts.ignoreBookingId ? 1 : 0);
  const base: StudentSlotList = { enrollmentId: enrollment.id, blocked: null, limits: { ...limits, futureBookings: Math.max(0, count) }, remainingHours, slots: [] };
  const block = (code: string, message: string) => ({ ...base, blocked: { code, message } });

  if (enrollment.status === "awaiting_approval") return block("AWAITING_APPROVAL", "Your enrollment is waiting for the school's approval.");
  if (!BOOKABLE_STATUSES.has(enrollment.status ?? "")) return block("NOT_ACTIVE", "This enrollment can't be scheduled.");
  const fees = await feesBlock(tenant, enrollment.id);
  if (fees) return block(fees.code, fees.message);
  if (outstanding.inClassGate) return block("IN_CLASS_GATE", "Finish your classroom hours before booking driving lessons.");
  if (count >= limits.maxFutureBookings) {
    return block("MAX_BOOKINGS", `You can have ${limits.maxFutureBookings} upcoming lesson${limits.maxFutureBookings === 1 ? "" : "s"} at a time. Book more after your next one.`);
  }

  const from = new Date(now.getTime() + limits.minNoticeHours * 3600000);
  const to = new Date(now.getTime() + limits.bookAheadDays * 86400000);
  if (to <= from) return base;
  const rows = await db.select().from(publishedSlots).where(and(
    eq(publishedSlots.tenantId, tenantId),
    inArray(publishedSlots.status, ["OPEN", "BOOKED"]),
    gte(publishedSlots.startAt, from),
    lt(publishedSlots.startAt, to),
    ...(enrollment.locationId ? [eq(publishedSlots.locationId, enrollment.locationId)] : []),
  )).orderBy(publishedSlots.startAt);
  if (rows.length === 0) return base;

  // Which lesson types this student can take, and for how long.
  const rem = (type: string) => (outstanding.components.find((c) => c.type === type)?.remainingHours ?? 0) + (opts.freedHours ?? 0);
  const roadTestOk = rows.some((r) => r.componentType === "ROAD_TEST") ? !(await roadTestBlock(tenantId, enrollment.id)) : false;
  const pairCache = new Map<number, boolean>();
  const pairOk = async (minutes: number) => {
    if (!pairCache.has(minutes)) {
      const e = await storage.pairEligibility(enrollment.id, tenantId, minutes);
      // Rescheduling frees hours the check above can't see; accept "not enough hours" then.
      pairCache.set(minutes, e.ok || (e.code === "NOT_ENOUGH_HOURS" && (opts.freedHours ?? 0) > 0));
    }
    return pairCache.get(minutes)!;
  };

  const byLocation = new Map<number, Awaited<ReturnType<typeof loadDrivingResources>>>();
  const out: StudentSlot[] = [];
  for (const r of rows) {
    const type = r.componentType as SlotType;
    const hours = hoursOf(r.startAt, r.endAt);
    const minutes = Math.round((r.endAt.getTime() - r.startAt.getTime()) / 60000);
    if (type === "BTW_PAIR") {
      if (!(await pairOk(minutes))) continue;
    } else {
      if (rem(type) < hours || drive < hours) continue;
      if (type === "ROAD_TEST" && !roadTestOk) continue;
    }
    if (!byLocation.has(r.locationId)) byLocation.set(r.locationId, await loadDrivingResources(tenantId, r.locationId, from, to));
    const res = byLocation.get(r.locationId)!;
    const mine = await studentBusy(tenantId, enrollment.id, res.sessions.filter((s) => s.id !== r.sessionId && s.id !== opts.ignoreSessionId));
    if (overlaps(mine, r.startAt, r.endAt)) continue;
    const inst = res.instructors.find((i) => i.id === r.instructorId);
    if (!inst) continue;

    if (r.status === "OPEN") {
      // Still free: the instructor has nothing else then, and a car is free.
      if (overlaps(inst.busy, r.startAt, r.endAt)) continue;
      if (!vehiclesFor(res.vehicles, type).some((v) => !overlaps(v.busy, r.startAt, r.endAt))) continue;
      out.push({ id: r.id, kind: "SLOT", componentType: type, startAt: r.startAt.toISOString(), endAt: r.endAt.toISOString(), hours, instructorId: r.instructorId, instructorName: inst.name, locationId: r.locationId, sessionId: null });
    } else if (type === "BTW_PAIR" && r.sessionId) {
      const session = res.sessions.find((s) => s.id === r.sessionId);
      if (!session || session.type !== "BTW_PAIR" || (session.bookedCount ?? 0) >= (session.capacity ?? 2)) continue;
      const booked = await storage.getBookings(tenantId, { sessionId: session.id, status: "BOOKED" });
      if (booked.some((b) => b.enrollmentId === enrollment.id)) continue;
      out.push({ id: r.id, kind: "PAIR_SEAT", componentType: type, startAt: r.startAt.toISOString(), endAt: r.endAt.toISOString(), hours, instructorId: r.instructorId, instructorName: inst.name, locationId: r.locationId, sessionId: session.id });
    }
  }
  // SCH-5: free seats in pair lessons first, so pairs fill before new ones open.
  out.sort((a, b) => Number(b.kind === "PAIR_SEAT") - Number(a.kind === "PAIR_SEAT") || a.startAt.localeCompare(b.startAt));
  return { ...base, slots: out };
}

export interface BookResult {
  slotId: number;
  sessionId: number;
  bookingId: number | null;
  startAt: string;
  endAt: string;
  componentType: SlotType;
  rescheduled: { bookingId: number; fee: unknown } | null;
}

type Reschedule = { booking: NonNullable<Awaited<ReturnType<typeof storage.getBooking>>>; session: NonNullable<Awaited<ReturnType<typeof storage.getScheduleSession>>>; restores: boolean };

/** Rescheduling: the old lesson must be this enrollment's, booked, in the future. */
async function rescheduleContext(tenant: Tenant, enrollment: Enrollment, bookingId: number, now: Date): Promise<Reschedule> {
  const booking = await storage.getBooking(bookingId, tenant.id);
  if (!booking || booking.enrollmentId !== enrollment.id || booking.status !== "BOOKED") throw new SlotError(404, "That lesson wasn't found.");
  const session = await storage.getScheduleSession(booking.sessionId, tenant.id);
  if (!session || new Date(session.startAt) <= now) throw new SlotError(400, "That lesson has already started.");
  const windowMs = (tenant.cancellationWindowHours ?? 24) * 3600000;
  return { booking, session, restores: now.getTime() <= new Date(session.startAt).getTime() - windowMs };
}

const slotOptsFor = (old: Reschedule | null) => old
  ? { freedHours: old.restores ? old.booking.creditAmount ?? 0 : 0, ignoreBookingId: old.booking.id, ignoreSessionId: old.session.id }
  : {};

/**
 * Open times for this enrollment. With a lesson to move, the list is what
 * moving it could pick: its hours count as free and it doesn't count toward
 * the limit on upcoming lessons.
 */
export async function studentSlotsFor(tenantId: number, enrollment: Enrollment, rescheduleBookingId?: number): Promise<StudentSlotList> {
  if (!rescheduleBookingId) return studentSlots(tenantId, enrollment);
  const tenant = (await storage.getTenant(tenantId))!;
  const now = new Date();
  return studentSlots(tenantId, enrollment, { now, ...slotOptsFor(await rescheduleContext(tenant, enrollment, rescheduleBookingId, now)) });
}

/** Book a slot (or the free seat of a pair lesson) for this enrollment. */
export async function bookSlot(tenantId: number, slotId: number, enrollment: Enrollment, actorUserId: string, opts: { rescheduleBookingId?: number } = {}): Promise<BookResult> {
  const now = new Date();
  const tenant = (await storage.getTenant(tenantId))!;

  const old = opts.rescheduleBookingId ? await rescheduleContext(tenant, enrollment, opts.rescheduleBookingId, now) : null;
  const list = await studentSlots(tenantId, enrollment, { now, ...slotOptsFor(old) });
  if (list.blocked) throw new SlotError(409, list.blocked.message, list.blocked.code);
  const offered = list.slots.find((x) => x.id === slotId);
  if (!offered) throw new SlotError(409, "That time isn't available any more. Pick another.", "SLOT_UNAVAILABLE");

  if (old) {
    const result = await storage.cancelBookingAtomic({ tenantId, bookingId: old.booking.id, reason: "Rescheduled by the student", windowHours: tenant.cancellationWindowHours ?? 24 });
    if (!result.ok) throw new SlotError(409, "That lesson can't be moved.");
    await releaseSlotForSession(tenantId, old.session.id);
  }
  try {
    const booked = await bookOffered(tenantId, slotId, offered, enrollment, actorUserId);
    // FEE-1: a late move is charged once the new lesson is safely booked.
    const fee = old && isLateChange(tenant, old.session.startAt) ? await chargeLateChange(tenant, old.booking!, "LATE_RESCHEDULE", actorUserId) : null;
    return { ...booked, rescheduled: old ? { bookingId: old.booking.id, fee } : null };
  } catch (err) {
    if (old && err instanceof SlotError) {
      err.message = `${err.message} Your earlier lesson was cancelled; please book another time.`;
    }
    throw err;
  }
}

async function bookOffered(tenantId: number, slotId: number, offered: StudentSlot, enrollment: Enrollment, actorUserId: string): Promise<Omit<BookResult, "rescheduled">> {

  if (offered.kind === "PAIR_SEAT") {
    const check = await checkPairJoin({ tenantId, sessionId: offered.sessionId!, enrollmentId: enrollment.id });
    if (!check.ok) throw new SlotError(409, check.problems[0].message, check.problems[0].code);
    const joined = await storage.joinPairSessionAtomic({ tenantId, sessionId: offered.sessionId!, enrollmentId: enrollment.id, actorUserId });
    if (!joined.ok) throw new SlotError(409, joined.reason ?? "Couldn't join that lesson.", joined.code);
    return { slotId, sessionId: offered.sessionId!, bookingId: joined.booking?.id ?? null, startAt: offered.startAt, endAt: offered.endAt, componentType: offered.componentType };
  }

  // Claim the slot first, so two students can't both take it.
  const [claimed] = await db.update(publishedSlots).set({ status: "BOOKED" })
    .where(and(eq(publishedSlots.id, slotId), eq(publishedSlots.tenantId, tenantId), eq(publishedSlots.status, "OPEN")))
    .returning();
  if (!claimed) throw new SlotError(409, "Someone just booked that time. Pick another.", "SLOT_TAKEN");
  const release = () => db.update(publishedSlots).set({ status: "OPEN", sessionId: null }).where(eq(publishedSlots.id, slotId));
  try {
    const type = claimed.componentType as SlotType;
    const check = await checkDrivingDrop({
      tenantId, locationId: claimed.locationId, instructorId: claimed.instructorId,
      startAt: claimed.startAt, endAt: claimed.endAt, enrollmentId: enrollment.id, componentType: type,
    });
    if (!check.ok) throw new SlotError(409, check.problems[0].message, check.problems[0].code);
    const params = {
      tenantId, enrollmentId: enrollment.id, instructorId: claimed.instructorId, locationId: claimed.locationId,
      vehicleId: check.vehicleId, startAt: claimed.startAt, endAt: claimed.endAt, notes: "Booked by the student", actorUserId,
    };
    const made = type === "BTW_PAIR"
      ? await storage.createPairSessionAtomic(params)
      : await storage.createBtwSessionAtomic({ ...params, componentType: type });
    if (!made.ok || !made.session) throw new SlotError(409, made.reason ?? "Couldn't book that time.");
    await db.update(publishedSlots).set({ sessionId: made.session.id }).where(eq(publishedSlots.id, slotId));
    return {
      slotId, sessionId: made.session.id, bookingId: made.booking?.id ?? null,
      startAt: claimed.startAt.toISOString(), endAt: claimed.endAt.toISOString(), componentType: type,
    };
  } catch (err) {
    await release();
    throw err;
  }
}

/**
 * After a booking is cancelled: if its lesson came from a published slot and
 * nobody is left in it, cancel the empty lesson and reopen the slot.
 */
export async function releaseSlotForSession(tenantId: number, sessionId: number): Promise<boolean> {
  const [slot] = await db.select().from(publishedSlots).where(and(eq(publishedSlots.tenantId, tenantId), eq(publishedSlots.sessionId, sessionId)));
  if (!slot) return false;
  const left = await storage.getBookings(tenantId, { sessionId, status: "BOOKED" });
  if (left.length > 0) return false;
  await storage.updateScheduleSession(sessionId, tenantId, { status: "CANCELLED" } as any);
  await db.update(publishedSlots)
    .set({ status: slot.startAt > new Date() ? "OPEN" : "WITHDRAWN", sessionId: null })
    .where(eq(publishedSlots.id, slot.id));
  return true;
}

/** Enrollments a storefront student or parent may act for, by email. */
export async function enrollmentsForEmail(tenantId: number, email: string): Promise<Enrollment[]> {
  // FAM-1: the student's own, as typed parent, or as a guardian linked to the student (MOD-2).
  return familyEnrollments(tenantId, email);
}

/** Upcoming and recent lessons for these enrollments, for "My lessons". */
export async function lessonsFor(tenantId: number, enrollmentIds: number[]) {
  if (enrollmentIds.length === 0) return [];
  const rows = [];
  for (const enrollmentId of enrollmentIds) {
    for (const b of await storage.getBookings(tenantId, { enrollmentId })) rows.push(b);
  }
  const sessions = new Map((await Promise.all(Array.from(new Set(rows.map((b) => b.sessionId)))
    .map((id) => storage.getScheduleSession(id, tenantId)))).filter(Boolean).map((s) => [s!.id, s!]));
  const tzFor = await storage.getTimeZoneResolver(tenantId);
  // First names only, as on the family view.
  const names = new Map<string, string>();
  for (const id of Array.from(new Set(Array.from(sessions.values()).map((s) => s.instructorId).filter((x): x is string => !!x)))) {
    const u = await storage.getUser(id);
    if (u) names.set(id, (u.firstName ?? "").trim() || "Your instructor");
  }
  return rows
    .map((b) => {
      const s = sessions.get(b.sessionId);
      return s ? {
        bookingId: b.id, enrollmentId: b.enrollmentId, status: b.status, sessionId: s.id,
        type: s.componentType ?? s.type, startAt: s.startAt, endAt: s.endAt, locationId: s.locationId,
        localTime: formatInTimeZone(new Date(s.startAt), tzFor(s.locationId), "EEE MMM d, h:mm a"),
        instructorName: s.instructorId ? names.get(s.instructorId) ?? null : null,
      } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => new Date(b.startAt).getTime() - new Date(a.startAt).getTime());
}

