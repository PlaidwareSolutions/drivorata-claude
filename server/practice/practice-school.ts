// PRACTICE-1: one practice school per school.
//
// A practice school is a copy of a real school's setup (settings, locations,
// cars, programs, forms, website content) filled with made-up students in
// every state the office deals with: waiting for approval, cash to confirm,
// a permit to check, a no-show fee, a pair lesson, ready for a road test,
// owing part of a program, and so on. Owners and staff use it to learn and to
// run the test guide without touching real students or money.
//
// Rules:
// - Made-up people use @preview.drivorata.com addresses; email-service never
//   sends to those, so nothing reaches a real inbox.
// - Card keys are copied only when the real school's provider is in sandbox
//   mode. Live keys never reach a practice school; cash is always on.
// - Reset rebuilds everything from the real school as it is now, keeping the
//   practice school's id, address (slug), API keys, payment settings and the
//   staff who belong to it.

import { and, eq, inArray, sql } from "drizzle-orm";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { db } from "../db";
import {
  bookings, creditLedger, enrollments, faqs, formTemplates, locations, packageComponents, packageLocations, packages,
  packageUpsellDependencies, payments, permitSubmissions, promotions, publishedSlots, scheduleOfferings,
  scheduleSessions, studentCharges, tenantAnnouncements, tenantApiKeys, tenantEmailTemplates, tenantMembers,
  tenantPaymentSettings, tenantThemes, tenants, testimonials, users, vehicles, instructorAvailability,
  type Package, type Tenant,
} from "@shared/schema";
import { ensureStudent } from "../lib/students";
import { ensureGuardian, linkGuardian } from "../lib/guardians";
import { permitFiles } from "../permits";

export const DEMO_EMAIL_DOMAIN = "preview.drivorata.com";

export class PracticeError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function isDemoAddress(email: string | null | undefined): boolean {
  return !!email && email.trim().toLowerCase().endsWith(`@${DEMO_EMAIL_DOMAIN}`);
}

/** The practice school made from this school, if any. */
export async function practiceFor(sourceTenantId: number): Promise<Tenant | null> {
  const [t] = await db.select().from(tenants).where(eq(tenants.practiceOfTenantId, sourceTenantId));
  return t ?? null;
}

// Columns that belong to the real school only: its address, domain, billing.
const NOT_COPIED = new Set([
  "id", "name", "slug", "customDomain", "domainVerified", "domainVerificationToken", "lastDomainCheck",
  "portalHostnameId", "portalHostnameStatus", "portalHostnameCheckedAt", "previewMode", "previewEnabledAt",
  "planId", "subscriptionStatus", "billingEmail", "trialEndsAt", "currentPeriodStart", "currentPeriodEnd",
  "stripeCustomerId", "createdAt", "updatedAt", "practiceOfTenantId",
]);

function settingsOf(src: Tenant): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) if (!NOT_COPIED.has(k)) out[k] = v;
  return out;
}

async function freeSlug(base: string): Promise<string> {
  for (let i = 1; i < 50; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const [hit] = await db.select({ id: tenants.id }).from(tenants).where(eq(tenants.slug, slug));
    if (!hit) return slug;
  }
  throw new PracticeError(409, "Couldn't find a free address for the practice school.");
}

/** Make the practice school for a school (or return the one it has). */
export async function createPracticeSchool(sourceTenantId: number, actorUserId: string): Promise<{ tenant: Tenant; created: boolean }> {
  const [src] = await db.select().from(tenants).where(eq(tenants.id, sourceTenantId));
  if (!src) throw new PracticeError(404, "School not found");
  if (src.practiceOfTenantId) throw new PracticeError(400, "This is already a practice school.");
  const existing = await practiceFor(src.id);
  if (existing) return { tenant: existing, created: false };

  const [dst] = await db.insert(tenants).values({
    ...(settingsOf(src) as any),
    name: `${src.name} (practice)`,
    slug: await freeSlug(`${src.slug}-practice`),
    practiceOfTenantId: src.id,
    previewMode: false,
    subscriptionStatus: "active",
  }).returning();
  try {
    await copyStaff(src.id, dst.id);
    await copyPaymentSettings(src.id, dst.id);
    await build(src.id, dst.id, actorUserId);
  } catch (err) {
    await deleteSchool(dst.id);
    throw err;
  }
  console.log(`[practice] created tenant=${dst.id} from=${src.id} actor=${actorUserId}`);
  return { tenant: dst, created: true };
}

/** Start the practice school over from the real school as it is now. */
export async function resetPracticeSchool(practiceTenantId: number, actorUserId: string): Promise<Tenant> {
  const [dst] = await db.select().from(tenants).where(eq(tenants.id, practiceTenantId));
  if (!dst?.practiceOfTenantId) throw new PracticeError(400, "Only a practice school can be reset.");
  const [src] = await db.select().from(tenants).where(eq(tenants.id, dst.practiceOfTenantId));
  if (!src) throw new PracticeError(404, "The school this practice school came from is gone.");

  // What survives a reset.
  const keys = await db.select().from(tenantApiKeys).where(eq(tenantApiKeys.tenantId, dst.id));
  const pay = await db.select().from(tenantPaymentSettings).where(eq(tenantPaymentSettings.tenantId, dst.id));
  const staff = (await db.select({ m: tenantMembers, email: users.email }).from(tenantMembers)
    .leftJoin(users, eq(users.id, tenantMembers.userId))
    .where(and(eq(tenantMembers.tenantId, dst.id), inArray(tenantMembers.role, ["tenant_admin", "office_manager", "instructor"]))))
    .filter((r) => !isDemoAddress(r.email ?? r.m.emailInvited));
  const oldLocations = await db.select().from(locations).where(eq(locations.tenantId, dst.id));

  await deleteSchool(dst.id);
  const [fresh] = await db.insert(tenants).values({
    ...(settingsOf(src) as any),
    id: dst.id,
    name: dst.name,
    slug: dst.slug,
    practiceOfTenantId: src.id,
    previewMode: false,
    subscriptionStatus: "active",
    createdAt: dst.createdAt,
  }).returning();
  if (keys.length) await db.insert(tenantApiKeys).values(keys);
  if (pay.length) await db.insert(tenantPaymentSettings).values(pay);
  else await copyPaymentSettings(src.id, fresh.id);

  // Remember where each kept staff member was limited to, by location name.
  const nameOf = new Map(oldLocations.map((l) => [l.id, l.name]));
  const scopes = staff.map(({ m }) => (Array.isArray(m.locationScope) ? m.locationScope.map((id) => nameOf.get(id)) : null));
  await build(src.id, fresh.id, actorUserId);
  // Their location limits follow the locations by name onto the new copies.
  const idOf = new Map((await db.select().from(locations).where(eq(locations.tenantId, fresh.id))).map((l) => [l.name, l.id]));
  for (let i = 0; i < staff.length; i++) {
    const { id: _id, ...row } = staff[i].m;
    void _id;
    const names = scopes[i];
    const ids = names ? names.map((nm) => (nm ? idOf.get(nm) : undefined)).filter((x): x is number => !!x) : [];
    await db.insert(tenantMembers).values({ ...row, locationScope: (names && ids.length ? ids : "ALL") as any, instructorTypeByLocation: null });
  }
  console.log(`[practice] reset tenant=${fresh.id} from=${src.id} actor=${actorUserId}`);
  return fresh;
}

/** Delete a practice school's rows and the made-up people only it used. */
async function deleteSchool(tenantId: number): Promise<void> {
  const demoUsers = (await db.select({ id: users.id, email: users.email }).from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .where(eq(tenantMembers.tenantId, tenantId)))
    .filter((u) => isDemoAddress(u.email)).map((u) => u.id);
  // Class groups restrict deleting their program, so they go first.
  await db.delete(scheduleOfferings).where(eq(scheduleOfferings.tenantId, tenantId));
  await db.delete(tenants).where(eq(tenants.id, tenantId));
  if (demoUsers.length) {
    const still = await db.select({ userId: tenantMembers.userId }).from(tenantMembers).where(inArray(tenantMembers.userId, demoUsers));
    const busy = new Set(still.map((r) => r.userId));
    const gone = demoUsers.filter((id) => !busy.has(id));
    if (gone.length) await db.delete(users).where(inArray(users.id, gone));
  }
}

async function copyStaff(srcId: number, dstId: number): Promise<void> {
  // Owners and office staff come along so they can switch to the practice
  // school. Instructors don't: lessons there would land in their real My day.
  const rows = await db.select().from(tenantMembers).where(and(
    eq(tenantMembers.tenantId, srcId), inArray(tenantMembers.role, ["tenant_admin", "office_manager"]), eq(tenantMembers.status, "ACTIVE"),
  ));
  for (const { id: _id, createdAt: _c, ...row } of rows) {
    void _id; void _c;
    // Locations are copied later; until then everyone sees all of them.
    await db.insert(tenantMembers).values({ ...row, tenantId: dstId, locationScope: "ALL" as any, instructorTypeByLocation: null });
  }
}

async function copyPaymentSettings(srcId: number, dstId: number): Promise<void> {
  const [p] = await db.select().from(tenantPaymentSettings).where(eq(tenantPaymentSettings.tenantId, srcId));
  const sandboxAuthnet = p?.authnetEnabled && p.authnetMode === "sandbox";
  const sandboxPaypal = p?.paypalEnabled && p.paypalMode === "sandbox";
  const testStripe = p?.stripeEnabled && !!p.stripeSecretKey?.startsWith("sk_test_");
  await db.insert(tenantPaymentSettings).values({
    tenantId: dstId,
    cashEnabled: true,
    serviceFeeBps: p?.serviceFeeBps ?? 0,
    serviceFeeFlatCents: p?.serviceFeeFlatCents ?? 0,
    autoExpireEnabled: p?.autoExpireEnabled ?? true,
    expireAfterHours: p?.expireAfterHours ?? 2,
    cardProvider: sandboxAuthnet ? "AUTHORIZE_NET" : testStripe ? "STRIPE" : p?.cardProvider ?? "STRIPE",
    ...(sandboxAuthnet ? {
      authnetEnabled: true, authnetMode: "sandbox", authnetApiLoginId: p!.authnetApiLoginId,
      authnetTransactionKey: p!.authnetTransactionKey, authnetSignatureKey: p!.authnetSignatureKey,
    } : {}),
    ...(sandboxPaypal ? { paypalEnabled: true, paypalMode: "sandbox", paypalClientId: p!.paypalClientId, paypalClientSecret: p!.paypalClientSecret } : {}),
    ...(testStripe ? { stripeEnabled: true, stripeSecretKey: p!.stripeSecretKey, stripePublishableKey: p!.stripePublishableKey, stripeWebhookSecret: p!.stripeWebhookSecret } : {}),
  } as any);
}

/** Copy the real school's setup, then add the made-up students. Returns old → new location ids. */
async function build(srcId: number, dstId: number, actorUserId: string): Promise<void> {
  await copySetup(srcId, dstId);
  await seedPeople(dstId, actorUserId);
}

const strip = <T extends Record<string, any>>(row: T, ...keys: string[]) => {
  const out: Record<string, any> = { ...row };
  for (const k of ["id", "createdAt", "updatedAt", ...keys]) delete out[k];
  return out;
};

async function copySetup(srcId: number, dstId: number): Promise<void> {
  const loc = new Map<number, number>();
  for (const l of await db.select().from(locations).where(eq(locations.tenantId, srcId))) {
    const [n] = await db.insert(locations).values({ ...strip(l), tenantId: dstId } as any).returning();
    loc.set(l.id, n.id);
  }
  const mapLoc = (id: number | null | undefined) => (id != null ? loc.get(id) ?? null : null);

  for (const v of await db.select().from(vehicles).where(eq(vehicles.tenantId, srcId))) {
    await db.insert(vehicles).values({ ...strip(v), tenantId: dstId, locationId: mapLoc(v.locationId) } as any);
  }

  const pkg = new Map<number, number>();
  for (const p of await db.select().from(packages).where(eq(packages.tenantId, srcId))) {
    const [n] = await db.insert(packages).values({ ...strip(p), tenantId: dstId } as any).returning();
    pkg.set(p.id, n.id);
  }
  const mapPkg = (id: number | null | undefined) => (id != null ? pkg.get(id) ?? null : null);
  const mapPkgs = (ids: number[] | null | undefined) => (ids ?? []).map((id) => pkg.get(id)).filter((x): x is number => !!x);

  for (const c of await db.select().from(packageComponents).where(eq(packageComponents.tenantId, srcId))) {
    if (pkg.has(c.packageId)) await db.insert(packageComponents).values({ ...strip(c), tenantId: dstId, packageId: pkg.get(c.packageId)! } as any);
  }
  for (const pl of await db.select().from(packageLocations).where(eq(packageLocations.tenantId, srcId))) {
    if (pkg.has(pl.packageId) && loc.has(pl.locationId)) {
      await db.insert(packageLocations).values({ ...strip(pl), tenantId: dstId, packageId: pkg.get(pl.packageId)!, locationId: loc.get(pl.locationId)! } as any);
    }
  }
  for (const d of await db.select().from(packageUpsellDependencies).where(eq(packageUpsellDependencies.tenantId, srcId))) {
    if (pkg.has(d.upsellPackageId) && pkg.has(d.parentPackageId)) {
      await db.insert(packageUpsellDependencies).values({ tenantId: dstId, upsellPackageId: pkg.get(d.upsellPackageId)!, parentPackageId: pkg.get(d.parentPackageId)! });
    }
  }
  for (const pr of await db.select().from(promotions).where(eq(promotions.tenantId, srcId))) {
    await db.insert(promotions).values({
      ...strip(pr), tenantId: dstId, locationId: mapLoc(pr.locationId), packageId: mapPkg(pr.packageId),
      appliesToPackageIds: pr.appliesToPackageIds ? mapPkgs(pr.appliesToPackageIds) : null,
    } as any);
  }
  for (const f of await db.select().from(formTemplates).where(eq(formTemplates.tenantId, srcId))) {
    await db.insert(formTemplates).values({ ...strip(f), tenantId: dstId, packageIds: mapPkgs(f.packageIds), createdBy: null } as any);
  }
  const [theme] = await db.select().from(tenantThemes).where(eq(tenantThemes.tenantId, srcId));
  if (theme) await db.insert(tenantThemes).values({ ...strip(theme), tenantId: dstId } as any);
  for (const t of await db.select().from(tenantEmailTemplates).where(eq(tenantEmailTemplates.tenantId, srcId))) {
    await db.insert(tenantEmailTemplates).values({ ...strip(t), tenantId: dstId } as any);
  }
  for (const f of await db.select().from(faqs).where(eq(faqs.tenantId, srcId))) {
    await db.insert(faqs).values({ ...strip(f), tenantId: dstId } as any);
  }
  for (const t of await db.select().from(testimonials).where(eq(testimonials.tenantId, srcId))) {
    await db.insert(testimonials).values({ ...strip(t, "approvedByUserId"), tenantId: dstId, locationId: mapLoc(t.locationId) } as any);
  }
  for (const a of await db.select().from(tenantAnnouncements).where(eq(tenantAnnouncements.tenantId, srcId))) {
    await db.insert(tenantAnnouncements).values({ ...strip(a), tenantId: dstId } as any);
  }
}

// ---------------------------------------------------------------------------
// Made-up people

type Comp = "IN_CLASS" | "BTW_PRACTICE" | "BTW_OBSERVATION" | "ROAD_TEST";

/** A ready-made program for when the real school has none of this kind yet. */
async function ensureProgram(
  dstId: number, have: Array<Package & { comps: Map<string, number> }>,
  want: (p: Package & { comps: Map<string, number> }) => boolean,
  make: { name: string; audience: "TEENS" | "ADULTS"; price: number; comps: Partial<Record<Comp, number>> },
): Promise<Package & { comps: Map<string, number> }> {
  const hit = have.find(want);
  if (hit) return hit;
  const classroom = make.comps.IN_CLASS ?? 0;
  const drive = (make.comps.BTW_PRACTICE ?? 0) + (make.comps.BTW_OBSERVATION ?? 0);
  const [p] = await db.insert(packages).values({
    tenantId: dstId, name: make.name, price: make.price, audience: make.audience, kind: "SIMPLE",
    classroomHoursRequired: classroom, creditClassroom: classroom, driveHoursRequired: drive, creditDrive: drive,
    description: "Made for practice. Real programs are copied from your school.",
  } as any).returning();
  let order = 0;
  for (const [type, hours] of Object.entries(make.comps)) {
    await db.insert(packageComponents).values({ tenantId: dstId, packageId: p.id, type: type as Comp, hours, sortOrder: order++ });
  }
  const row = { ...p, comps: new Map(Object.entries(make.comps) as Array<[string, number]>) };
  have.push(row);
  return row;
}

// A tiny grey JPEG, standing in for a permit photo.
const PERMIT_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
  "base64",
);

async function seedPeople(dstId: number, actorUserId: string): Promise<void> {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, dstId));
  let locs = await db.select().from(locations).where(and(eq(locations.tenantId, dstId), eq(locations.active, true)));
  if (locs.length === 0) {
    const [l] = await db.insert(locations).values({
      tenantId: dstId, name: "Practice location", address: "100 Main St", city: "Plano", state: "TX", zip: "75023",
      timezone: tenant.timezone ?? "America/Chicago",
    } as any).returning();
    locs = [l];
  }
  const L1 = locs[0];
  const tz = L1.timezone || tenant.timezone || "America/Chicago";
  // Wall-clock time at the location, `days` from today.
  const at = (days: number, hhmm: string) => {
    const ymd = formatInTimeZone(new Date(Date.now() + days * 86400000), tz, "yyyy-MM-dd");
    return fromZonedTime(`${ymd}T${hhmm}:00`, tz);
  };
  const ymdAgo = (days: number) => formatInTimeZone(new Date(Date.now() - days * 86400000), tz, "yyyy-MM-dd");
  const dobYearsAgo = (years: number) => ymdAgo(Math.round(years * 365.25));

  // Cars: make sure L1 has two that can be used for everything.
  const cars = await db.select().from(vehicles).where(and(eq(vehicles.tenantId, dstId), eq(vehicles.locationId, L1.id), eq(vehicles.status, "ACTIVE")));
  for (let i = cars.length; i < 2; i++) {
    const [v] = await db.insert(vehicles).values({ tenantId: dstId, locationId: L1.id, name: `Practice car ${i + 1}`, make: "Toyota", model: "Corolla", year: 2024, status: "ACTIVE" } as any).returning();
    cars.push(v);
  }
  const carA = cars[0].id, carB = cars[1].id;

  // Two made-up instructors at the first location, Monday to Saturday 8 to 6.
  const tag = `${dstId}.${Date.now().toString(36)}`;
  const mkUser = async (first: string, last: string, key: string) => {
    const [u] = await db.insert(users).values({ email: `practice.${tag}.${key}@${DEMO_EMAIL_DOMAIN}`, firstName: first, lastName: last }).returning();
    return u;
  };
  const instructors = [await mkUser("Dana", "Reyes", "i1"), await mkUser("Sam", "Okafor", "i2")];
  for (const u of instructors) {
    await db.insert(tenantMembers).values({
      tenantId: dstId, userId: u.id, role: "instructor", status: "ACTIVE", firstName: u.firstName, lastName: u.lastName,
      instructorType: "BOTH", locationScope: [L1.id] as any, profileCompleted: true,
    } as any);
    for (const day of [1, 2, 3, 4, 5, 6]) {
      await db.insert(instructorAvailability).values({ tenantId: dstId, instructorId: u.id, locationId: L1.id, dayOfWeek: day, startTime: "08:00", endTime: "18:00", type: "BOTH" });
    }
  }
  const [iA, iB] = instructors.map((u) => u.id);

  // Programs: use the school's own where they fit, else a ready-made one.
  const pkgs = await db.select().from(packages).where(and(eq(packages.tenantId, dstId), eq(packages.active, true), eq(packages.isAddOn, false)));
  const comps = await db.select().from(packageComponents).where(eq(packageComponents.tenantId, dstId));
  const have = pkgs.map((p) => ({ ...p, comps: new Map(comps.filter((c) => c.packageId === p.id).map((c) => [c.type as string, c.hours ?? 0])) }));
  const teen = await ensureProgram(dstId, have,
    (p) => p.audience !== "ADULTS" && (p.comps.get("IN_CLASS") ?? 0) > 0 && (p.comps.get("BTW_PRACTICE") ?? 0) > 0 && (p.comps.get("BTW_OBSERVATION") ?? 0) > 0,
    { name: "Practice: teen course", audience: "TEENS", price: 41500, comps: { IN_CLASS: 32, BTW_PRACTICE: 7, BTW_OBSERVATION: 7, ROAD_TEST: 1 } });
  const adult = await ensureProgram(dstId, have,
    (p) => p.audience !== "TEENS" && !p.comps.has("IN_CLASS") && (p.comps.get("BTW_PRACTICE") ?? 0) >= 2,
    { name: "Practice: adult lessons", audience: "ADULTS", price: 26500, comps: { BTW_PRACTICE: 4, ROAD_TEST: 1 } });
  const road = await ensureProgram(dstId, have,
    (p) => p.audience !== "TEENS" && p.comps.has("ROAD_TEST") && !p.comps.has("BTW_PRACTICE") && !p.comps.has("IN_CLASS"),
    { name: "Practice: road test only", audience: "ADULTS", price: 9500, comps: { ROAD_TEST: 1 } });
  const priceAt = async (p: Package) => {
    const [pl] = await db.select().from(packageLocations).where(and(eq(packageLocations.packageId, p.id), eq(packageLocations.locationId, L1.id)));
    return pl?.priceOverrideCents ?? p.price;
  };
  const teenPrice = await priceAt(teen), adultPrice = await priceAt(adult), roadPrice = await priceAt(road);
  const teenClass = teen.comps.get("IN_CLASS") ?? 0;
  const teenPractice = teen.comps.get("BTW_PRACTICE") ?? 0;
  const teenObserve = teen.comps.get("BTW_OBSERVATION") ?? 0;

  // A class group for the teen program at the first location: past classes
  // (for attended hours) and the next run.
  const classLen = 4;
  const pastClasses = Math.max(1, Math.ceil(teenClass / classLen));
  const [group] = await db.insert(scheduleOfferings).values({
    tenantId: dstId, packageId: teen.id, locationId: L1.id, instructorId: iA, name: "Practice evening class", capacity: 20,
    startsAt: at(-pastClasses * 2 - 2, "18:00"), endsAt: at(28, "22:00"), status: "PUBLISHED",
  } as any).returning();
  const classSessions: number[] = [];
  for (let i = 0; i < pastClasses; i++) {
    const [s] = await db.insert(scheduleSessions).values({
      tenantId: dstId, locationId: L1.id, instructorId: iA, type: "CLASSROOM", componentType: "IN_CLASS", offeringId: group.id,
      startAt: at(-(pastClasses - i) * 2 - 1, "18:00"), endAt: at(-(pastClasses - i) * 2 - 1, `${18 + classLen}:00`), capacity: 20, status: "COMPLETED",
    } as any).returning();
    classSessions.push(s.id);
  }
  for (const d of [2, 4, 9, 11]) {
    await db.insert(scheduleSessions).values({
      tenantId: dstId, locationId: L1.id, instructorId: iA, type: "CLASSROOM", componentType: "IN_CLASS", offeringId: group.id,
      startAt: at(d, "18:00"), endAt: at(d, "22:00"), capacity: 20, status: "SCHEDULED",
    } as any);
  }

  let n = 0;
  const phone = () => `(972) 555-01${String(10 + n).padStart(2, "0")}`;
  interface Person { first: string; last: string; dob: string; parent?: { name: string; key: string } }
  const enroll = async (who: Person, pkg: Package, price: number, opts: {
    status: string; paid?: number; provider?: "CASH" | "AUTHORIZE_NET"; payStatus?: "COMPLETED" | "PENDING"; daysAgo?: number; permitDaysAgo?: number;
  }) => {
    n++;
    const user = await mkUser(who.first, who.last, `s${n}`);
    const parentEmail = who.parent ? `practice.${tag}.${who.parent.key}@${DEMO_EMAIL_DOMAIN}` : null;
    const studentId = await ensureStudent(dstId, { firstName: who.first, lastName: who.last, email: user.email!, userId: user.id, dateOfBirth: who.dob, phone: phone() } as any);
    await db.insert(tenantMembers).values({ tenantId: dstId, userId: user.id, role: "student", status: "ACTIVE", firstName: who.first, lastName: who.last, dateOfBirth: who.dob, locationScope: [L1.id] as any, permitIssuedAt: opts.permitDaysAgo != null ? ymdAgo(opts.permitDaysAgo) : null } as any);
    const created = new Date(Date.now() - (opts.daysAgo ?? 10) * 86400000);
    const [e] = await db.insert(enrollments).values({
      tenantId: dstId, userId: user.id, studentId, packageId: pkg.id, locationId: L1.id,
      firstName: who.first, lastName: who.last, email: user.email!, phone: phone(), dateOfBirth: who.dob,
      parentName: who.parent?.name ?? null, parentEmail, parentPhone: who.parent ? "(972) 555-0199" : null,
      status: opts.status as any, amountPaid: opts.paid ?? price, priceSnapshotCents: price,
      packageSnapshotJson: { name: pkg.name, classroomHoursRequired: pkg.classroomHoursRequired, driveHoursRequired: pkg.driveHoursRequired },
      reference: `PR${dstId}${String(n).padStart(3, "0")}`, createdAt: created, activatedAt: created,
      approvedAt: ["confirmed", "in_progress", "completed", "active"].includes(opts.status) ? created : null,
    } as any).returning();
    if (opts.paid !== 0) {
      await db.insert(payments).values({
        tenantId: dstId, enrollmentId: e.id, provider: opts.provider ?? "CASH", status: opts.payStatus ?? "COMPLETED",
        amountCents: opts.paid ?? price, providerOrderId: `PRACTICE-${e.id}`, reference: `PRP${e.id}`,
        completedAt: (opts.payStatus ?? "COMPLETED") === "COMPLETED" ? created : null, createdAt: created,
      } as any);
    }
    // Hours come from the credit ledger (MOD-4), as for a real school: granted
    // once the program is paid for, used up by each booking below.
    if (opts.status !== "pending_payment") {
      const grants = [
        { type: "CLASSROOM" as const, delta: pkg.classroomHoursRequired || pkg.creditClassroom || 0 },
        { type: "DRIVE" as const, delta: pkg.driveHoursRequired || pkg.creditDrive || 0 },
      ].filter((g) => g.delta > 0);
      if (grants.length) {
        await db.insert(creditLedger).values(grants.map((g) => ({ tenantId: dstId, enrollmentId: e.id, type: g.type, delta: g.delta, reason: "PACKAGE_GRANT" as const, note: "Practice school" })));
      }
    }
    if (who.parent) {
      const g = await ensureGuardian(dstId, { name: who.parent.name, email: parentEmail!, phone: "(972) 555-0199" });
      if (g) await linkGuardian(studentId, g);
    }
    return e;
  };
  const book = async (enrollmentId: number, sessionId: number, status: "BOOKED" | "ATTENDED" | "NO_SHOW", componentType: Comp, hours: number, extra: Record<string, unknown> = {}) => {
    const [b] = await db.insert(bookings).values({
      tenantId: dstId, enrollmentId, sessionId, status, componentType, creditType: componentType === "IN_CLASS" ? "CLASSROOM" : "DRIVE", creditAmount: hours, ...extra,
    } as any).returning();
    await db.update(scheduleSessions).set({ bookedCount: sql`${scheduleSessions.bookedCount} + 1` }).where(eq(scheduleSessions.id, sessionId));
    if (hours > 0 && componentType !== "ROAD_TEST") {
      await db.insert(creditLedger).values({
        tenantId: dstId, enrollmentId, type: componentType === "IN_CLASS" ? "CLASSROOM" : "DRIVE", delta: -hours, reason: "SESSION_CONSUME", refId: `booking-${b.id}`,
      });
    }
    return b;
  };
  const lesson = async (type: "BTW_PRACTICE" | "BTW_OBSERVATION" | "BTW_PAIR" | "ROAD_TEST", days: number, start: string, hours: number, instructorId: string, car: number) => {
    const endH = String(Number(start.slice(0, 2)) + hours).padStart(2, "0");
    const [s] = await db.insert(scheduleSessions).values({
      tenantId: dstId, locationId: L1.id, instructorId, vehicleId: car, type, componentType: type === "BTW_PAIR" ? null : type,
      startAt: at(days, start), endAt: at(days, `${endH}:${start.slice(3)}`), capacity: type === "BTW_PAIR" ? 2 : 1,
      status: days < 0 ? "COMPLETED" : "SCHEDULED",
    } as any).returning();
    return s.id;
  };
  const attendClasses = async (enrollmentId: number) => {
    for (const sid of classSessions) await book(enrollmentId, sid, "ATTENDED", "IN_CLASS", classLen);
  };
  const p = (first: string, last: string, years: number, parent?: Person["parent"]): Person => ({ first, last, dob: dobYearsAgo(years), parent });

  // 1. Paid online, waiting for the office's approval.
  await enroll(p("Maya", "Lopez", 15.4, { name: "Ana Lopez", key: "g1" }), teen, teenPrice, { status: "awaiting_approval", provider: "AUTHORIZE_NET", daysAgo: 1 });

  // 2. Walk-in who will pay cash: waiting for the office to confirm the cash.
  await enroll(p("Ethan", "Brooks", 15.8, { name: "Lisa Brooks", key: "g2" }), teen, teenPrice, { status: "pending_payment", payStatus: "PENDING", daysAgo: 0 });

  // 3. Classroom done; sent a permit photo the office hasn't checked.
  const e3 = await enroll(p("Noah", "Kim", 15.6, { name: "Grace Kim", key: "g3" }), teen, teenPrice, { status: "in_progress", daysAgo: 40 });
  await attendClasses(e3.id);
  if (permitFiles.configured()) {
    try {
      const fileKey = await permitFiles.put(PERMIT_JPEG, "image/jpeg");
      await db.insert(permitSubmissions).values({ tenantId: dstId, enrollmentId: e3.id, sentByEmail: e3.parentEmail ?? e3.email, issuedAt: ymdAgo(3), fileKey, contentType: "image/jpeg" });
    } catch (err) {
      console.warn("[practice] permit photo not stored:", (err as Error).message);
    }
  }

  // 4 and 5. Siblings with one parent, booked together in a pair lesson tomorrow.
  const sibParent = { name: "Karen Patel", key: "g4" };
  const e4 = await enroll(p("Aria", "Patel", 16.2, sibParent), teen, teenPrice, { status: "in_progress", daysAgo: 60, permitDaysAgo: 90 });
  const e5 = await enroll(p("Rohan", "Patel", 15.9, sibParent), teen, teenPrice, { status: "in_progress", daysAgo: 60, permitDaysAgo: 80 });
  await attendClasses(e4.id);
  await attendClasses(e5.id);
  const pairMin = tenant.pairLessonMinutes ?? 120;
  const pair = await lesson("BTW_PAIR", 1, "09:00", Math.max(1, Math.round(pairMin / 60)), iA, carA);
  await book(e4.id, pair, "BOOKED", "BTW_PRACTICE", 0, { componentType: null, creditAmount: null, practiceMinutes: pairMin / 2, observationMinutes: pairMin / 2 });
  await book(e5.id, pair, "BOOKED", "BTW_PRACTICE", 0, { componentType: null, creditAmount: null, practiceMinutes: pairMin / 2, observationMinutes: pairMin / 2 });
  // Aria also had a lesson last week, with a note.
  const ariaPast = await lesson("BTW_PRACTICE", -6, "10:00", 1, iB, carB);
  await book(e4.id, ariaPast, "ATTENDED", "BTW_PRACTICE", 1, { instructorNote: "Smooth stops. Next time: lane changes on Preston Rd." });

  // 6. Missed yesterday's lesson; the no-show fee waits for the office.
  const e6 = await enroll(p("Liam", "Nguyen", 16.4, { name: "Tran Nguyen", key: "g5" }), teen, teenPrice, { status: "in_progress", daysAgo: 70, permitDaysAgo: 120 });
  await attendClasses(e6.id);
  const missed = await lesson("BTW_PRACTICE", -1, "15:00", 1, iB, carB);
  const nb = await book(e6.id, missed, "NO_SHOW", "BTW_PRACTICE", 1);
  await db.insert(studentCharges).values({
    tenantId: dstId, enrollmentId: e6.id, bookingId: nb.id, type: "NO_SHOW", amountCents: tenant.noShowFeeCents || 3500,
    status: "OWED", description: "No-show", createdBy: actorUserId,
  } as any);

  // 7. Every hour done, permit held long enough, nothing owed: ready for a road test.
  const e7 = await enroll(p("Sofia", "Garcia", 16.8, { name: "Elena Garcia", key: "g6" }), teen, teenPrice, { status: "in_progress", daysAgo: 220, permitDaysAgo: 200 });
  await attendClasses(e7.id);
  let day = -40;
  for (const [type, hours] of [["BTW_PRACTICE", teenPractice], ["BTW_OBSERVATION", teenObserve]] as const) {
    for (let left = hours; left > 0; left -= 1) {
      const sid = await lesson(type, day, "08:00", 1, iA, carA);
      await book(e7.id, sid, "ATTENDED", type, 1);
      day += 2;
    }
  }

  // 8. Adult with hours left and nothing booked.
  await enroll(p("Marcus", "Hill", 34), adult, adultPrice, { status: "confirmed", daysAgo: 5 });

  // 9. Adult who paid part of the price; the rest is owed.
  const part = Math.max(1000, Math.round(adultPrice / 2 / 100) * 100);
  const e9 = await enroll(p("Jasmine", "Ward", 27), adult, adultPrice, { status: "in_progress", daysAgo: 12, paid: part });
  // Today's lesson, for the instructor's My day and the office's Today.
  const today = await lesson("BTW_PRACTICE", 0, "16:00", 1, iB, carB);
  await book(e9.id, today, "BOOKED", "BTW_PRACTICE", 1);

  // 10. Road test only, booked next week.
  const e10 = await enroll(p("Daniel", "Cruz", 41), road, roadPrice, { status: "confirmed", daysAgo: 8 });
  const rt = await lesson("ROAD_TEST", 6, "11:00", 1, iA, carA);
  await book(e10.id, rt, "BOOKED", "ROAD_TEST", 1);

  // Open times families can book: practice lessons for the next two weeks, mornings.
  const slotDays = Array.from({ length: 14 }, (_, i) => i + 2);
  for (const d of slotDays) {
    const wd = Number(formatInTimeZone(at(d, "12:00"), tz, "i")) % 7; // ISO weekday, Sunday = 0
    if (wd === 0) continue;
    for (const [instr, start] of [[iA, "13:00"], [iB, "10:00"], [iB, "11:00"]] as const) {
      await db.insert(publishedSlots).values({
        tenantId: dstId, locationId: L1.id, instructorId: instr, componentType: "BTW_PRACTICE",
        startAt: at(d, start), endAt: at(d, `${String(Number(start.slice(0, 2)) + 1).padStart(2, "0")}:00`), createdBy: actorUserId,
      });
    }
  }
}
