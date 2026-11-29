// FIX-1: instructor availability in the location's time zone.
//
// Availability blocks are wall-clock times ("15:00"–"17:00" on dayOfWeek 1)
// at a location. They mean that time *at the location*, not on the server
// (Railway runs in UTC). Everything here works on real instants and converts
// through the IANA zone, so DST changes are handled.

import { fromZonedTime, formatInTimeZone } from "date-fns-tz";

export const DEFAULT_TIME_ZONE = "America/Chicago";

export interface AvailabilityBlock {
  dayOfWeek: number; // 0 = Sunday, as Date.getDay()
  startTime: string; // "HH:MM"
  endTime: string; // "HH:MM"
  locationId?: number | null;
}

export interface TimeWindow {
  startAt: Date;
  endAt: Date;
}

/** Maps a block's locationId to its IANA time zone. */
export type TimeZoneResolver = (locationId: number | null | undefined) => string;

/**
 * Build a resolver from the school's locations: the block's location zone,
 * else the school's first location, else `fallback`, else America/Chicago.
 */
export function timeZoneResolver(
  locations: Array<{ id: number; timezone?: string | null }>,
  fallback?: string | null,
): TimeZoneResolver {
  const byId = new Map(locations.map((l) => [l.id, l.timezone || null]));
  const first = locations.find((l) => l.timezone)?.timezone || null;
  const schoolDefault = first || fallback || DEFAULT_TIME_ZONE;
  return (locationId) => (locationId != null && byId.get(locationId)) || schoolDefault;
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function parseHHMM(value: string): { h: number; m: number } | null {
  const [h, m] = String(value).split(":").map(Number);
  if (!Number.isFinite(h) || h < 0 || h > 24) return null;
  return { h, m: Number.isFinite(m) ? m : 0 };
}

/** The local calendar date ("yyyy-MM-dd") of `at` in `tz`. */
function localDate(at: Date, tz: string): string {
  return formatInTimeZone(at, tz, "yyyy-MM-dd");
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function weekday(ymd: string): number {
  return new Date(`${ymd}T12:00:00Z`).getUTCDay();
}

/**
 * Every availability window (as real instants) that overlaps [from, to].
 * Sorted by start.
 */
export function expandAvailabilityWindows(
  blocks: AvailabilityBlock[],
  from: Date,
  to: Date,
  tzFor: TimeZoneResolver,
): TimeWindow[] {
  const out: TimeWindow[] = [];
  for (const blk of blocks) {
    const s = parseHHMM(blk.startTime);
    const e = parseHHMM(blk.endTime);
    if (!s || !e) continue;
    const tz = tzFor(blk.locationId);
    // One day of slack each side covers any zone offset.
    let day = addDays(localDate(from, tz), -1);
    const last = addDays(localDate(to, tz), 1);
    while (day <= last) {
      if (weekday(day) === blk.dayOfWeek) {
        const startAt = fromZonedTime(`${day}T${pad(s.h)}:${pad(s.m)}:00`, tz);
        const endAt = fromZonedTime(`${day}T${pad(e.h)}:${pad(e.m)}:00`, tz);
        if (endAt > startAt && endAt > from && startAt < to) out.push({ startAt, endAt });
      }
      day = addDays(day, 1);
    }
  }
  return out.sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
}

/** True when [startAt, endAt] fits inside one availability window. */
export function isWithinAvailability(
  blocks: AvailabilityBlock[],
  startAt: Date,
  endAt: Date,
  tzFor: TimeZoneResolver,
): boolean {
  const windows = expandAvailabilityWindows(blocks, startAt, endAt, tzFor);
  return windows.some((w) => w.startAt <= startAt && w.endAt >= endAt);
}

/** "Mon, Nov 30, 2026 at 3:00 PM CST" in the location's zone, for emails and notifications. */
export function formatSessionTime(at: Date | string, tz: string): string {
  return formatInTimeZone(new Date(at), tz || DEFAULT_TIME_ZONE, "EEE, MMM d, yyyy 'at' h:mm a zzz");
}
