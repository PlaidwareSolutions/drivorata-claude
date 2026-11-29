import type { Enrollment, JourneyAudience, JourneyOverride, Package, Tenant, TenantMember } from "@shared/schema";
import { formatInTimeZone } from "date-fns-tz";
import { storage } from "../storage";
import { evaluateEligibility, rulesFor, toYmd, type Eligibility } from "./road-test";
import { DEFAULT_STEPS, type JourneyStepKey } from "@shared/journey";

export { DEFAULT_STEPS, type JourneyStepKey };

// STU-2: where a student is, as ordered steps computed from their records.
// Each step's wording can be changed per school (tenants.journeyConfig); an
// admin can mark a step done or not done with a note (enrollments.journeyOverrides).
// STATE-1 can later choose a different step list by state.

export interface JourneyStep {
  key: JourneyStepKey;
  label: string;
  status: "done" | "now" | "next";
  /** What the records say, e.g. "4h of 6h attended". */
  detail: string | null;
  /** The one thing to do while this step is current. */
  action: string | null;
  /** Where the student does it, in the student portal. */
  href: string | null;
  override: JourneyOverride | null;
}

export interface Journey {
  enrollmentId: number;
  audience: JourneyAudience;
  steps: JourneyStep[];
  /** 1-based position of the current step; equals total when complete. */
  current: number;
  total: number;
  complete: boolean;
  /** "Step 4 of 8: Upload your learner permit" */
  summary: string;
}

export const STEP_KEYS = Array.from(new Set(Object.values(DEFAULT_STEPS).flat().map((s) => s.key)));

const UNPAID = new Set(["pending", "pending_payment", "cancelled", "refunded"]);

export interface JourneyInputs {
  enrollment: Pick<Enrollment, "id" | "status" | "dateOfBirth" | "permitIssuedAt" | "journeyOverrides">;
  tenant: Pick<Tenant, "requireEnrollmentApproval" | "journeyConfig" | "roadTestRules">;
  packageAudience: Package["audience"] | null;
  member: Pick<TenantMember, "dateOfBirth" | "permitIssuedAt" | "permitNumber"> | null;
  components: Array<{ type: string; requiredHours: number; attendedHours: number }>;
  amountOwedCents: number;
  /** YYYY-MM-DD in the school's time zone. */
  today: string;
}

function ageOn(dob: string, day: string): number {
  const [y, m, d] = dob.split("-").map(Number);
  const [ty, tm, td] = day.split("-").map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

export function audienceFor(x: Pick<JourneyInputs, "packageAudience" | "enrollment" | "member" | "today">): JourneyAudience {
  if (x.packageAudience === "TEENS") return "TEEN";
  if (x.packageAudience === "ADULTS") return "ADULT";
  const dob = toYmd(x.enrollment.dateOfBirth || x.member?.dateOfBirth || null);
  // No date of birth: assume the longer teen path.
  return !dob || ageOn(dob, x.today) < 18 ? "TEEN" : "ADULT";
}

const hrs = (n: number) => `${Math.round(n * 10) / 10}h`;
const pretty = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

/** Pure: the journey for one enrollment. */
export function computeJourney(x: JourneyInputs): Journey {
  const audience = audienceFor(x);
  const comp = (type: string) => x.components.find((c) => c.type === type && c.requiredHours > 0);
  const hoursDone = (types: string[]) => {
    const cs = types.map(comp).filter((c): c is NonNullable<typeof c> => !!c);
    return {
      has: cs.length > 0,
      done: cs.every((c) => c.attendedHours >= c.requiredHours),
      detail: cs.map((c) => `${hrs(c.attendedHours)} of ${hrs(c.requiredHours)}`).join(", ") + " attended",
    };
  };
  const hasRoadTest = x.components.some((c) => c.type === "ROAD_TEST");
  const roadTestTaken = x.components.some((c) => c.type === "ROAD_TEST" && c.attendedHours > 0);
  const status = x.enrollment.status ?? "pending";
  const paid = !UNPAID.has(status);
  const awaiting = status === "awaiting_approval";
  const permitOnFile = !!(x.member?.permitIssuedAt || x.member?.permitNumber || x.enrollment.permitIssuedAt);
  const classroom = hoursDone(["IN_CLASS"]);
  const driving = hoursDone(["BTW_PRACTICE", "BTW_OBSERVATION"]);

  let eligibility: Eligibility | null = null;
  const facts: Partial<Record<JourneyStepKey, { applies: boolean; done: boolean; detail: string | null; action?: string | null }>> = {
    ENROLL_PAY: {
      applies: true,
      // Adults have no approval step, so they wait here while the office approves.
      done: paid && (audience === "TEEN" || !awaiting),
      detail: paid ? (awaiting && audience === "ADULT" ? "Paid; waiting for the office to approve" : "Paid") : "Not paid yet",
      action: paid && awaiting ? "Wait for the office to approve your enrollment" : undefined,
    },
    APPROVAL: { applies: !!x.tenant.requireEnrollmentApproval, done: paid && !awaiting, detail: awaiting ? "Waiting for the office" : paid ? "Approved" : null },
    CLASSROOM: { applies: classroom.has, done: classroom.done, detail: classroom.has ? classroom.detail : null },
    ADULT_COURSE: { applies: classroom.has, done: classroom.done, detail: classroom.has ? classroom.detail : null },
    PERMIT: {
      applies: true,
      done: permitOnFile,
      detail: x.member?.permitIssuedAt || x.enrollment.permitIssuedAt
        ? `Issued ${pretty(toYmd(x.member?.permitIssuedAt || x.enrollment.permitIssuedAt)!)}`
        : permitOnFile ? "Permit number on file" : "No permit on file",
    },
    DRIVING: { applies: driving.has, done: driving.done, detail: driving.has ? driving.detail : null },
    ROAD_TEST: { applies: hasRoadTest, done: roadTestTaken, detail: roadTestTaken ? "Taken" : null },
  };
  if (hasRoadTest && audience === "TEEN") {
    eligibility = evaluateEligibility(rulesFor(x.tenant), {
      today: x.today,
      dateOfBirth: x.enrollment.dateOfBirth || x.member?.dateOfBirth || null,
      permitIssuedAt: x.member?.permitIssuedAt || x.enrollment.permitIssuedAt || null,
      components: x.components,
      amountOwedCents: x.amountOwedCents,
    });
    const first = eligibility.outstanding[0];
    const owes = eligibility.outstanding.some((r) => r.code === "NO_MONEY_OWED");
    const waiting = eligibility.outstanding.every((r) => r.code === "MIN_AGE" || r.code === "PERMIT_HELD");
    facts.ROAD_TEST_ELIGIBLE = {
      applies: true,
      done: eligibility.eligible || roadTestTaken,
      detail: first ? `${first.label}: ${first.detail}` : "Eligible",
      action: owes ? "Pay what you owe" : waiting && eligibility.eligibleFrom && eligibility.eligibleFrom > x.today
        ? `You can take the road test from ${pretty(eligibility.eligibleFrom)}` : undefined,
    };
  }

  const config = x.tenant.journeyConfig?.[audience] ?? {};
  const overrides = x.enrollment.journeyOverrides ?? {};
  const defs = DEFAULT_STEPS[audience].filter((d) => !config[d.key]?.hidden && (d.key === "DONE" || facts[d.key]?.applies));

  const built = defs.map((d) => {
    const f = facts[d.key];
    const o = overrides[d.key] ?? null;
    return {
      key: d.key,
      label: config[d.key]?.label?.trim() || d.label,
      done: o ? o.done : f?.done ?? false,
      detail: o?.note ? `${f?.detail ? `${f.detail}. ` : ""}Office: ${o.note}` : f?.detail ?? null,
      action: config[d.key]?.action?.trim() || f?.action || d.action,
      href: d.href,
      override: o,
    };
  });
  // Done is done when everything before it is, unless the office says otherwise.
  const doneStep = built.find((b) => b.key === "DONE");
  if (doneStep && !doneStep.override) {
    doneStep.done = status === "completed" || built.every((b) => b.key === "DONE" || b.done);
  }

  const nowIdx = built.findIndex((b) => !b.done);
  const steps: JourneyStep[] = built.map((b, i) => ({
    key: b.key,
    label: b.label,
    status: b.done ? "done" : i === nowIdx ? "now" : "next",
    detail: b.detail,
    action: !b.done && i === nowIdx ? b.action : null,
    href: !b.done && i === nowIdx ? b.href : null,
    override: b.override,
  }));
  const total = steps.length;
  const complete = nowIdx === -1;
  const current = complete ? total : nowIdx + 1;
  const now = steps[nowIdx];
  const summary = complete ? `All ${total} steps done` : `Step ${current} of ${total}: ${now.action ?? now.label}`;
  return { enrollmentId: x.enrollment.id, audience, steps, current, total, complete, summary };
}

/** Loads what the journey needs and computes it. */
export async function journeyFor(tenantId: number, enrollmentId: number): Promise<Journey | null> {
  const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
  if (!enrollment) return null;
  const [tenant, pkg, member, tzOf, outstanding, owed] = await Promise.all([
    storage.getTenant(tenantId),
    enrollment.packageId ? storage.getPackage(enrollment.packageId) : Promise.resolve(undefined),
    enrollment.userId
      ? storage.getTenantMemberRoles(tenantId, enrollment.userId).then((r) => r.find((m) => m.role === "student") ?? null)
      : Promise.resolve(null),
    storage.getTimeZoneResolver(tenantId),
    storage.getOutstandingComponents(enrollment.id, tenantId),
    storage.amountOwedCents(enrollment.id, tenantId),
  ]);
  if (!tenant) return null;
  return computeJourney({
    enrollment,
    tenant,
    packageAudience: pkg && pkg.tenantId === tenantId ? pkg.audience : null,
    member,
    components: outstanding.components,
    amountOwedCents: owed,
    today: formatInTimeZone(new Date(), tzOf(enrollment.locationId), "yyyy-MM-dd"),
  });
}

/**
 * Records which steps are done and, when the school turns it on, emails the
 * student about steps that just completed. The first sync only records, so
 * turning the feature on doesn't email everyone about steps done long ago.
 */
export async function syncJourney(tenantId: number, enrollmentId: number): Promise<Journey | null> {
  const journey = await journeyFor(tenantId, enrollmentId);
  if (!journey) return null;
  const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
  if (!enrollment) return journey;
  const done = journey.steps.filter((s) => s.status === "done").map((s) => s.key);
  const before = enrollment.journeyStepsDone;
  const same = before && before.length === done.length && done.every((k) => before.includes(k));
  if (same) return journey;
  await storage.updateEnrollment(enrollmentId, tenantId, { journeyStepsDone: done } as any);
  if (!before) return journey;
  // Paying and approval already send their own emails.
  const fresh = journey.steps.filter((s) => s.status === "done" && !before.includes(s.key) && s.key !== "ENROLL_PAY" && s.key !== "APPROVAL");
  if (fresh.length === 0) return journey;
  const tenant = await storage.getTenant(tenantId);
  if (tenant?.journeyEmails) {
    const { sendJourneyStepEmail } = await import("../enrollment-emails");
    await sendJourneyStepEmail(tenantId, enrollmentId, fresh.map((s) => s.label), journey);
  }
  return journey;
}

/** Fire-and-forget for routes that change what a journey reads. */
export function syncJourneySoon(tenantId: number, enrollmentId: number | null | undefined): void {
  if (!enrollmentId) return;
  syncJourney(tenantId, enrollmentId).catch((err) => console.error("journey sync failed:", err));
}
