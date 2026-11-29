import { storage } from "../storage";
import { eligibilityFor, toYmd } from "../lib/road-test";

// DOC-1: the student data a form field can be mapped to. Keys are stable:
// templates store them.

export const FORM_SOURCES: Array<{ key: string; label: string; group: string }> = [
  { key: "student.firstName", label: "First name", group: "Student" },
  { key: "student.lastName", label: "Last name", group: "Student" },
  { key: "student.fullName", label: "Full name", group: "Student" },
  { key: "student.dateOfBirth", label: "Date of birth", group: "Student" },
  { key: "student.age", label: "Age", group: "Student" },
  { key: "student.email", label: "Email", group: "Student" },
  { key: "student.phone", label: "Phone", group: "Student" },
  { key: "student.isTeen", label: "Under 18 (for a checkbox)", group: "Student" },
  { key: "permit.number", label: "Permit number", group: "Permit and licence" },
  { key: "permit.issuedAt", label: "Permit issue date", group: "Permit and licence" },
  { key: "permit.expiry", label: "Permit expiry", group: "Permit and licence" },
  { key: "licence.number", label: "Licence number", group: "Permit and licence" },
  { key: "parent.name", label: "Parent name", group: "Parent" },
  { key: "parent.email", label: "Parent email", group: "Parent" },
  { key: "parent.phone", label: "Parent phone", group: "Parent" },
  { key: "instructor.name", label: "Driving instructor", group: "Instructor" },
  { key: "instructor.licenseNumber", label: "Instructor licence number", group: "Instructor" },
  { key: "hours.classroom", label: "Classroom hours attended", group: "Hours" },
  { key: "hours.practice", label: "Driving hours attended", group: "Hours" },
  { key: "hours.observation", label: "Observation hours attended", group: "Hours" },
  { key: "hours.classroomRequired", label: "Classroom hours required", group: "Hours" },
  { key: "hours.practiceRequired", label: "Driving hours required", group: "Hours" },
  { key: "hours.observationRequired", label: "Observation hours required", group: "Hours" },
  { key: "dates.today", label: "Today's date", group: "Dates" },
  { key: "dates.enrolled", label: "Enrollment date", group: "Dates" },
  { key: "dates.classroomCompleted", label: "Last classroom lesson attended", group: "Dates" },
  { key: "dates.drivingCompleted", label: "Last driving lesson attended", group: "Dates" },
  { key: "dates.roadTestEligible", label: "Road test eligible from", group: "Dates" },
  { key: "enrollment.package", label: "Package", group: "Enrollment" },
  { key: "enrollment.reference", label: "Reference", group: "Enrollment" },
  { key: "location.name", label: "Location", group: "School" },
  { key: "location.address", label: "Location address", group: "School" },
  { key: "location.phone", label: "Location phone", group: "School" },
  { key: "school.name", label: "School name", group: "School" },
  { key: "school.phone", label: "School phone", group: "School" },
  { key: "school.email", label: "School email", group: "School" },
];

const KNOWN = new Set(FORM_SOURCES.map((s) => s.key));
export function isValidSource(key: string): boolean {
  return KNOWN.has(key) || key.startsWith("literal:");
}

/** MM/DD/YYYY, how US forms print dates. */
export function usDate(v: string | Date | null | undefined): string {
  if (!v) return "";
  const ymd = v instanceof Date ? v.toISOString().slice(0, 10) : toYmd(v);
  if (!ymd) return String(v);
  const [y, m, d] = ymd.split("-");
  return `${m}/${d}/${y}`;
}

const hrs = (n: number | undefined) => (n == null ? "" : String(Math.round(n * 10) / 10));

/** Every source value for one enrollment, as strings ("" when unknown). */
export async function formValues(tenantId: number, enrollmentId: number, now = new Date()): Promise<Record<string, string> | null> {
  const e = await storage.getEnrollmentById(enrollmentId, tenantId);
  if (!e) return null;
  const [tenant, member, pkg, location, outstanding, sessions, bookingRows, eligibility] = await Promise.all([
    storage.getTenant(tenantId),
    e.userId ? storage.getTenantMemberRoles(tenantId, e.userId).then((ms) => ms.find((m) => m.role === "student")) : Promise.resolve(undefined),
    e.packageId ? storage.getPackage(e.packageId).then((p) => (p?.tenantId === tenantId ? p : undefined)) : Promise.resolve(undefined),
    e.locationId ? storage.getLocation(e.locationId).then((l) => (l?.tenantId === tenantId ? l : undefined)) : Promise.resolve(undefined),
    storage.getOutstandingComponents(e.id, tenantId),
    storage.getScheduleSessions(tenantId, {}),
    storage.getBookings(tenantId, { enrollmentId: e.id }),
    eligibilityFor(tenantId, e.id),
  ]);
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const comp = (t: string) => outstanding.components.find((c) => c.type === t);

  const attended = bookingRows
    .filter((b) => b.status === "ATTENDED")
    .map((b) => ({ b, s: sessionById.get(b.sessionId) }))
    .filter((x) => x.s)
    .sort((a, b) => new Date(a.s!.startAt).getTime() - new Date(b.s!.startAt).getTime());
  const lastOf = (pred: (type: string) => boolean) => [...attended].reverse().find((x) => pred(x.s!.type))?.s;
  const lastClass = lastOf((t) => t === "CLASSROOM");
  const lastDrive = lastOf((t) => t !== "CLASSROOM");
  // The instructor of the latest driving lesson, attended or booked.
  const driving = bookingRows
    .map((b) => sessionById.get(b.sessionId))
    .filter((s) => s && s.type !== "CLASSROOM" && s.instructorId)
    .sort((a, b) => new Date(b!.startAt).getTime() - new Date(a!.startAt).getTime());
  const instructorId = (lastDrive?.instructorId ?? driving[0]?.instructorId) || null;
  const instructor = instructorId ? (await storage.getTenantMemberRoles(tenantId, instructorId)).find((m) => m.role === "instructor") : undefined;
  const instructorUser = instructorId ? await storage.getUser(instructorId) : undefined;

  const dob = e.dateOfBirth || member?.dateOfBirth || null;
  const dobYmd = toYmd(dob);
  const todayYmd = now.toISOString().slice(0, 10);
  let age = "";
  if (dobYmd) {
    const [y, m, d] = dobYmd.split("-").map(Number);
    const [ty, tm, td] = todayYmd.split("-").map(Number);
    age = String(ty - y - (tm < m || (tm === m && td < d) ? 1 : 0));
  }
  const addr = location ? [location.address, location.addressLine2, `${location.city}, ${location.state} ${location.zip}`].filter(Boolean).join(", ") : "";
  const instructorName = [instructor?.firstName ?? instructorUser?.firstName, instructor?.lastName ?? instructorUser?.lastName].filter(Boolean).join(" ");

  return {
    "student.firstName": e.firstName,
    "student.lastName": e.lastName,
    "student.fullName": `${e.firstName} ${e.lastName}`.trim(),
    "student.dateOfBirth": usDate(dob),
    "student.age": age,
    "student.email": e.email,
    "student.phone": e.phone ?? member?.phone ?? "",
    "student.isTeen": age !== "" && Number(age) < 18 ? "true" : "",
    "permit.number": member?.permitNumber ?? "",
    "permit.issuedAt": usDate(member?.permitIssuedAt || e.permitIssuedAt),
    "permit.expiry": usDate(member?.permitExpiry),
    "licence.number": member?.licenseNumber ?? "",
    "parent.name": e.parentName ?? "",
    "parent.email": e.parentEmail ?? "",
    "parent.phone": e.parentPhone ?? "",
    "instructor.name": instructorName,
    "instructor.licenseNumber": instructor?.licenseNumber ?? "",
    "hours.classroom": hrs(comp("IN_CLASS")?.attendedHours),
    "hours.practice": hrs(comp("BTW_PRACTICE")?.attendedHours),
    "hours.observation": hrs(comp("BTW_OBSERVATION")?.attendedHours),
    "hours.classroomRequired": hrs(comp("IN_CLASS")?.requiredHours),
    "hours.practiceRequired": hrs(comp("BTW_PRACTICE")?.requiredHours),
    "hours.observationRequired": hrs(comp("BTW_OBSERVATION")?.requiredHours),
    "dates.today": usDate(todayYmd),
    "dates.enrolled": usDate(e.createdAt ?? null),
    "dates.classroomCompleted": usDate(lastClass?.startAt ?? null),
    "dates.drivingCompleted": usDate(lastDrive?.startAt ?? null),
    "dates.roadTestEligible": eligibility?.eligible ? usDate(todayYmd) : usDate(eligibility?.eligibleFrom ?? null),
    "enrollment.package": pkg?.name ?? "",
    "enrollment.reference": e.reference ?? "",
    "location.name": location?.name ?? "",
    "location.address": addr,
    "location.phone": location?.phone ?? tenant?.phone ?? "",
    "school.name": tenant?.name ?? "",
    "school.phone": tenant?.phone ?? "",
    "school.email": tenant?.email ?? "",
  };
}

export function valueFor(values: Record<string, string>, source: string): string {
  if (source.startsWith("literal:")) return source.slice("literal:".length);
  return values[source] ?? "";
}
