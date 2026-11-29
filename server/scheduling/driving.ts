// SCH-1 / SCH-2: who and what can be used for driving lessons at a location,
// and why a proposed lesson would be refused.
//
// Shared by the slot suggestions (SCH-2), the driving board and the drop
// check the drag-and-drop calendar calls on hover (SCH-1).

import type { ScheduleSession } from "@shared/schema";
import { storage } from "../storage";
import { expandAvailabilityWindows, type TimeWindow, type TimeZoneResolver } from "../lib/availability";
import type { InstructorCandidate, VehicleCandidate } from "../lib/slot-suggestions";
import { feesBlock } from "../lib/fees";
import { roadTestBlock } from "../lib/road-test";
import { purposeProblem, vehicleFits } from "@shared/vehicles";

export type DrivingComponent = "BTW_PRACTICE" | "BTW_OBSERVATION" | "ROAD_TEST" | "BTW_PAIR";

export interface DrivingInstructor extends InstructorCandidate {
  timeOff: TimeWindow[];
}

export interface DrivingResources {
  timeZone: string;
  tzFor: TimeZoneResolver;
  /** Non-cancelled sessions overlapping the range (any location). */
  sessions: ScheduleSession[];
  instructors: DrivingInstructor[];
  vehicles: VehicleCandidate[];
  memberName: (userId: string | null | undefined) => string | null;
}

const win = (a: Date | string, b: Date | string): TimeWindow => ({ startAt: new Date(a), endAt: new Date(b) });

function overlaps(list: TimeWindow[], start: Date, end: Date): boolean {
  return list.some((b) => b.startAt < end && b.endAt > start);
}

export async function loadDrivingResources(
  tenantId: number,
  locationId: number,
  from: Date,
  to: Date,
  opts: { instructorId?: string; excludeSessionId?: number } = {},
): Promise<DrivingResources> {
  const tzFor = await storage.getTimeZoneResolver(tenantId);
  const cars = (await storage.getVehicles(tenantId))
    .filter((v) => v.status === "ACTIVE" && (v.locationId == null || v.locationId === locationId));
  // SCH-5: a car's sessions just outside the range still count through its buffer.
  const maxBuf = Math.max(0, ...cars.map((v) => v.bufferMinutes ?? 0)) * 60000;
  // Sessions starting up to a day before `from` can still overlap it.
  const nearby = (await storage.getScheduleSessions(tenantId, { from: new Date(from.getTime() - 86400000 - maxBuf), to: new Date(to.getTime() + maxBuf) }))
    .filter((x) => x.status !== "CANCELLED" && x.id !== opts.excludeSessionId
      && new Date(x.startAt) < new Date(to.getTime() + maxBuf) && new Date(x.endAt) > new Date(from.getTime() - maxBuf));
  const sessions = nearby.filter((x) => new Date(x.startAt) < to && new Date(x.endAt) > from);

  const members = await storage.getTenantMembers(tenantId);
  const memberName = (userId: string | null | undefined) => {
    if (!userId) return null;
    const m = members.find((x) => x.userId === userId && x.role === "instructor") || members.find((x) => x.userId === userId);
    if (!m) return null;
    return [m.firstName || m.user?.firstName, m.lastName || m.user?.lastName].filter(Boolean).join(" ") || m.user?.email || userId;
  };

  const teachesDrive = (m: (typeof members)[number]) => {
    const t = (m.instructorTypeByLocation as Record<string, string> | null)?.[String(locationId)] ?? m.instructorType ?? "BOTH";
    return t === "DRIVE" || t === "BOTH";
  };
  const timeOff = await storage.getInstructorTimeOff(tenantId, { from, to });
  const allAvailability = await storage.getInstructorAvailability(tenantId);
  const instructors: DrivingInstructor[] = [];
  const seen = new Set<string>();
  for (const m of members) {
    if (m.role !== "instructor" || m.status === "DISABLED" || !m.userId) continue;
    if (opts.instructorId && m.userId !== opts.instructorId) continue;
    const id = m.userId;
    if (seen.has(id) || !teachesDrive(m)) continue;
    seen.add(id);
    const blocks = allAvailability.filter((a) => a.instructorId === id
      && (a.locationId == null || a.locationId === locationId)
      && (a.type === "DRIVE" || a.type === "BOTH"));
    if (blocks.length === 0) continue;
    const off = timeOff.filter((t) => t.instructorId === id).map((t) => win(t.startAt, t.endAt));
    const lessons = sessions.filter((x) => x.instructorId === id).map((x) => win(x.startAt, x.endAt));
    instructors.push({
      id,
      name: memberName(id) || id,
      windows: expandAvailabilityWindows(blocks, from, to, tzFor),
      timeOff: off,
      lessons,
      busy: [...lessons, ...off],
    });
  }
  instructors.sort((a, b) => a.name.localeCompare(b.name));

  // Active cars at this location (cars with no location can go anywhere),
  // this location's own cars first. SCH-5: each session keeps the car busy
  // for its buffer before and after, and `purposes` says what it's used for
  // (see vehiclesFor).
  const blocks = await storage.getVehicleBlocks(tenantId, { from, to });
  const vehicles: VehicleCandidate[] = cars
    .sort((a, b) => Number(b.locationId === locationId) - Number(a.locationId === locationId)
      || a.id - b.id)
    .map((v) => {
      const buf = (v.bufferMinutes ?? 0) * 60000;
      return {
        id: v.id,
        name: v.name,
        purposes: v.purposes ?? null,
        bufferMinutes: v.bufferMinutes ?? 0,
        busy: [
          ...nearby.filter((x) => x.vehicleId === v.id)
            .map((x) => win(new Date(new Date(x.startAt).getTime() - buf), new Date(new Date(x.endAt).getTime() + buf))),
          ...blocks.filter((b) => b.vehicleId === v.id).map((b) => win(b.startAt, b.endAt)),
        ],
      };
    });

  return { timeZone: tzFor(locationId), tzFor, sessions, instructors, vehicles, memberName };
}

/**
 * SCH-5: the cars that may take this kind of lesson. For a lesson, cars that
 * also do road tests go after the others, so road-test cars stay free when
 * another car will do.
 */
export function vehiclesFor(vehicles: VehicleCandidate[], componentType: string): VehicleCandidate[] {
  const fit = vehicles.filter((v) => vehicleFits(v, componentType));
  if (componentType === "ROAD_TEST") return fit;
  const keepsRoadTests = (v: VehicleCandidate) => Number(!!v.purposes?.includes("ROAD_TEST"));
  return fit.map((v, i) => ({ v, i })).sort((a, b) => keepsRoadTests(a.v) - keepsRoadTests(b.v) || a.i - b.i).map((x) => x.v);
}

/** Lessons the enrollment is already booked into (to avoid double-booking the student). */
export async function studentBusy(tenantId: number, enrollmentId: number, sessions: ScheduleSession[]): Promise<TimeWindow[]> {
  const own = await storage.getBookings(tenantId, { enrollmentId, status: "BOOKED" });
  const ids = new Set(own.map((b) => b.sessionId));
  return sessions.filter((x) => ids.has(x.id)).map((x) => win(x.startAt, x.endAt));
}

export type DropProblemCode =
  | "FEES_OWED"
  | "ROAD_TEST_NOT_ELIGIBLE"
  | "INSTRUCTOR_NOT_AVAILABLE"
  | "INSTRUCTOR_BUSY"
  | "INSTRUCTOR_TIME_OFF"
  | "OUTSIDE_AVAILABILITY"
  | "VEHICLE_BUSY"
  | "VEHICLE_WRONG_PURPOSE"
  | "VEHICLE_UNAVAILABLE"
  | "NO_VEHICLE"
  | "STUDENT_BUSY"
  | "NOT_ENOUGH_HOURS"
  | "AWAITING_APPROVAL"
  | "IN_CLASS_GATE"
  | "IN_THE_PAST"
  | "NOT_ELIGIBLE"
  | "NOT_PAIR"
  | "FULL";

export interface DropCheck {
  ok: boolean;
  problems: Array<{ code: DropProblemCode; message: string }>;
  /** The car to use: the one asked for if free, else the first free one. */
  vehicleId: number | null;
  vehicleName: string | null;
  freeVehicleIds: number[];
  hours: number;
}

/**
 * Would this lesson be accepted? Mirrors the checks createBtwSessionAtomic
 * and cancelAndRescheduleSession make, and says why not, so the calendar can
 * explain a refusal before the drop.
 */
export async function checkDrivingDrop(params: {
  tenantId: number;
  locationId: number;
  instructorId: string;
  startAt: Date;
  endAt: Date;
  vehicleId?: number | null;
  enrollmentId?: number | null;
  componentType: DrivingComponent;
  /** When moving or resizing an existing lesson. */
  sessionId?: number | null;
  now?: Date;
}): Promise<DropCheck> {
  const problems: DropCheck["problems"] = [];
  const { startAt, endAt } = params;
  const hours = Math.max(1, Math.ceil((endAt.getTime() - startAt.getTime()) / 3600000));
  if (startAt < (params.now ?? new Date())) problems.push({ code: "IN_THE_PAST", message: "That time has already passed." });

  const res = await loadDrivingResources(params.tenantId, params.locationId, startAt, endAt, {
    instructorId: params.instructorId,
    excludeSessionId: params.sessionId ?? undefined,
  });
  const inst = res.instructors[0];
  if (!inst) {
    problems.push({ code: "INSTRUCTOR_NOT_AVAILABLE", message: "This instructor doesn't teach driving at this location." });
  } else {
    if (!inst.windows.some((w) => w.startAt <= startAt && w.endAt >= endAt)) {
      problems.push({ code: "OUTSIDE_AVAILABILITY", message: `Outside ${inst.name}'s availability.` });
    }
    if (overlaps(inst.timeOff, startAt, endAt)) {
      problems.push({ code: "INSTRUCTOR_TIME_OFF", message: `${inst.name} is off at that time.` });
    } else if (overlaps(inst.busy, startAt, endAt)) {
      problems.push({ code: "INSTRUCTOR_BUSY", message: `${inst.name} already has a session then.` });
    }
  }

  // Car: the requested one if it's usable, else the first free one that's
  // used for this kind of lesson (SCH-5).
  const free = vehiclesFor(res.vehicles, params.componentType).filter((v) => !overlaps(v.busy, startAt, endAt));
  let vehicle = free[0] ?? null;
  if (params.vehicleId) {
    const asked = res.vehicles.find((v) => v.id === params.vehicleId);
    const wrong = asked ? purposeProblem(asked, params.componentType) : null;
    if (!asked) {
      problems.push({ code: "VEHICLE_UNAVAILABLE", message: "That car isn't active at this location." });
    } else if (wrong) {
      problems.push({ code: "VEHICLE_WRONG_PURPOSE", message: wrong });
    } else if (overlaps(asked.busy, startAt, endAt)) {
      problems.push({ code: "VEHICLE_BUSY", message: `${asked.name} is in use or blocked then.` });
    } else {
      vehicle = asked;
    }
  } else if (!vehicle) {
    problems.push({ code: "NO_VEHICLE", message: params.componentType === "ROAD_TEST" ? "No road-test car is free at that time." : "No car is free at that time." });
  }

  if (params.enrollmentId) {
    const enrollment = await storage.getEnrollmentById(params.enrollmentId, params.tenantId);
    if (enrollment?.status === "awaiting_approval") {
      problems.push({ code: "AWAITING_APPROVAL", message: "This enrollment is waiting for the school's approval." });
    }
    const busy = await studentBusy(params.tenantId, params.enrollmentId, res.sessions);
    if (overlaps(busy, startAt, endAt)) problems.push({ code: "STUDENT_BUSY", message: "The student already has a lesson then." });
    if (!params.sessionId) {
      const tenant = await storage.getTenant(params.tenantId);
      const blocked = tenant ? await feesBlock(tenant, params.enrollmentId) : null;
      if (blocked) problems.push({ code: "FEES_OWED", message: blocked.message });
      if (params.componentType === "ROAD_TEST") {
        const refusal = await roadTestBlock(params.tenantId, params.enrollmentId);
        if (refusal) problems.push({ code: "ROAD_TEST_NOT_ELIGIBLE", message: refusal.message });
      }
    }
    if (!params.sessionId && params.componentType === "BTW_PAIR") {
      // SCH-3: a new pair lesson; this teen takes the first seat.
      const minutes = Math.round((endAt.getTime() - startAt.getTime()) / 60000);
      const e = await storage.pairEligibility(params.enrollmentId, params.tenantId, minutes);
      if (!e.ok && e.code !== "AWAITING_APPROVAL") {
        problems.push({ code: e.code === "NOT_ENOUGH_HOURS" || e.code === "IN_CLASS_GATE" ? e.code : "NOT_ELIGIBLE", message: e.reason ?? "Can't join a pair lesson." });
      }
    } else if (!params.sessionId) {
      const outstanding = await storage.getOutstandingComponents(params.enrollmentId, params.tenantId);
      if (outstanding.inClassGate) {
        problems.push({ code: "IN_CLASS_GATE", message: "The student must finish classroom hours first." });
      }
      const remaining = outstanding.components.find((c) => c.type === params.componentType)?.remainingHours ?? 0;
      const drive = await storage.getCreditBalance(params.enrollmentId, "DRIVE");
      if (remaining < hours || drive < hours) {
        problems.push({
          code: "NOT_ENOUGH_HOURS",
          message: `Needs ${hours}h; ${Math.min(remaining, drive)}h left for this lesson type.`,
        });
      }
    }
  }

  // Moving or resizing: a longer lesson needs the extra hours.
  if (params.sessionId) {
    const session = await storage.getScheduleSession(params.sessionId, params.tenantId);
    if (session) {
      const oldHours = Math.max(1, Math.ceil((new Date(session.endAt).getTime() - new Date(session.startAt).getTime()) / 3600000));
      const extra = hours - oldHours;
      if (extra > 0) {
        for (const b of await storage.getBookings(params.tenantId, { sessionId: session.id, status: "BOOKED" })) {
          if (!b.enrollmentId || !b.creditType) continue;
          const balance = await storage.getCreditBalance(b.enrollmentId, b.creditType);
          if (balance < extra) {
            problems.push({ code: "NOT_ENOUGH_HOURS", message: `Needs ${extra}h more; the student has ${balance}h left.` });
            break;
          }
        }
      }
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    vehicleId: vehicle?.id ?? null,
    vehicleName: vehicle?.name ?? null,
    freeVehicleIds: free.map((v) => v.id),
    hours,
  };
}


/** SCH-3: can this student take the free seat in a pair lesson? */
export async function checkPairJoin(params: { tenantId: number; sessionId: number; enrollmentId: number }): Promise<DropCheck> {
  const problems: DropCheck["problems"] = [];
  const session = await storage.getScheduleSession(params.sessionId, params.tenantId);
  const done = (vehicleId: number | null = null): DropCheck => ({
    ok: problems.length === 0, problems, vehicleId, vehicleName: null, freeVehicleIds: [],
    hours: session ? Math.max(1, Math.ceil((new Date(session.endAt).getTime() - new Date(session.startAt).getTime()) / 3600000)) : 0,
  });
  if (!session || session.type !== "BTW_PAIR" || session.status !== "SCHEDULED") {
    problems.push({ code: "NOT_PAIR", message: "Drop onto an open pair lesson, or onto an empty slot." });
    return done();
  }
  const booked = await storage.getBookings(params.tenantId, { sessionId: session.id, status: "BOOKED" });
  if (booked.some((b) => b.enrollmentId === params.enrollmentId)) {
    problems.push({ code: "STUDENT_BUSY", message: "The student is already in this lesson." });
  } else if (booked.length >= (session.capacity ?? 2)) {
    problems.push({ code: "FULL", message: "Both seats are taken." });
  }
  if (new Date(session.startAt) < new Date()) problems.push({ code: "IN_THE_PAST", message: "That lesson has already started." });
  const minutes = Math.round((new Date(session.endAt).getTime() - new Date(session.startAt).getTime()) / 60000);
  const e = await storage.pairEligibility(params.enrollmentId, params.tenantId, minutes);
  if (!e.ok) {
    const code: DropProblemCode = e.code === "NOT_ENOUGH_HOURS" || e.code === "IN_CLASS_GATE" || e.code === "AWAITING_APPROVAL" ? e.code : "NOT_ELIGIBLE";
    problems.push({ code, message: e.reason ?? "Can't join a pair lesson." });
  }
  const tenant = await storage.getTenant(params.tenantId);
  const blocked = tenant ? await feesBlock(tenant, params.enrollmentId) : null;
  if (blocked) problems.push({ code: "FEES_OWED", message: blocked.message });
  const enrollment = await storage.getEnrollmentById(params.enrollmentId, params.tenantId);
  if (enrollment?.locationId && session.locationId && enrollment.locationId !== session.locationId) {
    problems.push({ code: "NOT_ELIGIBLE", message: "The student is enrolled at another location." });
  }
  const others = (await storage.getScheduleSessions(params.tenantId, { from: new Date(new Date(session.startAt).getTime() - 86400000), to: new Date(session.endAt) }))
    .filter((x) => x.status !== "CANCELLED" && x.id !== session.id);
  const busy = await studentBusy(params.tenantId, params.enrollmentId, others);
  if (busy.some((b) => b.startAt < new Date(session.endAt) && b.endAt > new Date(session.startAt))) {
    problems.push({ code: "STUDENT_BUSY", message: "The student already has a lesson then." });
  }
  return done(session.vehicleId);
}
