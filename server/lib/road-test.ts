import type { RoadTestRules, Tenant } from "@shared/schema";
import { formatInTimeZone } from "date-fns-tz";
import { storage } from "../storage";

// STU-3: is a student ready for the road test? The rules are school settings
// (tenants.roadTestRules) over Texas defaults, to be confirmed with the client
// (question Q5): all package hours attended, 16 or older, permit held 180 days
// when under 18, and nothing owed.

export const TEXAS_DEFAULTS: RoadTestRules = {
  enforce: true,
  requireHours: true,
  minAge: 16,
  permitDaysUnder18: 180,
  permitDaysAdult: 0,
  blockOnOwed: true,
};

export function rulesFor(tenant: Pick<Tenant, "roadTestRules"> | null | undefined): RoadTestRules {
  return { ...TEXAS_DEFAULTS, ...(tenant?.roadTestRules ?? {}) };
}

export type RequirementCode =
  | "CLASSROOM_HOURS"
  | "PRACTICE_HOURS"
  | "OBSERVATION_HOURS"
  | "MIN_AGE"
  | "PERMIT_HELD"
  | "NO_MONEY_OWED";

export interface Requirement {
  code: RequirementCode;
  label: string;
  detail: string;
}

export interface Eligibility {
  eligible: boolean;
  /** The first day the time-based rules (age, permit) are met; null when a date is missing. */
  eligibleFrom: string | null;
  completed: Requirement[];
  outstanding: Requirement[];
  amountOwedCents: number;
}

export interface EligibilityInputs {
  /** YYYY-MM-DD in the school's time zone. */
  today: string;
  dateOfBirth: string | null;
  permitIssuedAt: string | null;
  components: Array<{ type: string; requiredHours: number; attendedHours: number }>;
  amountOwedCents: number;
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})/;

/** Accepts YYYY-MM-DD (or an ISO timestamp) and MM/DD/YYYY. */
export function toYmd(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = v.trim();
  const m = YMD.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (us) return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  return null;
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The date someone born on `dob` turns `years` (29 Feb → 1 Mar in other years). */
function birthday(dob: string, years: number): string {
  const [y, m, d] = dob.split("-").map(Number);
  const target = new Date(Date.UTC(y + years, m - 1, d, 12));
  return target.toISOString().slice(0, 10);
}

function ageOn(dob: string, day: string): number {
  const [y, m, d] = dob.split("-").map(Number);
  const [ty, tm, td] = day.split("-").map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

const hrs = (n: number) => `${Math.round(n * 10) / 10}h`;
const money = (c: number) => `$${(c / 100).toFixed(2)}`;
const pretty = (ymd: string) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
};

export function evaluateEligibility(rules: RoadTestRules, x: EligibilityInputs): Eligibility {
  const completed: Requirement[] = [];
  const outstanding: Requirement[] = [];
  const put = (ok: boolean, r: Requirement) => (ok ? completed : outstanding).push(r);

  if (rules.requireHours) {
    const HOURS: Array<[string, RequirementCode, string]> = [
      ["IN_CLASS", "CLASSROOM_HOURS", "Classroom hours"],
      ["BTW_PRACTICE", "PRACTICE_HOURS", "Driving practice hours"],
      ["BTW_OBSERVATION", "OBSERVATION_HOURS", "Observation hours"],
    ];
    for (const [type, code, label] of HOURS) {
      const c = x.components.find((k) => k.type === type);
      if (!c || c.requiredHours <= 0) continue;
      put(c.attendedHours >= c.requiredHours, { code, label, detail: `${hrs(c.attendedHours)} of ${hrs(c.requiredHours)} attended` });
    }
  }

  const dob = toYmd(x.dateOfBirth);
  const permit = toYmd(x.permitIssuedAt);
  const dates: Array<string | null> = [];

  if (rules.minAge > 0) {
    if (!dob) {
      put(false, { code: "MIN_AGE", label: `At least ${rules.minAge}`, detail: "No date of birth on file" });
      dates.push(null);
    } else {
      const from = birthday(dob, rules.minAge);
      dates.push(from);
      put(from <= x.today, { code: "MIN_AGE", label: `At least ${rules.minAge}`, detail: from <= x.today ? `Age ${ageOn(dob, x.today)}` : `Turns ${rules.minAge} on ${pretty(from)}` });
    }
  }

  // Under 18 on the test day uses the teen holding period. Without a date of
  // birth, assume the stricter rule.
  const under18 = dob ? ageOn(dob, x.today) < 18 : true;
  const days = under18 ? rules.permitDaysUnder18 : rules.permitDaysAdult;
  if (days > 0) {
    if (!permit) {
      put(false, { code: "PERMIT_HELD", label: `Permit held ${days} days`, detail: "No permit issue date on file" });
      dates.push(null);
    } else {
      let from = addDays(permit, days);
      // A teen who turns 18 before the holding period ends only needs the adult period.
      if (under18 && dob) {
        const adultFrom = addDays(permit, rules.permitDaysAdult);
        const eighteen = birthday(dob, 18);
        const alt = adultFrom > eighteen ? adultFrom : eighteen;
        if (alt < from) from = alt;
      }
      dates.push(from);
      put(from <= x.today, {
        code: "PERMIT_HELD", label: `Permit held ${days} days`,
        detail: from <= x.today ? `Issued ${pretty(permit)}` : `Issued ${pretty(permit)}; held long enough on ${pretty(from)}`,
      });
    }
  }

  if (rules.blockOnOwed) {
    put(x.amountOwedCents <= 0, { code: "NO_MONEY_OWED", label: "Nothing owed", detail: x.amountOwedCents > 0 ? `Owes ${money(x.amountOwedCents)}` : "Paid up" });
  }

  const eligibleFrom = dates.includes(null) ? null : dates.reduce<string>((a, b) => (b! > a ? b! : a), x.today);
  return { eligible: outstanding.length === 0, eligibleFrom, completed, outstanding, amountOwedCents: x.amountOwedCents };
}

/** Permit date and date of birth: the student's membership first, then the enrollment. */
export async function eligibilityFor(tenantId: number, enrollmentId: number): Promise<Eligibility | null> {
  const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
  if (!enrollment) return null;
  const tenant = await storage.getTenant(tenantId);
  const member = enrollment.userId
    ? (await storage.getTenantMemberRoles(tenantId, enrollment.userId)).find((m) => m.role === "student")
    : undefined;
  const tz = (await storage.getTimeZoneResolver(tenantId))(enrollment.locationId);
  const [outstanding, owed] = await Promise.all([
    storage.getOutstandingComponents(enrollment.id, tenantId),
    storage.amountOwedCents(enrollment.id, tenantId),
  ]);
  return evaluateEligibility(rulesFor(tenant), {
    today: formatInTimeZone(new Date(), tz, "yyyy-MM-dd"),
    dateOfBirth: enrollment.dateOfBirth || member?.dateOfBirth || null,
    permitIssuedAt: member?.permitIssuedAt || enrollment.permitIssuedAt || null,
    components: outstanding.components,
    amountOwedCents: owed,
  });
}

/**
 * Null when a road test may be booked; otherwise the refusal. An admin can
 * book anyway with a note (`override`), which is audited by the caller.
 */
export async function roadTestBlock(tenantId: number, enrollmentId: number, override?: string | null) {
  const tenant = await storage.getTenant(tenantId);
  if (!rulesFor(tenant).enforce) return null;
  const e = await eligibilityFor(tenantId, enrollmentId);
  if (!e || e.eligible || (override && override.trim())) return null;
  return {
    code: "NOT_ELIGIBLE_FOR_ROAD_TEST" as const,
    message: `Not eligible for the road test yet: ${e.outstanding.map((r) => `${r.label.toLowerCase()} (${r.detail.toLowerCase()})`).join("; ")}.`,
    eligibility: e,
  };
}
