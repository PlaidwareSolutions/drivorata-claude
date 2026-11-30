// INS-1: the instructor's phone-first home. My day lists the instructor's
// lessons and classes from today through the next 7 days, each with its
// students, attendance, hours left and the lesson note; My students lists the
// students they taught or will teach. The screen is client/src/pages/admin/my-day.tsx.

import { and, asc, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { db } from "./db";
import { storage } from "./storage";
import { studentKeyFor } from "./today";
import { bookings, enrollments, locations, scheduleSessions, vehicles } from "@shared/schema";

export interface MyDayStudent {
  bookingId: number;
  enrollmentId: number;
  studentKey: string;
  name: string;
  phone: string | null;
  status: string;
  hoursLeft: { classroom: number; drive: number };
  note: string | null;
}

export interface MyDaySession {
  id: number;
  type: string;
  startAt: string;
  endAt: string;
  locationName: string | null;
  vehicleName: string | null;
  students: MyDayStudent[];
}

export interface MyStudent {
  enrollmentId: number;
  studentKey: string;
  name: string;
  phone: string | null;
  hoursLeft: { classroom: number; drive: number };
  lastLessonAt: string | null;
  nextLessonAt: string | null;
  lastNote: string | null;
}

/** `allowed` = the instructor's location scope (null = every location). */
export async function buildMyDay(tenantId: number, instructorId: string, allowed: Set<number> | null, now = new Date(), days = 8) {
  const inLoc = (id: number | null | undefined) => allowed === null || id == null || allowed.has(id);
  const locs = await db.select().from(locations).where(eq(locations.tenantId, tenantId));
  const tz = locs.find((l) => inLoc(l.id))?.timezone || locs[0]?.timezone || "America/Chicago";
  const dayStart = fromZonedTime(`${formatInTimeZone(now, tz, "yyyy-MM-dd")}T00:00:00`, tz);
  const rangeEnd = new Date(dayStart.getTime() + days * 24 * 3600_000);
  const historyStart = new Date(dayStart.getTime() - 60 * 24 * 3600_000);

  // Sessions the instructor teaches, from 60 days back (for My students) to the end of the range.
  const sessions = (await db.select().from(scheduleSessions)
    .where(and(eq(scheduleSessions.tenantId, tenantId), eq(scheduleSessions.instructorId, instructorId),
      gte(scheduleSessions.startAt, historyStart), lt(scheduleSessions.startAt, rangeEnd), ne(scheduleSessions.status, "CANCELLED")))
    .orderBy(asc(scheduleSessions.startAt)))
    .filter((s) => inLoc(s.locationId));
  const sessionIds = sessions.map((s) => s.id);
  const seats = sessionIds.length
    ? await db.select().from(bookings).where(and(inArray(bookings.sessionId, sessionIds), ne(bookings.status, "CANCELLED")))
    : [];
  const enrollmentIds = Array.from(new Set(seats.map((b) => b.enrollmentId)));
  const enrs = enrollmentIds.length
    ? new Map((await db.select().from(enrollments).where(inArray(enrollments.id, enrollmentIds))).map((e) => [e.id, e]))
    : new Map();
  const balances = await storage.getCreditBalances(enrollmentIds);
  const cars = new Map((await db.select().from(vehicles).where(eq(vehicles.tenantId, tenantId))).map((v) => [v.id, v.name]));
  const locName = new Map(locs.map((l) => [l.id, l.name]));
  const sessionById = new Map(sessions.map((s) => [s.id, s]));

  const student = (b: typeof seats[number]): MyDayStudent | null => {
    const e = enrs.get(b.enrollmentId);
    if (!e) return null;
    return {
      bookingId: b.id, enrollmentId: e.id, studentKey: studentKeyFor(e), name: `${e.firstName} ${e.lastName}`.trim(),
      phone: e.phone ?? null, status: b.status, hoursLeft: balances.get(e.id) ?? { classroom: 0, drive: 0 }, note: b.instructorNote ?? null,
    };
  };

  const upcoming: MyDaySession[] = sessions
    .filter((s) => new Date(s.startAt) >= dayStart)
    .map((s) => ({
      id: s.id, type: s.type, startAt: new Date(s.startAt).toISOString(), endAt: new Date(s.endAt).toISOString(),
      locationName: s.locationId ? locName.get(s.locationId) ?? null : null,
      vehicleName: s.vehicleId ? cars.get(s.vehicleId) ?? null : null,
      students: seats.filter((b) => b.sessionId === s.id).map(student).filter((x): x is MyDayStudent => !!x),
    }));

  // My students: one row per enrollment, newest note first.
  const byEnrollment = new Map<number, MyStudent>();
  for (const b of seats) {
    const s = sessionById.get(b.sessionId)!;
    const e = enrs.get(b.enrollmentId);
    if (!e) continue;
    const at = new Date(s.startAt);
    const row = byEnrollment.get(e.id) ?? {
      enrollmentId: e.id, studentKey: studentKeyFor(e), name: `${e.firstName} ${e.lastName}`.trim(), phone: e.phone ?? null,
      hoursLeft: balances.get(e.id) ?? { classroom: 0, drive: 0 }, lastLessonAt: null, nextLessonAt: null, lastNote: null,
    };
    if (at < now) {
      if (!row.lastLessonAt || at > new Date(row.lastLessonAt)) {
        row.lastLessonAt = at.toISOString();
        if (b.instructorNote) row.lastNote = b.instructorNote;
      }
    } else if (!row.nextLessonAt || at < new Date(row.nextLessonAt)) {
      row.nextLessonAt = at.toISOString();
    }
    byEnrollment.set(e.id, row);
  }
  const students = Array.from(byEnrollment.values()).sort((a, b) => a.name.localeCompare(b.name));

  return { timezone: tz, from: dayStart.toISOString(), sessions: upcoming, students };
}
