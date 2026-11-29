// STU-2: journey steps from a student's records (no database).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { JourneyInputs } from "../lib/journey";

// The module imports storage; a pool that never connects keeps this DB-less.
process.env.DATABASE_URL ||= "postgres://unused@127.0.0.1:1/none";
const { computeJourney } = await import("../lib/journey");

const today = "2026-11-29";
const teenComponents = [
  { type: "IN_CLASS", requiredHours: 32, attendedHours: 32 },
  { type: "BTW_PRACTICE", requiredHours: 7, attendedHours: 0 },
  { type: "BTW_OBSERVATION", requiredHours: 7, attendedHours: 0 },
  { type: "ROAD_TEST", requiredHours: 1, attendedHours: 0 },
];

function inputs(over: Partial<JourneyInputs> = {}): JourneyInputs {
  return {
    enrollment: { id: 1, status: "confirmed", dateOfBirth: "2009-03-10", permitIssuedAt: null, journeyOverrides: null },
    tenant: { requireEnrollmentApproval: true, journeyConfig: null, roadTestRules: null },
    packageAudience: "TEENS",
    member: null,
    components: teenComponents,
    amountOwedCents: 0,
    today,
    ...over,
  };
}

test("a teen who paid and finished classroom, with no permit: step 4 of 8, upload your learner permit", () => {
  const j = computeJourney(inputs());
  assert.equal(j.audience, "TEEN");
  assert.equal(j.total, 8);
  assert.equal(j.current, 4);
  assert.equal(j.summary, "Step 4 of 8: Upload your learner permit");
  assert.deepEqual(j.steps.map((s) => s.status), ["done", "done", "done", "now", "next", "next", "next", "next"]);
  assert.deepEqual(j.steps.map((s) => s.key), ["ENROLL_PAY", "APPROVAL", "CLASSROOM", "PERMIT", "DRIVING", "ROAD_TEST_ELIGIBLE", "ROAD_TEST", "DONE"]);
  assert.equal(j.steps[3].href, "/admin/my-profile");
  assert.equal(j.steps[4].action, null, "only the current step has an action");
});

test("an adult with only a road test package has a 2-step journey", () => {
  const j = computeJourney(inputs({
    packageAudience: "ADULTS",
    enrollment: { id: 2, status: "confirmed", dateOfBirth: "1990-01-01", permitIssuedAt: null, journeyOverrides: null },
    components: [{ type: "ROAD_TEST", requiredHours: 0, attendedHours: 0 }],
  }));
  assert.equal(j.audience, "ADULT");
  assert.deepEqual(j.steps.map((s) => s.key), ["ENROLL_PAY", "ROAD_TEST"]);
  assert.equal(j.summary, "Step 2 of 2: Book your road test");
});

test("steps follow the records: unpaid, awaiting approval, permit, driving, eligibility, done", () => {
  assert.equal(computeJourney(inputs({ enrollment: { id: 1, status: "pending_payment", dateOfBirth: "2009-03-10", permitIssuedAt: null, journeyOverrides: null } })).summary,
    "Step 1 of 8: Finish paying for your enrollment");
  assert.equal(computeJourney(inputs({ enrollment: { id: 1, status: "awaiting_approval", dateOfBirth: "2009-03-10", permitIssuedAt: null, journeyOverrides: null } })).current, 2);
  // No approval at this school: the step isn't shown.
  assert.equal(computeJourney(inputs({ tenant: { requireEnrollmentApproval: false, journeyConfig: null, roadTestRules: null } })).total, 7);

  const member = { dateOfBirth: null, permitNumber: null, permitIssuedAt: "2026-09-01" };
  const driving = computeJourney(inputs({ member }));
  assert.equal(driving.summary, "Step 5 of 8: Book your next driving lesson");
  assert.match(driving.steps[3].detail!, /Issued Sep 1, 2026/);

  // Hours done, but the permit hasn't been held 180 days yet.
  const hoursDone = teenComponents.map((c) => (c.type === "ROAD_TEST" ? c : { ...c, attendedHours: c.requiredHours }));
  const waiting = computeJourney(inputs({ member, components: hoursDone }));
  assert.equal(waiting.current, 6);
  assert.equal(waiting.summary, "Step 6 of 8: You can take the road test from Feb 28, 2027");
  assert.equal(computeJourney(inputs({ member: { ...member, permitIssuedAt: "2026-01-01" }, components: hoursDone, amountOwedCents: 4000 })).summary,
    "Step 6 of 8: Pay what you owe");

  const taken = hoursDone.map((c) => (c.type === "ROAD_TEST" ? { ...c, attendedHours: 1 } : c));
  const done = computeJourney(inputs({ member, components: taken }));
  assert.equal(done.complete, true);
  assert.equal(done.summary, "All 8 steps done");
});

test("a package for both audiences uses the student's age", () => {
  assert.equal(computeJourney(inputs({ packageAudience: "BOTH" })).audience, "TEEN");
  assert.equal(computeJourney(inputs({ packageAudience: "BOTH", enrollment: { id: 1, status: "confirmed", dateOfBirth: "2000-01-01", permitIssuedAt: null, journeyOverrides: null } })).audience, "ADULT");
  assert.equal(computeJourney(inputs({ packageAudience: "BOTH", enrollment: { id: 1, status: "confirmed", dateOfBirth: null, permitIssuedAt: null, journeyOverrides: null } })).audience, "TEEN");
});

test("a school rewords or hides steps; an admin override wins over the records", () => {
  const j = computeJourney(inputs({
    tenant: {
      requireEnrollmentApproval: true, roadTestRules: null,
      journeyConfig: { TEEN: { PERMIT: { label: "Learner license", action: "Bring your learner license to the office" }, APPROVAL: { hidden: true } } },
    },
  }));
  assert.equal(j.total, 7);
  assert.equal(j.summary, "Step 3 of 7: Bring your learner license to the office");
  assert.equal(j.steps[2].label, "Learner license");

  const o = computeJourney(inputs({
    enrollment: {
      id: 1, status: "confirmed", dateOfBirth: "2009-03-10", permitIssuedAt: null,
      journeyOverrides: { PERMIT: { done: true, note: "Seen the paper permit", by: "u", at: "2026-11-29T00:00:00Z" } },
    },
  }));
  assert.equal(o.current, 5);
  assert.equal(o.steps[3].status, "done");
  assert.match(o.steps[3].detail!, /Office: Seen the paper permit/);
});
