// SCH-2: resource matching. Given each instructor's availability and busy
// times, each vehicle's busy times and the student's own lessons, list the
// start times where an instructor, a car and the student are all free.
//
// Pure: the route loads the rows and passes them in, so this is easy to test.

import { formatInTimeZone } from "date-fns-tz";
import type { SchedulingPreferences } from "@shared/schema";
import type { TimeWindow } from "./availability";

export interface InstructorCandidate {
  id: string;
  name: string;
  windows: TimeWindow[]; // availability at this location, as instants
  busy: TimeWindow[]; // sessions and time off
  /** SCH-5: the instructor's sessions alone, to prefer lessons next to them. */
  lessons?: TimeWindow[];
}

export interface VehicleCandidate {
  id: number;
  name: string;
  busy: TimeWindow[]; // sessions (widened by the car's buffer) and vehicle blocks
  /** SCH-5: LESSON / PAIR / ROAD_TEST; null or empty means any. */
  purposes?: string[] | null;
  bufferMinutes?: number;
}

export interface SuggestInput {
  from: Date;
  to: Date;
  durationMin: number;
  stepMin: number;
  limit: number;
  /** Lessons can't start before this (normally now). */
  notBefore: Date;
  instructors: InstructorCandidate[];
  /** null when the lesson needs no car. */
  vehicles: VehicleCandidate[] | null;
  studentBusy: TimeWindow[];
  preferences?: SchedulingPreferences | null;
  timeZone: string;
  /** SCH-5: the student's previous instructor, ranked first. */
  preferInstructorId?: string | null;
  /** SCH-5: "best" (default) ranks preferred slots first; "soonest" is plain time order. */
  order?: "best" | "soonest";
}

/** Why a suggestion ranks where it does. */
export type SuggestionReason = "PREVIOUS_INSTRUCTOR" | "NO_GAP";

export interface SlotSuggestion {
  startAt: string;
  endAt: string;
  instructorId: string;
  instructorName: string;
  vehicleId: number | null;
  vehicleName: string | null;
  /** Other free cars at that time, so the office can switch. */
  otherVehicleIds: number[];
  /** SCH-5: higher is better (previous instructor 2, next to the instructor's other lessons 1). */
  score: number;
  reasons: SuggestionReason[];
}

/** A lesson that starts or ends within this of another of the instructor's lessons leaves no real gap. */
const NO_GAP_MS = 15 * 60000;

const MIN = 60000;

function overlaps(list: TimeWindow[], start: number, end: number): boolean {
  return list.some((b) => b.startAt.getTime() < end && b.endAt.getTime() > start);
}

function minutes(hhmm: string | undefined): number | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(":").map(Number);
  if (!Number.isFinite(h)) return null;
  return h * 60 + (Number.isFinite(m) ? m : 0);
}

/** True when the lesson fits the student's preferred days and hours (location time). */
export function fitsPreferences(start: Date, end: Date, prefs: SchedulingPreferences | null | undefined, tz: string): boolean {
  if (!prefs) return true;
  if (prefs.daysOfWeek && prefs.daysOfWeek.length > 0) {
    const day = Number(formatInTimeZone(start, tz, "i")) % 7; // ISO 1..7 (Mon..Sun) -> 0 = Sunday
    if (!prefs.daysOfWeek.includes(day)) return false;
  }
  const earliest = minutes(prefs.earliest);
  const latest = minutes(prefs.latest);
  if (earliest == null && latest == null) return true;
  const s = minutes(formatInTimeZone(start, tz, "HH:mm"))!;
  const sameDay = formatInTimeZone(start, tz, "yyyy-MM-dd") === formatInTimeZone(end, tz, "yyyy-MM-dd");
  const e = sameDay ? minutes(formatInTimeZone(end, tz, "HH:mm"))! : 24 * 60;
  if (earliest != null && s < earliest) return false;
  if (latest != null && e > latest) return false;
  return true;
}

export function suggestSlots(input: SuggestInput): SlotSuggestion[] {
  const dur = input.durationMin * MIN;
  const step = input.stepMin * MIN;
  const lower = Math.max(input.from.getTime(), input.notBefore.getTime());
  const upper = input.to.getTime();
  const out: SlotSuggestion[] = [];

  for (const inst of input.instructors) {
    for (const w of inst.windows) {
      // Starts are aligned to the step from the window's start (e.g. :00, :15).
      let t = w.startAt.getTime();
      if (t < lower) t += Math.ceil((lower - t) / step) * step;
      for (; t + dur <= w.endAt.getTime() && t < upper; t += step) {
        const end = t + dur;
        if (overlaps(inst.busy, t, end)) continue;
        if (overlaps(input.studentBusy, t, end)) continue;
        if (!fitsPreferences(new Date(t), new Date(end), input.preferences, input.timeZone)) continue;
        let vehicleId: number | null = null;
        let vehicleName: string | null = null;
        let otherVehicleIds: number[] = [];
        if (input.vehicles) {
          const free = input.vehicles.filter((v) => !overlaps(v.busy, t, end));
          if (free.length === 0) continue;
          vehicleId = free[0].id;
          vehicleName = free[0].name;
          otherVehicleIds = free.slice(1).map((v) => v.id);
        }
        const reasons: SuggestionReason[] = [];
        if (input.preferInstructorId && inst.id === input.preferInstructorId) reasons.push("PREVIOUS_INSTRUCTOR");
        if ((inst.lessons ?? []).some((l) => Math.abs(l.endAt.getTime() - t) <= NO_GAP_MS || Math.abs(l.startAt.getTime() - end) <= NO_GAP_MS)) {
          reasons.push("NO_GAP");
        }
        out.push({
          startAt: new Date(t).toISOString(),
          endAt: new Date(end).toISOString(),
          instructorId: inst.id,
          instructorName: inst.name,
          vehicleId,
          vehicleName,
          otherVehicleIds,
          score: (reasons.includes("PREVIOUS_INSTRUCTOR") ? 2 : 0) + (reasons.includes("NO_GAP") ? 1 : 0),
          reasons,
        });
      }
    }
  }

  // Overlapping availability blocks can produce the same start twice.
  const seen = new Set<string>();
  return out
    .filter((s) => {
      const key = `${s.instructorId}|${s.startAt}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (input.order === "soonest" ? 0 : b.score - a.score)
      || a.startAt.localeCompare(b.startAt) || a.instructorName.localeCompare(b.instructorName))
    .slice(0, input.limit);
}
