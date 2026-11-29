// STU-3: the eligibility rules on their own (no database).
import { test } from "node:test";
import assert from "node:assert/strict";

// The module imports storage; a pool that never connects keeps this DB-less.
process.env.DATABASE_URL ||= "postgres://unused@127.0.0.1:1/none";
const { evaluateEligibility, TEXAS_DEFAULTS, toYmd } = await import("../lib/road-test");

const hoursDone = [
  { type: "IN_CLASS", requiredHours: 32, attendedHours: 32 },
  { type: "BTW_PRACTICE", requiredHours: 7, attendedHours: 7 },
  { type: "BTW_OBSERVATION", requiredHours: 7, attendedHours: 7 },
];
const codes = (rs: Array<{ code: string }>) => rs.map((r) => r.code).sort();

test("the acceptance case: hours done, permit 150 of 180 days, $50 owed", () => {
  const e = evaluateEligibility(TEXAS_DEFAULTS, {
    today: "2026-11-29", dateOfBirth: "2009-03-10", permitIssuedAt: "2026-07-02", components: hoursDone, amountOwedCents: 5000,
  });
  assert.equal(e.eligible, false);
  assert.deepEqual(codes(e.outstanding), ["NO_MONEY_OWED", "PERMIT_HELD"]);
  assert.equal(e.eligibleFrom, "2026-12-29");
  assert.equal(e.amountOwedCents, 5000);
  assert.match(e.outstanding.find((r) => r.code === "NO_MONEY_OWED")!.detail, /\$50\.00/);
  assert.deepEqual(codes(e.completed), ["CLASSROOM_HOURS", "MIN_AGE", "OBSERVATION_HOURS", "PRACTICE_HOURS"]);
});

test("eligible when everything is met; eligibleFrom is today", () => {
  const e = evaluateEligibility(TEXAS_DEFAULTS, {
    today: "2026-11-29", dateOfBirth: "2009-03-10", permitIssuedAt: "2026-05-01", components: hoursDone, amountOwedCents: 0,
  });
  assert.equal(e.eligible, true);
  assert.equal(e.eligibleFrom, "2026-11-29");
});

test("hours short, too young, missing dates", () => {
  const short = evaluateEligibility(TEXAS_DEFAULTS, {
    today: "2026-11-29", dateOfBirth: "2011-01-15", permitIssuedAt: null,
    components: [{ type: "BTW_PRACTICE", requiredHours: 7, attendedHours: 4 }], amountOwedCents: 0,
  });
  assert.deepEqual(codes(short.outstanding), ["MIN_AGE", "PERMIT_HELD", "PRACTICE_HOURS"]);
  assert.equal(short.eligibleFrom, null, "unknown without a permit date");
  assert.match(short.outstanding.find((r) => r.code === "MIN_AGE")!.detail, /Turns 16 on Jan 15, 2027/);

  const noDob = evaluateEligibility(TEXAS_DEFAULTS, { today: "2026-11-29", dateOfBirth: null, permitIssuedAt: "2026-01-01", components: [], amountOwedCents: 0 });
  assert.deepEqual(codes(noDob.outstanding), ["MIN_AGE"]);
  assert.equal(noDob.eligibleFrom, null);
});

test("adults have no holding period by default; a teen turning 18 only waits until 18", () => {
  const adult = evaluateEligibility(TEXAS_DEFAULTS, { today: "2026-11-29", dateOfBirth: "1990-06-01", permitIssuedAt: null, components: [], amountOwedCents: 0 });
  assert.equal(adult.eligible, true);
  const nearly18 = evaluateEligibility(TEXAS_DEFAULTS, { today: "2026-11-29", dateOfBirth: "2008-12-15", permitIssuedAt: "2026-11-01", components: [], amountOwedCents: 0 });
  assert.equal(nearly18.eligibleFrom, "2026-12-15");
});

test("rules can be switched off; dates parse in either format", () => {
  const loose = evaluateEligibility({ ...TEXAS_DEFAULTS, requireHours: false, blockOnOwed: false, permitDaysUnder18: 0 }, {
    today: "2026-11-29", dateOfBirth: "2009-03-10", permitIssuedAt: null,
    components: [{ type: "BTW_PRACTICE", requiredHours: 7, attendedHours: 0 }], amountOwedCents: 9999,
  });
  assert.equal(loose.eligible, true);
  assert.equal(toYmd("03/10/2009"), "2009-03-10");
  assert.equal(toYmd("2009-03-10T00:00:00.000Z"), "2009-03-10");
  assert.equal(toYmd("soon"), null);
});
