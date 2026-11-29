// FIX-1: availability blocks are wall-clock times at the location, and the
// maths must hold with the server in UTC (Railway) and across DST changes.
process.env.TZ = "UTC";

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  expandAvailabilityWindows,
  isWithinAvailability,
  timeZoneResolver,
  formatSessionTime,
} from "../lib/availability";

const central = timeZoneResolver([{ id: 1, timezone: "America/Chicago" }]);
const at = (iso: string) => new Date(iso);
const mon = (start: string, end: string) => [{ dayOfWeek: 1, startTime: start, endTime: end, locationId: 1 }];

test("the process really is in UTC for these tests", () => {
  assert.equal(new Date("2026-12-07T15:00:00Z").getHours(), 15);
});

test("a Monday 15:00-17:00 Central block accepts 15:00-16:00 CT and rejects 17:30-18:30 CT", () => {
  const blocks = mon("15:00", "17:00");
  // 2026-12-07 is a Monday, CST = UTC-6.
  assert.equal(isWithinAvailability(blocks, at("2026-12-07T21:00:00Z"), at("2026-12-07T22:00:00Z"), central), true);
  assert.equal(isWithinAvailability(blocks, at("2026-12-07T22:00:00Z"), at("2026-12-07T23:00:00Z"), central), true, "16-17 CT fits exactly");
  assert.equal(isWithinAvailability(blocks, at("2026-12-07T23:30:00Z"), at("2026-12-08T00:30:00Z"), central), false);
  // The old server-clock bug: 15:00 UTC (9 AM CT) must be rejected.
  assert.equal(isWithinAvailability(blocks, at("2026-12-07T15:00:00Z"), at("2026-12-07T16:00:00Z"), central), false);
});

test("an evening block that crosses UTC midnight stays on the local day", () => {
  const blocks = mon("18:00", "20:00");
  // Monday 18:30-19:30 CT = Tuesday 00:30-01:30 UTC.
  assert.equal(isWithinAvailability(blocks, at("2026-12-08T00:30:00Z"), at("2026-12-08T01:30:00Z"), central), true);
  // Tuesday 18:30 CT is not Monday.
  assert.equal(isWithinAvailability(blocks, at("2026-12-09T00:30:00Z"), at("2026-12-09T01:30:00Z"), central), false);
});

test("spring-forward weekend (2027-03-13/14): Saturday is CST, Sunday is CDT", () => {
  const sat = [{ dayOfWeek: 6, startTime: "15:00", endTime: "17:00", locationId: 1 }];
  const sun = [{ dayOfWeek: 0, startTime: "15:00", endTime: "17:00", locationId: 1 }];
  assert.equal(isWithinAvailability(sat, at("2027-03-13T21:00:00Z"), at("2027-03-13T22:00:00Z"), central), true);
  assert.equal(isWithinAvailability(sun, at("2027-03-14T20:00:00Z"), at("2027-03-14T21:00:00Z"), central), true);
  assert.equal(isWithinAvailability(sun, at("2027-03-14T21:00:00Z"), at("2027-03-14T22:00:00Z"), central), true);
  assert.equal(isWithinAvailability(sun, at("2027-03-14T22:30:00Z"), at("2027-03-14T23:30:00Z"), central), false);
  const [w] = expandAvailabilityWindows(sun, at("2027-03-14T00:00:00Z"), at("2027-03-15T00:00:00Z"), central);
  assert.equal(w.startAt.toISOString(), "2027-03-14T20:00:00.000Z");
});

test("fall-back weekend (2026-10-31/11-01): Saturday is CDT, Sunday is CST", () => {
  const sat = [{ dayOfWeek: 6, startTime: "15:00", endTime: "17:00", locationId: 1 }];
  const sun = [{ dayOfWeek: 0, startTime: "15:00", endTime: "17:00", locationId: 1 }];
  assert.equal(isWithinAvailability(sat, at("2026-10-31T20:00:00Z"), at("2026-10-31T21:00:00Z"), central), true);
  assert.equal(isWithinAvailability(sun, at("2026-11-01T21:00:00Z"), at("2026-11-01T22:00:00Z"), central), true);
  assert.equal(isWithinAvailability(sun, at("2026-11-01T20:00:00Z"), at("2026-11-01T21:00:00Z"), central), false, "14:00 CST is before the block");
});

test("expandAvailabilityWindows lists each local day's window once", () => {
  const windows = expandAvailabilityWindows(mon("15:00", "17:00"), at("2026-12-07T00:00:00Z"), at("2026-12-21T06:00:00Z"), central);
  assert.deepEqual(windows.map((w) => w.startAt.toISOString()), [
    "2026-12-07T21:00:00.000Z",
    "2026-12-14T21:00:00.000Z",
  ]);
});

test("time zone fallback: block location, then the school's first location, then Chicago", () => {
  const tz = timeZoneResolver([{ id: 1, timezone: "America/Denver" }, { id: 2, timezone: "America/Chicago" }]);
  assert.equal(tz(2), "America/Chicago");
  assert.equal(tz(null), "America/Denver");
  assert.equal(tz(99), "America/Denver");
  assert.equal(timeZoneResolver([])(null), "America/Chicago");
  assert.equal(timeZoneResolver([], "America/New_York")(null), "America/New_York");
});

test("session times render in the location's zone", () => {
  assert.equal(formatSessionTime("2026-12-07T21:00:00Z", "America/Chicago"), "Mon, Dec 7, 2026 at 3:00 PM CST");
});
