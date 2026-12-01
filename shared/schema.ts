import { sql, relations } from "drizzle-orm";
import {
  pgTable,
  text,
  varchar,
  timestamp,
  boolean,
  integer,
  jsonb,
  index,
  uniqueIndex,
  pgEnum,
  serial,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const sessions = pgTable(
  "sessions",
  {
    sid: varchar("sid").primaryKey(),
    sess: jsonb("sess").notNull(),
    expire: timestamp("expire").notNull(),
  },
  (table) => [index("IDX_session_expire").on(table.expire)]
);

export const users = pgTable("users", {
  id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
  email: varchar("email").unique(),
  passwordHash: varchar("password_hash"),
  firstName: varchar("first_name"),
  lastName: varchar("last_name"),
  profileImageUrl: varchar("profile_image_url"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type UpsertUser = typeof users.$inferInsert;
export type User = typeof users.$inferSelect;

export const roleEnum = pgEnum("user_role", [
  "platform_admin",
  "platform_support",
  "tenant_admin",
  "office_manager",
  "instructor",
  "student",
  "parent",
]);

export const platformRoleEnum = pgEnum("platform_role", [
  "admin",
  "support",
]);

export const platformMembers = pgTable(
  "platform_members",
  {
    id: serial("id").primaryKey(),
    userId: varchar("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: platformRoleEnum("role").notNull().default("support"),
    active: boolean("active").default(true),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("platform_member_user_unique").on(table.userId),
  ]
);

export const insertPlatformMemberSchema = createInsertSchema(platformMembers).omit({
  id: true,
  createdAt: true,
});
export type InsertPlatformMember = z.infer<typeof insertPlatformMemberSchema>;
export type PlatformMember = typeof platformMembers.$inferSelect;

export const platformPlans = pgTable("platform_plans", {
  id: serial("id").primaryKey(),
  name: varchar("name").notNull(),
  slug: varchar("slug").notNull().unique(),
  monthlyPriceCents: integer("monthly_price_cents").notNull(),
  annualPriceCents: integer("annual_price_cents"),
  features: text("features").array().notNull().default(sql`'{}'::text[]`),
  maxLocations: integer("max_locations"),
  maxStudents: integer("max_students"),
  maxInstructors: integer("max_instructors"),
  active: boolean("active").default(true),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPlatformPlanSchema = createInsertSchema(platformPlans).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertPlatformPlan = z.infer<typeof insertPlatformPlanSchema>;
export type PlatformPlan = typeof platformPlans.$inferSelect;

/** STU-2: a school's rewording of a journey step (or hiding it). */
export interface JourneyStepText { label?: string; action?: string; hidden?: boolean }
export type JourneyAudience = "TEEN" | "ADULT";
export type JourneyConfig = Partial<Record<JourneyAudience, Record<string, JourneyStepText>>>;
export interface JourneyOverride { done: boolean; note: string; by: string; at: string }

/** STU-3: road test eligibility rules a school can change. */
export interface RoadTestRules {
  /** Refuse road test bookings for students who aren't eligible. */
  enforce: boolean;
  /** Every classroom, practice and observation hour in the package attended. */
  requireHours: boolean;
  minAge: number;
  /** Days a student under 18 must have held the learner permit. */
  permitDaysUnder18: number;
  /** Same, for 18 and over (0 = none). */
  permitDaysAdult: number;
  /** Unpaid fees block the road test. */
  blockOnOwed: boolean;
}

export const tenants = pgTable("tenants", {
  id: serial("id").primaryKey(),
  name: varchar("name").notNull(),
  slug: varchar("slug").notNull().unique(),
  customDomain: varchar("custom_domain").unique(),
  domainVerified: boolean("domain_verified").default(false),
  domainVerificationToken: varchar("domain_verification_token"),
  lastDomainCheck: timestamp("last_domain_check"),
  // Cloudflare for SaaS custom hostname for the staff portal (portal.<customDomain>)
  portalHostnameId: varchar("portal_hostname_id"),
  portalHostnameStatus: varchar("portal_hostname_status"),
  portalHostnameCheckedAt: timestamp("portal_hostname_checked_at"),
  logoUrl: varchar("logo_url"),
  phone: varchar("phone"),
  email: varchar("email"),
  timezone: varchar("timezone").default("America/Chicago"),
  cancellationWindowHours: integer("cancellation_window_hours").default(24),
  // FIX-2: when true, availability and time off an instructor enters
  // themselves wait for an admin's approval before they count.
  instructorChangesNeedApproval: boolean("instructor_changes_need_approval").notNull().default(false),
  // FIX-6: when true, a paid enrollment waits in "awaiting_approval" (credits
  // granted, booking blocked) until an admin approves it.
  requireEnrollmentApproval: boolean("require_enrollment_approval").notNull().default(false),
  // SCH-3: length of a paired teen lesson; each teen drives half and observes half.
  pairLessonMinutes: integer("pair_lesson_minutes").notNull().default(120),
  // SCH-4: limits on students booking published slots themselves.
  studentBookAheadDays: integer("student_book_ahead_days").notNull().default(14),
  studentMinNoticeHours: integer("student_min_notice_hours").notNull().default(24),
  studentMaxFutureBookings: integer("student_max_future_bookings").notNull().default(3),
  // FEE-1: fees in cents (0 = no fee). The late window falls back to
  // cancellationWindowHours when null.
  noShowFeeCents: integer("no_show_fee_cents").notNull().default(0),
  lateChangeFeeCents: integer("late_change_fee_cents").notNull().default(0),
  lateChangeWindowHours: integer("late_change_window_hours"),
  // When false, a no-show gets its lesson hours back (the fee still applies).
  noShowForfeitsHours: boolean("no_show_forfeits_hours").notNull().default(true),
  // When true, owed charges block new bookings until paid or waived.
  feesBlockBooking: boolean("fees_block_booking").notNull().default(true),
  // STU-3: road test eligibility rules; null = Texas defaults (server/lib/road-test.ts).
  roadTestRules: jsonb("road_test_rules").$type<Partial<RoadTestRules>>(),
  // STU-2: the school's wording for journey steps, and whether finishing a step emails the student.
  journeyConfig: jsonb("journey_config").$type<JourneyConfig>(),
  journeyEmails: boolean("journey_emails").notNull().default(false),
  staleCreditReminderEnabled: boolean("stale_credit_reminder_enabled").default(false),
  staleCreditReminderDays: integer("stale_credit_reminder_days").default(30),
  showPendingInterest: boolean("show_pending_interest").default(false),
  cartReminderEnabled: boolean("cart_reminder_enabled").default(false),
  cartReminderHoursStage1: integer("cart_reminder_hours_stage1").default(1),
  cartReminderHoursStage2: integer("cart_reminder_hours_stage2").default(24),
  adminEnrollmentNotificationsEnabled: boolean("admin_enrollment_notifications_enabled").default(true),
  // Extra inboxes for owner enrollment notifications, on top of the school's
  // admins and office managers (e.g. the owner's personal address).
  enrollmentNotificationEmails: text("enrollment_notification_emails").array(),
  // Email the owner when a card checkout is started but never paid.
  abandonedCheckoutNotificationsEnabled: boolean("abandoned_checkout_notifications_enabled").default(true),
  active: boolean("active").default(true),
  // A6: Simple mode hides advanced menu items (Promotions, Forms, Domain, Theme)
  // until the owner turns on "Show every feature". New schools start simple.
  simpleMode: boolean("simple_mode").notNull().default(true),
  websiteEnabled: boolean("website_enabled").default(true),
  previewMode: boolean("preview_mode").default(false),
  previewEnabledAt: timestamp("preview_enabled_at"),
  // PRACTICE-1: set on a school's practice copy; points at the real school.
  // One practice school per school; it goes when the real school goes.
  practiceOfTenantId: integer("practice_of_tenant_id")
    .unique()
    .references((): AnyPgColumn => tenants.id, { onDelete: "cascade" }),
  planId: integer("plan_id"),
  subscriptionStatus: varchar("subscription_status").default("trialing"),
  billingEmail: varchar("billing_email"),
  trialEndsAt: timestamp("trial_ends_at"),
  currentPeriodStart: timestamp("current_period_start"),
  currentPeriodEnd: timestamp("current_period_end"),
  stripeCustomerId: varchar("stripe_customer_id"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTenantSchema = createInsertSchema(tenants, {
  roadTestRules: z.object({
    enforce: z.boolean(), requireHours: z.boolean(), blockOnOwed: z.boolean(),
    minAge: z.number().int(), permitDaysUnder18: z.number().int(), permitDaysAdult: z.number().int(),
  }).partial().nullable().optional(),
  journeyConfig: z.record(z.enum(["TEEN", "ADULT"]), z.record(z.string(), z.object({
    label: z.string().max(80).optional(), action: z.string().max(200).optional(), hidden: z.boolean().optional(),
  }))).nullable().optional(),
}).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertTenant = z.infer<typeof insertTenantSchema>;
export type Tenant = typeof tenants.$inferSelect;

export const tenantInvoices = pgTable("tenant_invoices", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull(),
  planId: integer("plan_id"),
  amountCents: integer("amount_cents").notNull(),
  status: varchar("status").notNull().default("pending"),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  dueDate: timestamp("due_date").notNull(),
  paidAt: timestamp("paid_at"),
  stripeInvoiceId: varchar("stripe_invoice_id"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTenantInvoiceSchema = createInsertSchema(tenantInvoices).omit({ id: true, createdAt: true });
export type InsertTenantInvoice = z.infer<typeof insertTenantInvoiceSchema>;
export type TenantInvoice = typeof tenantInvoices.$inferSelect;

export const tenantThemes = pgTable("tenant_themes", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  primaryColor: varchar("primary_color").default("#2563eb"),
  secondaryColor: varchar("secondary_color").default("#64748b"),
  accentColor: varchar("accent_color").default("#f59e0b"),
  backgroundColor: varchar("background_color").default("#ffffff"),
  textColor: varchar("text_color").default("#1e293b"),
  fontFamily: varchar("font_family").default("Inter"),
  headingFont: varchar("heading_font").default("Inter"),
  borderRadius: varchar("border_radius").default("8px"),
  customCss: text("custom_css"),
});

export const insertTenantThemeSchema = createInsertSchema(tenantThemes).omit({
  id: true,
});
export type InsertTenantTheme = z.infer<typeof insertTenantThemeSchema>;
export type TenantTheme = typeof tenantThemes.$inferSelect;

export const memberStatusEnum = pgEnum("member_status", [
  "INVITED",
  "ACTIVE",
  "DISABLED",
]);

export const instructorTypeEnum = pgEnum("instructor_type", [
  "CLASSROOM",
  "DRIVE",
  "BOTH",
]);

export const tenantMembers = pgTable(
  "tenant_members",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: varchar("user_id")
      .references(() => users.id, { onDelete: "set null" }),
    emailInvited: varchar("email_invited"),
    role: roleEnum("role").notNull().default("student"),
    status: memberStatusEnum("status").notNull().default("ACTIVE"),
    locationScope: jsonb("location_scope").$type<number[] | "ALL">().default(sql`'"ALL"'::jsonb`),
    firstName: varchar("first_name"),
    lastName: varchar("last_name"),
    phone: varchar("phone"),
    dateOfBirth: varchar("date_of_birth"),
    emergencyContactName: varchar("emergency_contact_name"),
    emergencyContactPhone: varchar("emergency_contact_phone"),
    instructorType: instructorTypeEnum("instructor_type"),
    instructorTypeByLocation: jsonb("instructor_type_by_location").$type<Record<string, "CLASSROOM" | "DRIVE" | "BOTH">>(),
    licenseNumber: varchar("license_number"),
    licenseExpiry: varchar("license_expiry"),
    permitNumber: varchar("permit_number"),
    permitExpiry: varchar("permit_expiry"),
    // STU-3: learner permit issue date (YYYY-MM-DD).
    permitIssuedAt: varchar("permit_issued_at", { length: 10 }),
    profileCompleted: boolean("profile_completed").default(false),
    invitedByUserId: varchar("invited_by_user_id"),
    invitedAt: timestamp("invited_at"),
    joinedAt: timestamp("joined_at"),
    disabledAt: timestamp("disabled_at"),
    active: boolean("active").default(true),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("tenant_member_role_unique").on(table.tenantId, table.userId, table.role),
  ]
);

export const insertTenantMemberSchema = createInsertSchema(tenantMembers).omit({
  id: true,
  createdAt: true,
});
export type InsertTenantMember = z.infer<typeof insertTenantMemberSchema>;
export type TenantMember = typeof tenantMembers.$inferSelect;

export const auditEvents = pgTable("audit_events", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  actorUserId: varchar("actor_user_id").notNull(),
  action: varchar("action").notNull(),
  targetType: varchar("target_type").notNull(),
  targetId: integer("target_id"),
  details: jsonb("details"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAuditEventSchema = createInsertSchema(auditEvents).omit({
  id: true,
  createdAt: true,
});
export type InsertAuditEvent = z.infer<typeof insertAuditEventSchema>;
export type AuditEvent = typeof auditEvents.$inferSelect;

export const serviceAreaTypeEnum = pgEnum("service_area_type", [
  "RADIUS",
  "ZIP_LIST",
  "POLYGON",
]);

export const locations = pgTable("locations", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name").notNull(),
  address: varchar("address").notNull(),
  addressLine2: varchar("address_line2"),
  city: varchar("city").notNull(),
  state: varchar("state").notNull().default("TX"),
  zip: varchar("zip").notNull(),
  countryCode: varchar("country_code").notNull().default("US"),
  timezone: varchar("timezone").notNull().default("America/Chicago"),
  phone: varchar("phone"),
  email: varchar("email"),
  latitude: varchar("latitude"),
  longitude: varchar("longitude"),
  serviceAreaType: serviceAreaTypeEnum("service_area_type"),
  serviceAreaValue: text("service_area_value"),
  active: boolean("active").default(true),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertLocationSchema = createInsertSchema(locations).omit({
  id: true,
  createdAt: true,
});
export type InsertLocation = z.infer<typeof insertLocationSchema>;
export type Location = typeof locations.$inferSelect;


export const packageLocationScopeEnum = pgEnum("package_location_scope", [
  "ALL_LOCATIONS",
  "SPECIFIC_LOCATIONS",
]);

export const packageKindEnum = pgEnum("package_kind", [
  "COHORT_BASED",
  "SIMPLE",
]);

export const packageAudienceEnum = pgEnum("package_audience", [
  "TEENS",
  "ADULTS",
  "BOTH",
]);

// PRIMARY = headline/featured package surfaced at the top of the storefront
// list. AUXILIARY = supporting/add-on style package sorted to the bottom.
// Pure marketing/display knob — independent of pricing, audience, kind, etc.
export const packageTierEnum = pgEnum("package_tier", [
  "PRIMARY",
  "AUXILIARY",
]);

export const languageEnum = pgEnum("language", ["ENGLISH", "SPANISH"]);

export const packages = pgTable("packages", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name").notNull(),
  description: text("description"),
  price: integer("price").notNull(),
  classroomHoursRequired: integer("classroom_hours_required").default(0),
  driveHoursRequired: integer("drive_hours_required").default(0),
  requiresPermit: boolean("requires_permit").default(false),
  ageMin: integer("age_min"),
  ageMax: integer("age_max"),
  creditClassroom: integer("credit_classroom").default(0),
  creditDrive: integer("credit_drive").default(0),
  // SCH-1: usual driving lesson length for this package (null = 60 minutes).
  lessonDurationMinutes: integer("lesson_duration_minutes"),
  features: text("features").array(),
  active: boolean("active").default(true),
  isAddOn: boolean("is_add_on").default(false),
  // SIMPLE = no cohort/offering pick required (one-off services like Road
  // Test, School Car, etc.). COHORT_BASED = legacy behavior, requires picking
  // a schedule offering at add-to-cart time. Defaults to COHORT_BASED so
  // existing rows keep their semantics until the backfill runs.
  kind: packageKindEnum("kind").default("COHORT_BASED").notNull(),
  // Independent of kind: whether the package can be purchased on its own
  // (appears in the storefront packages list and accepts single-package
  // checkout) and/or offered as an upsell inside the cart upsells section.
  // Both true is allowed — e.g. a Road Test sold standalone AND offered as
  // an upsell to Teen Drivers Ed.
  sellableStandalone: boolean("sellable_standalone").default(true).notNull(),
  availableAsUpsell: boolean("available_as_upsell").default(false).notNull(),
  // Intended audience for marketing/admin tagging. TEENS / ADULTS / BOTH.
  // Independent of `ageMin`/`ageMax` (those remain the source of truth for
  // hard age gating). Defaults to BOTH so legacy rows are unaffected.
  audience: packageAudienceEnum("audience").default("BOTH").notNull(),
  // Marketing tier used to sort/group packages on the storefront. PRIMARY
  // packages render at the top of the list, AUXILIARY at the bottom. Default
  // PRIMARY so existing rows behave unchanged.
  tier: packageTierEnum("tier").default("PRIMARY").notNull(),
  // Primary language of instruction for marketing/admin display. Defaults to
  // ENGLISH for back-compat. Independent of any locale-aware UI.
  language: languageEnum("language").default("ENGLISH").notNull(),
  // Optional hero/listing image for the package (URL in object storage).
  imageUrl: varchar("image_url"),
  locationScopeMode: packageLocationScopeEnum("location_scope_mode").default("ALL_LOCATIONS").notNull(),
  sortOrder: integer("sort_order").default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

// When `availableAsUpsell` is true and at least one row exists here for the
// upsell, the upsell is only surfaced in the cart upsells list when the cart
// already contains one of the listed parent packages. With zero dependency
// rows the upsell is shown for any cart (legacy add-on behavior).
export const packageUpsellDependencies = pgTable(
  "package_upsell_dependencies",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    upsellPackageId: integer("upsell_package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    parentPackageId: integer("parent_package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("package_upsell_dep_pair_unique").on(table.upsellPackageId, table.parentPackageId),
    index("package_upsell_dep_tenant").on(table.tenantId),
    index("package_upsell_dep_parent").on(table.parentPackageId),
  ],
);

export const insertPackageUpsellDependencySchema = createInsertSchema(packageUpsellDependencies).omit({
  id: true,
  createdAt: true,
});
export type InsertPackageUpsellDependency = z.infer<typeof insertPackageUpsellDependencySchema>;
export type PackageUpsellDependency = typeof packageUpsellDependencies.$inferSelect;

// Public/admin API representation of a package — adds derived fields that
// don't live on the table itself: the upsell dependency parent ids and a
// `requiresCohortSelection` convenience flag mirroring `kind === COHORT_BASED`.
export type PackageWithDependencies = typeof packages.$inferSelect & {
  upsellParentPackageIds: number[];
  requiresCohortSelection: boolean;
};

// Channel hint surfaced on public package responses. Derived purely from the
// `sellableStandalone` / `availableAsUpsell` flags on the package row — those
// booleans remain the source of truth; `channels` is just a convenience
// projection so headless integrators can render the right UI without
// reasoning about the two flags. Mapping:
//   sellableStandalone=true  → adds "catalog"
//   availableAsUpsell=true   → adds "upsell"
// Both off returns []; both on returns ["catalog", "upsell"].
export type PackageChannel = "catalog" | "upsell";

export function derivePackageChannels(pkg: {
  sellableStandalone?: boolean | null;
  availableAsUpsell?: boolean | null;
}): PackageChannel[] {
  const channels: PackageChannel[] = [];
  if (pkg.sellableStandalone) channels.push("catalog");
  if (pkg.availableAsUpsell) channels.push("upsell");
  return channels;
}

export const insertPackageSchema = createInsertSchema(packages).omit({
  id: true,
  createdAt: true,
});
export type InsertPackage = z.infer<typeof insertPackageSchema>;
export type Package = typeof packages.$inferSelect;

export const packageLocations = pgTable(
  "package_locations",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    locationId: integer("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    priceOverrideCents: integer("price_override_cents"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("package_locations_pkg_loc_unique").on(table.packageId, table.locationId),
    index("package_locations_tenant").on(table.tenantId),
  ]
);

export const insertPackageLocationSchema = createInsertSchema(packageLocations).omit({
  id: true,
  createdAt: true,
});
export type InsertPackageLocation = z.infer<typeof insertPackageLocationSchema>;
export type PackageLocation = typeof packageLocations.$inferSelect;

export const componentTypeEnum = pgEnum("package_component_type", [
  "ONLINE_PERMIT",
  "IN_CLASS",
  "BTW_OBSERVATION",
  "BTW_PRACTICE",
  "ROAD_TEST",
  "STUDY_GUIDE",
]);

export const packageComponents = pgTable(
  "package_components",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    type: componentTypeEnum("type").notNull(),
    label: varchar("label"),
    hours: integer("hours").default(0),
    quantity: integer("quantity").default(1),
    sortOrder: integer("sort_order").default(0),
    settings: jsonb("settings").default({}),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("package_component_pkg").on(table.packageId),
  ]
);

export const insertPackageComponentSchema = createInsertSchema(packageComponents).omit({
  id: true,
  createdAt: true,
});
export type InsertPackageComponent = z.infer<typeof insertPackageComponentSchema>;
export type PackageComponent = typeof packageComponents.$inferSelect;

export const enrollmentStatusEnum = pgEnum("enrollment_status", [
  "pending",
  "confirmed",
  "in_progress",
  "completed",
  "cancelled",
  "pending_payment",
  "active",
  "expired",
  "refunded",
  // FIX-6: paid, credits granted, waiting for the office to approve.
  "awaiting_approval",
]);

// MOD-3: where the student is in the course, kept apart from what they paid.
// Both are derived from `status` by the enrollments_derive_state trigger
// (migrations/0020_enrollment_stage.sql) on every insert and status update,
// so no write path can let them drift. See shared/enrollment-state.ts.
export const enrollmentStageEnum = pgEnum("enrollment_stage", [
  "applied",
  "approved",
  "in_progress",
  "completed",
  "cancelled",
]);
export const enrollmentPaymentStateEnum = pgEnum("enrollment_payment_state", [
  "unpaid",
  "partly_paid",
  "paid",
  "refunded",
  "expired",
]);

/** SCH-2: days (0 = Sunday) and an "HH:MM" earliest start / latest end, in location time. */
export interface SchedulingPreferences {
  daysOfWeek?: number[];
  earliest?: string;
  latest?: string;
}

/**
 * MOD-1: one record per student per school, with or without a login.
 * Every enrollment points to one. Contact fields on the enrollment stay as
 * the snapshot taken at purchase; screens read the student.
 */
export const students = pgTable(
  "students",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
    firstName: varchar("first_name").notNull(),
    lastName: varchar("last_name").notNull(),
    // Lower-cased; one student per (school, email).
    email: varchar("email"),
    phone: varchar("phone"),
    dateOfBirth: varchar("date_of_birth"),
    permitIssuedAt: varchar("permit_issued_at", { length: 10 }),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("student_tenant_email_unique").on(table.tenantId, table.email),
    index("student_tenant_user").on(table.tenantId, table.userId),
  ]
);

export type Student = typeof students.$inferSelect;
export type InsertStudent = typeof students.$inferInsert;

// MOD-2: a parent or guardian, one per (school, email), linked to the
// students they look after. A guardian with an account signs in with the
// `parent` role.
export const guardians = pgTable(
  "guardians",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
    name: varchar("name").notNull(),
    // Lower-cased.
    email: varchar("email"),
    phone: varchar("phone"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("guardian_tenant_email_unique").on(table.tenantId, table.email),
    index("guardian_tenant_user").on(table.tenantId, table.userId),
  ]
);

export const studentGuardians = pgTable(
  "student_guardians",
  {
    studentId: integer("student_id")
      .notNull()
      .references(() => students.id, { onDelete: "cascade" }),
    guardianId: integer("guardian_id")
      .notNull()
      .references(() => guardians.id, { onDelete: "cascade" }),
    relationship: varchar("relationship", { length: 40 }).notNull().default("parent"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("student_guardian_pair_unique").on(table.studentId, table.guardianId),
    index("student_guardian_guardian").on(table.guardianId),
  ]
);

export type Guardian = typeof guardians.$inferSelect;
export type StudentGuardian = typeof studentGuardians.$inferSelect;

export const enrollments = pgTable(
  "enrollments",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: varchar("user_id").references(() => users.id, { onDelete: "set null" }),
    // MOD-1: the student this enrollment belongs to.
    studentId: integer("student_id").references(() => students.id, { onDelete: "set null" }),
    packageId: integer("package_id")
      .references(() => packages.id, { onDelete: "cascade" }),
    onlineCourseId: integer("online_course_id")
      .references(() => onlineCourses.id, { onDelete: "set null" }),
    locationId: integer("location_id").references(() => locations.id, { onDelete: "set null" }),
    firstName: varchar("first_name").notNull(),
    lastName: varchar("last_name").notNull(),
    email: varchar("email").notNull(),
    phone: varchar("phone"),
    dateOfBirth: varchar("date_of_birth"),
    // STU-3: permit issue date for a student with no account (YYYY-MM-DD);
    // students with an account keep it on their membership.
    permitIssuedAt: varchar("permit_issued_at", { length: 10 }),
    // STU-2: admin overrides by step key, and the steps last seen complete (for emails).
    journeyOverrides: jsonb("journey_overrides").$type<Record<string, JourneyOverride>>(),
    journeyStepsDone: jsonb("journey_steps_done").$type<string[]>(),
    parentName: varchar("parent_name"),
    parentEmail: varchar("parent_email"),
    parentPhone: varchar("parent_phone"),
    status: enrollmentStatusEnum("status").notNull().default("pending"),
    // MOD-3: set by the database from `status`; never written by the app.
    stage: enrollmentStageEnum("stage").notNull().default("applied"),
    paymentState: enrollmentPaymentStateEnum("payment_state").notNull().default("unpaid"),
    notes: text("notes"),
    cartId: varchar("cart_id"),
    offeringId: integer("offering_id"),
    isWaitlisted: boolean("is_waitlisted").default(false),
    stripePaymentId: varchar("stripe_payment_id"),
    // Checkout reference shared with the payment (payments.reference). Several
    // enrollments can carry the same one when a cart holds several items.
    reference: varchar("reference", { length: 20 }),
    amountPaid: integer("amount_paid"),
    // Price after any promotion discount (FIX-5). The list price is
    // priceSnapshotCents + discountCents.
    priceSnapshotCents: integer("price_snapshot_cents"),
    promotionId: integer("promotion_id"),
    discountCents: integer("discount_cents").notNull().default(0),
    currencySnapshot: varchar("currency_snapshot").default("USD"),
    packageSnapshotJson: jsonb("package_snapshot_json"),
    activatedAt: timestamp("activated_at"),
    approvedAt: timestamp("approved_at"),
    approvedByUserId: varchar("approved_by_user_id"),
    // SCH-2: when the student can drive (location time). Optional; slot
    // suggestions honour it.
    schedulingPreferences: jsonb("scheduling_preferences").$type<SchedulingPreferences>(),
    confirmationEmailSentAt: timestamp("confirmation_email_sent_at"),
    paymentReceivedEmailSentAt: timestamp("payment_received_email_sent_at"),
    adminNotificationEmailSentAt: timestamp("admin_notification_email_sent_at"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    index("enrollment_tenant_status").on(table.tenantId, table.status),
    index("enrollment_tenant_email").on(table.tenantId, table.email),
    index("enrollment_tenant_reference").on(table.tenantId, table.reference),
    index("enrollment_student").on(table.studentId),
    index("enrollment_tenant_stage").on(table.tenantId, table.stage),
  ]
);

export const insertEnrollmentSchema = createInsertSchema(enrollments, {
  schedulingPreferences: z.object({
    daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
    earliest: z.string().optional(),
    latest: z.string().optional(),
  }).nullable().optional(),
  journeyOverrides: z.record(z.string(), z.object({ done: z.boolean(), note: z.string(), by: z.string(), at: z.string() })).nullable().optional(),
  journeyStepsDone: z.array(z.string()).nullable().optional(),
}).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  activatedAt: true,
  stage: true,
  paymentState: true,
});
export type InsertEnrollment = z.infer<typeof insertEnrollmentSchema>;
export type Enrollment = typeof enrollments.$inferSelect;

export const paymentProviderEnum = pgEnum("payment_provider", [
  "STRIPE",
  "PAYPAL",
  "CASH",
  "AUTHORIZE_NET",
]);

export const paymentStatusEnum = pgEnum("payment_status", [
  "CREATED",
  "PENDING",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "REFUNDED",
  "EXPIRED",
]);

export const payments = pgTable(
  "payments",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    enrollmentId: integer("enrollment_id")
      .references(() => enrollments.id, { onDelete: "cascade" }),
    cartId: varchar("cart_id"),
    provider: paymentProviderEnum("provider").notNull(),
    status: paymentStatusEnum("status").notNull().default("CREATED"),
    amountCents: integer("amount_cents").notNull(),
    // Of `amountCents`, how many cents are the tenant-configured service fee
    // surcharge (only non-zero for STRIPE / PAYPAL when the tenant has set
    // `serviceFeeBps > 0`). Stored alongside the gross so refunds, receipts,
    // and admin views can split the buyer's bill back into subtotal + fee.
    serviceFeeCents: integer("service_fee_cents").notNull().default(0),
    // FIX-5: promotion discount already taken off amountCents.
    promotionId: integer("promotion_id"),
    discountCents: integer("discount_cents").notNull().default(0),
    currency: varchar("currency").notNull().default("USD"),
    providerOrderId: varchar("provider_order_id"),
    providerPaymentId: varchar("provider_payment_id"),
    idempotencyKey: varchar("idempotency_key"),
    // Human-readable checkout reference ("AA-7K3F9Q"), sent to the provider
    // and quoted in every email. Null only on rows from before it existed.
    reference: varchar("reference", { length: 20 }),
    metadataJson: jsonb("metadata_json"),
    rawProviderJson: jsonb("raw_provider_json"),
    studentSignature: text("student_signature"),
    receiverSignature: text("receiver_signature"),
    receiverName: varchar("receiver_name"),
    completedAt: timestamp("completed_at"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    index("payment_tenant_enrollment").on(table.tenantId, table.enrollmentId),
    index("payment_provider_order").on(table.provider, table.providerOrderId),
    uniqueIndex("payment_reference_unique").on(table.reference),
  ]
);

export const insertPaymentSchema = createInsertSchema(payments).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  completedAt: true,
  rawProviderJson: true,
});
export type InsertPayment = z.infer<typeof insertPaymentSchema>;
export type Payment = typeof payments.$inferSelect;

export const creditTypeEnum = pgEnum("credit_type", [
  "CLASSROOM",
  "DRIVE",
]);

export const creditReasonEnum = pgEnum("credit_reason", [
  "PACKAGE_GRANT",
  "SESSION_CONSUME",
  "ADJUSTMENT",
  "REFUND_REVERSAL",
  "BOOKING_CANCEL",
]);

export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    enrollmentId: integer("enrollment_id")
      .notNull()
      .references(() => enrollments.id, { onDelete: "cascade" }),
    type: creditTypeEnum("type").notNull(),
    delta: integer("delta").notNull(),
    reason: creditReasonEnum("reason").notNull(),
    refId: varchar("ref_id"),
    note: text("note"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("credit_tenant_enrollment_type").on(table.tenantId, table.enrollmentId, table.type),
  ]
);

export const insertCreditLedgerSchema = createInsertSchema(creditLedger).omit({
  id: true,
  createdAt: true,
});
export type InsertCreditLedger = z.infer<typeof insertCreditLedgerSchema>;
export type CreditLedgerEntry = typeof creditLedger.$inferSelect;

export const tenantPaymentSettings = pgTable("tenant_payment_settings", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .unique()
    .references(() => tenants.id, { onDelete: "cascade" }),
  stripeEnabled: boolean("stripe_enabled").default(false),
  stripeSecretKey: varchar("stripe_secret_key"),
  stripePublishableKey: varchar("stripe_publishable_key"),
  stripeWebhookSecret: varchar("stripe_webhook_secret"),
  paypalEnabled: boolean("paypal_enabled").default(false),
  paypalClientId: varchar("paypal_client_id"),
  paypalClientSecret: varchar("paypal_client_secret"),
  paypalMode: varchar("paypal_mode").default("sandbox"),
  cashEnabled: boolean("cash_enabled").default(false),
  cashRequireSignature: boolean("cash_require_signature").default(false),
  autoExpireEnabled: boolean("auto_expire_enabled").default(true),
  expireAfterHours: integer("expire_after_hours").default(2),
  // Tenant-configurable processing surcharge applied to STRIPE / PAYPAL
  // checkouts (labelled "service fee" to the buyer). Stored as basis points
  // so we never carry float math: 300 = 3.00%. Default 0 = no fee. Capped to
  // 1000 (10%) at the API layer. CASH/EXTERNAL payments never apply this.
  serviceFeeBps: integer("service_fee_bps").notNull().default(0),
  // Optional flat per-transaction admin fee (cents) added on top of the
  // percentage surcharge for STRIPE / PAYPAL checkouts. Can be combined with
  // or used in place of `serviceFeeBps`. Default 0 = no flat fee. Capped to
  // MAX_SERVICE_FEE_FLAT_CENTS (10000 = $100) at the API layer.
  serviceFeeFlatCents: integer("service_fee_flat_cents").notNull().default(0),
  // Authorize.net (the gateway for Chase merchant accounts), via its hosted
  // payment page. The Signature Key verifies Authorize.net's webhooks.
  authnetEnabled: boolean("authnet_enabled").default(false),
  authnetApiLoginId: varchar("authnet_api_login_id"),
  authnetTransactionKey: varchar("authnet_transaction_key"),
  authnetSignatureKey: varchar("authnet_signature_key"),
  authnetMode: varchar("authnet_mode").default("sandbox"),
  // Which processor takes card payments on the storefront when more than one
  // is configured: STRIPE | AUTHORIZE_NET. Switching back is the rollback.
  cardProvider: varchar("card_provider").default("STRIPE"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertTenantPaymentSettingsSchema = createInsertSchema(tenantPaymentSettings).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertTenantPaymentSettings = z.infer<typeof insertTenantPaymentSettingsSchema>;
export type TenantPaymentSettings = typeof tenantPaymentSettings.$inferSelect;

export const media = pgTable("media", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  filename: varchar("filename").notNull(),
  objectPath: varchar("object_path").notNull(),
  contentType: varchar("content_type"),
  size: integer("size"),
  alt: varchar("alt"),
  uploadedBy: varchar("uploaded_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertMediaSchema = createInsertSchema(media).omit({
  id: true,
  createdAt: true,
});
export type InsertMedia = z.infer<typeof insertMediaSchema>;
export type Media = typeof media.$inferSelect;

export const contactSubmissions = pgTable("contact_submissions", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name").notNull(),
  email: varchar("email").notNull(),
  phone: varchar("phone"),
  message: text("message").notNull(),
  read: boolean("read").default(false),
  archivedAt: timestamp("archived_at"),
  confirmationEmailSentAt: timestamp("confirmation_email_sent_at"),
  replyToken: varchar("reply_token").unique(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertContactSubmissionSchema = createInsertSchema(contactSubmissions).omit({
  id: true,
  createdAt: true,
  read: true,
  archivedAt: true,
  confirmationEmailSentAt: true,
  replyToken: true,
});
export type InsertContactSubmission = z.infer<typeof insertContactSubmissionSchema>;
export type ContactSubmission = typeof contactSubmissions.$inferSelect;

export const contactMessageReplies = pgTable("contact_message_replies", {
  id: serial("id").primaryKey(),
  submissionId: integer("submission_id").notNull().references(() => contactSubmissions.id, { onDelete: "cascade" }),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  authorUserId: varchar("author_user_id").references(() => users.id, { onDelete: "set null" }),
  authorEmail: varchar("author_email"),
  toEmail: varchar("to_email").notNull(),
  subject: varchar("subject").notNull(),
  body: text("body").notNull(),
  emailStatus: varchar("email_status"),
  emailId: integer("email_id"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("IDX_contact_message_replies_submission").on(table.submissionId),
]);

export const insertContactMessageReplySchema = createInsertSchema(contactMessageReplies).omit({
  id: true,
  createdAt: true,
  emailStatus: true,
  emailId: true,
});
export type InsertContactMessageReply = z.infer<typeof insertContactMessageReplySchema>;
export type ContactMessageReply = typeof contactMessageReplies.$inferSelect;

// ===== Phase 2: Scheduling Engine =====

export const vehicleStatusEnum = pgEnum("vehicle_status", [
  "ACTIVE",
  "MAINTENANCE",
  "INACTIVE",
]);

export const vehicles = pgTable("vehicles", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  locationId: integer("location_id")
    .references(() => locations.id, { onDelete: "set null" }),
  name: varchar("name").notNull(),
  make: varchar("make"),
  model: varchar("model"),
  year: integer("year"),
  plate: varchar("plate"),
  color: varchar("color"),
  status: vehicleStatusEnum("status").notNull().default("ACTIVE"),
  notes: text("notes"),
  // SCH-5: LESSON, PAIR, ROAD_TEST (shared/vehicles.ts); all by default.
  purposes: jsonb("purposes").$type<string[]>().notNull().default(sql`'["LESSON","PAIR","ROAD_TEST"]'::jsonb`),
  // SCH-5: minutes kept free before and after each session (cleaning, travel).
  bufferMinutes: integer("buffer_minutes").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertVehicleSchema = createInsertSchema(vehicles, {
  purposes: z.array(z.enum(["LESSON", "PAIR", "ROAD_TEST"])).min(1, "Pick at least one use").optional(),
  bufferMinutes: z.number().int().min(0).max(240).optional(),
}).omit({
  id: true,
  createdAt: true,
});
export type InsertVehicle = z.infer<typeof insertVehicleSchema>;
export type Vehicle = typeof vehicles.$inferSelect;

// SCH-2: date ranges a vehicle can't be used (servicing, inspection).
export const vehicleBlocks = pgTable(
  "vehicle_blocks",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    vehicleId: integer("vehicle_id")
      .notNull()
      .references(() => vehicles.id, { onDelete: "cascade" }),
    startAt: timestamp("start_at").notNull(),
    endAt: timestamp("end_at").notNull(),
    reason: text("reason"),
    createdByUserId: varchar("created_by_user_id"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [index("vehicle_blocks_vehicle_start").on(table.tenantId, table.vehicleId, table.startAt)],
);
export type VehicleBlock = typeof vehicleBlocks.$inferSelect;
export type InsertVehicleBlock = typeof vehicleBlocks.$inferInsert;

export const availabilityTypeEnum = pgEnum("availability_type", [
  "CLASSROOM",
  "DRIVE",
  "BOTH",
]);

// FIX-2: PENDING rows are an instructor's own changes waiting for approval
// (only when the school turns approval on); only ACTIVE rows count.
export const availabilityStatusEnum = pgEnum("availability_status", [
  "ACTIVE",
  "PENDING",
]);

export const instructorAvailability = pgTable("instructor_availability", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  instructorId: varchar("instructor_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  locationId: integer("location_id")
    .references(() => locations.id, { onDelete: "set null" }),
  dayOfWeek: integer("day_of_week").notNull(),
  startTime: varchar("start_time").notNull(),
  endTime: varchar("end_time").notNull(),
  type: availabilityTypeEnum("type").notNull().default("BOTH"),
  status: availabilityStatusEnum("status").notNull().default("ACTIVE"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertInstructorAvailabilitySchema = createInsertSchema(instructorAvailability).omit({
  id: true,
  createdAt: true,
});
export type InsertInstructorAvailability = z.infer<typeof insertInstructorAvailabilitySchema>;
export type InstructorAvailability = typeof instructorAvailability.$inferSelect;

// FIX-2: date-specific time off. Slot finding and booking checks treat an
// ACTIVE row as busy.
export const instructorTimeOff = pgTable(
  "instructor_time_off",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    instructorId: varchar("instructor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    startAt: timestamp("start_at").notNull(),
    endAt: timestamp("end_at").notNull(),
    reason: text("reason"),
    status: availabilityStatusEnum("status").notNull().default("ACTIVE"),
    createdByUserId: varchar("created_by_user_id"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [index("time_off_instructor_start").on(table.tenantId, table.instructorId, table.startAt)],
);
export type InstructorTimeOff = typeof instructorTimeOff.$inferSelect;
export type InsertInstructorTimeOff = typeof instructorTimeOff.$inferInsert;

export const sessionTypeEnum = pgEnum("session_type", [
  "CLASSROOM",
  "DRIVE",
  "BTW_OBSERVATION",
  "BTW_PRACTICE",
  "ROAD_TEST",
  // SCH-3: two teens, one instructor and car; each drives part and observes part.
  "BTW_PAIR",
]);

export const sessionStatusEnum = pgEnum("session_status", [
  "SCHEDULED",
  "IN_PROGRESS",
  "COMPLETED",
  "CANCELLED",
]);

export const scheduleSessions = pgTable(
  "schedule_sessions",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    locationId: integer("location_id")
      .references(() => locations.id, { onDelete: "set null" }),
    instructorId: varchar("instructor_id")
      .references(() => users.id, { onDelete: "set null" }),
    vehicleId: integer("vehicle_id")
      .references(() => vehicles.id, { onDelete: "set null" }),
    type: sessionTypeEnum("type").notNull(),
    startAt: timestamp("start_at").notNull(),
    endAt: timestamp("end_at").notNull(),
    capacity: integer("capacity").notNull().default(1),
    bookedCount: integer("booked_count").notNull().default(0),
    status: sessionStatusEnum("status").notNull().default("SCHEDULED"),
    notes: text("notes"),
    recurrenceGroupId: varchar("recurrence_group_id"),
    offeringId: integer("offering_id"),
    componentType: componentTypeEnum("component_type"),
    enrollmentId: integer("enrollment_id"),
    rescheduledFromSessionId: integer("rescheduled_from_session_id"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("session_tenant_date").on(table.tenantId, table.startAt),
    index("session_instructor_date").on(table.instructorId, table.startAt),
    index("session_offering").on(table.offeringId),
  ]
);

export const insertScheduleSessionSchema = createInsertSchema(scheduleSessions).omit({
  id: true,
  bookedCount: true,
  createdAt: true,
});
export type InsertScheduleSession = z.infer<typeof insertScheduleSessionSchema>;
export type ScheduleSession = typeof scheduleSessions.$inferSelect;

export const offeringStatusEnum = pgEnum("offering_status", [
  "DRAFT",
  "PUBLISHED",
  "FULL",
  "CANCELLED",
  "COMPLETED",
]);

export const scheduleOfferings = pgTable(
  "schedule_offerings",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "restrict" }),
    locationId: integer("location_id")
      .references(() => locations.id, { onDelete: "set null" }),
    instructorId: varchar("instructor_id")
      .references(() => users.id, { onDelete: "set null" }),
    name: varchar("name").notNull(),
    description: text("description"),
    capacity: integer("capacity").notNull().default(20),
    enrolledCount: integer("enrolled_count").notNull().default(0),
    startsAt: timestamp("starts_at").notNull(),
    endsAt: timestamp("ends_at").notNull(),
    status: offeringStatusEnum("status").notNull().default("DRAFT"),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("offering_tenant_date").on(table.tenantId, table.startsAt),
    index("offering_package").on(table.packageId),
  ]
);

export const insertScheduleOfferingSchema = createInsertSchema(scheduleOfferings).omit({
  id: true,
  enrolledCount: true,
  createdAt: true,
});
export type InsertScheduleOffering = z.infer<typeof insertScheduleOfferingSchema>;
export type ScheduleOffering = typeof scheduleOfferings.$inferSelect;

export const offeringWaitlist = pgTable(
  "offering_waitlist",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    offeringId: integer("offering_id")
      .notNull()
      .references(() => scheduleOfferings.id, { onDelete: "cascade" }),
    // Direct link back to the enrollment that produced this waitlist row,
    // so promotion can resolve the row deterministically without
    // relying on email matching.
    enrollmentId: integer("enrollment_id"),
    firstName: varchar("first_name").notNull(),
    lastName: varchar("last_name").notNull(),
    email: varchar("email").notNull(),
    phone: varchar("phone"),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("waitlist_offering").on(table.offeringId),
    index("waitlist_enrollment").on(table.enrollmentId),
  ]
);

export const insertOfferingWaitlistSchema = createInsertSchema(offeringWaitlist).omit({
  id: true,
  createdAt: true,
});
export type InsertOfferingWaitlist = z.infer<typeof insertOfferingWaitlistSchema>;
export type OfferingWaitlist = typeof offeringWaitlist.$inferSelect;

export const bookingStatusEnum = pgEnum("booking_status", [
  "BOOKED",
  "CANCELLED",
  "ATTENDED",
  "NO_SHOW",
]);

export const bookings = pgTable(
  "bookings",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    enrollmentId: integer("enrollment_id")
      .notNull()
      .references(() => enrollments.id, { onDelete: "cascade" }),
    sessionId: integer("session_id")
      .notNull()
      .references(() => scheduleSessions.id, { onDelete: "cascade" }),
    userId: varchar("user_id")
      .references(() => users.id, { onDelete: "set null" }),
    status: bookingStatusEnum("status").notNull().default("BOOKED"),
    creditType: creditTypeEnum("credit_type"),
    componentType: componentTypeEnum("component_type"),
    creditAmount: integer("credit_amount"),
    // SCH-3: on a pair session, how the student's time splits between
    // driving and observing. Null on ordinary bookings.
    practiceMinutes: integer("practice_minutes"),
    observationMinutes: integer("observation_minutes"),
    cancelledAt: timestamp("cancelled_at"),
    cancellationReason: text("cancellation_reason"),
    // INS-1: the instructor's note on this student's lesson (what to work on next).
    instructorNote: text("instructor_note"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("booking_session").on(table.sessionId),
    index("booking_enrollment").on(table.enrollmentId),
  ]
);

export const insertBookingSchema = createInsertSchema(bookings).omit({
  id: true,
  cancelledAt: true,
  createdAt: true,
});
export type InsertBooking = z.infer<typeof insertBookingSchema>;
export type Booking = typeof bookings.$inferSelect;

// ===== Checkout Cart =====

export const cartStatusEnum = pgEnum("cart_status", [
  "open",
  "checkout_pending",
  "converted",
  "abandoned",
]);

export const carts = pgTable(
  "carts",
  {
    id: varchar("id").primaryKey().default(sql`gen_random_uuid()`),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    status: cartStatusEnum("status").notNull().default("open"),
    locationId: integer("location_id"),
    promoCode: varchar("promo_code", { length: 40 }),
    customerSnapshotJson: jsonb("customer_snapshot_json"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [index("cart_tenant").on(table.tenantId)]
);
export const insertCartSchema = createInsertSchema(carts).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertCart = z.infer<typeof insertCartSchema>;
export type Cart = typeof carts.$inferSelect;

export const cartItems = pgTable(
  "cart_items",
  {
    id: serial("id").primaryKey(),
    cartId: varchar("cart_id")
      .notNull()
      .references(() => carts.id, { onDelete: "cascade" }),
    packageId: integer("package_id")
      .notNull()
      .references(() => packages.id, { onDelete: "cascade" }),
    offeringId: integer("offering_id")
      .references(() => scheduleOfferings.id, { onDelete: "set null" }),
    priceCents: integer("price_cents").notNull(),
    // FIX-5: best matching promotion, re-priced on every cart read and at
    // checkout. priceCents stays the list price.
    promotionId: integer("promotion_id"),
    discountCents: integer("discount_cents").notNull().default(0),
    addedAt: timestamp("added_at").defaultNow(),
  },
  (table) => [index("cart_item_cart").on(table.cartId)]
);
export const insertCartItemSchema = createInsertSchema(cartItems).omit({
  id: true,
  addedAt: true,
});
export type InsertCartItem = z.infer<typeof insertCartItemSchema>;
export type CartItem = typeof cartItems.$inferSelect;

export const leadStatusEnum = pgEnum("lead_status", [
  "new",
  "contacted",
  "qualified",
  "converted",
  "lost",
]);

export const leads = pgTable("leads", {
  id: serial("id").primaryKey(),
  name: varchar("name").notNull(),
  email: varchar("email").notNull(),
  phone: varchar("phone"),
  schoolName: varchar("school_name").notNull(),
  city: varchar("city"),
  locationsRange: varchar("locations_range"),
  primaryNeed: varchar("primary_need"),
  source: varchar("source").default("lead-magnet"),
  status: leadStatusEnum("status").notNull().default("new"),
  convertedTenantId: integer("converted_tenant_id"),
  referralCode: varchar("referral_code"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertLeadSchema = createInsertSchema(leads).omit({
  id: true,
  createdAt: true,
  status: true,
  convertedTenantId: true,
});
export type InsertLead = z.infer<typeof insertLeadSchema>;
export type Lead = typeof leads.$inferSelect;

export const leadNotes = pgTable("lead_notes", {
  id: serial("id").primaryKey(),
  leadId: integer("lead_id")
    .notNull()
    .references(() => leads.id, { onDelete: "cascade" }),
  authorId: varchar("author_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  content: text("content").notNull(),
  type: varchar("type").notNull().default("note"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertLeadNoteSchema = createInsertSchema(leadNotes).omit({
  id: true,
  createdAt: true,
});
export type InsertLeadNote = z.infer<typeof insertLeadNoteSchema>;
export type LeadNote = typeof leadNotes.$inferSelect;

export const passwordResetTokens = pgTable("password_reset_tokens", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  token: varchar("token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  used: boolean("used").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;

export const savedBlocks = pgTable("saved_blocks", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name").notNull(),
  section: jsonb("section").notNull(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSavedBlockSchema = createInsertSchema(savedBlocks).omit({
  id: true,
  createdAt: true,
});
export type InsertSavedBlock = z.infer<typeof insertSavedBlockSchema>;
export type SavedBlock = typeof savedBlocks.$inferSelect;

export const tenantApiKeys = pgTable("tenant_api_keys", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name").notNull(),
  keyHash: varchar("key_hash").notNull(),
  keyPrefix: varchar("key_prefix").notNull(),
  lastUsedAt: timestamp("last_used_at"),
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTenantApiKeySchema = createInsertSchema(tenantApiKeys).omit({
  id: true,
  lastUsedAt: true,
  revokedAt: true,
  createdAt: true,
});
export type InsertTenantApiKey = z.infer<typeof insertTenantApiKeySchema>;
export type TenantApiKey = typeof tenantApiKeys.$inferSelect;

export const ticketTypeEnum = pgEnum("ticket_type", ["bug", "feature_request", "design", "content", "other"]);
export const ticketStatusEnum = pgEnum("ticket_status", [
  "open",
  "acknowledged",
  "planned",
  "wip",
  "ready",
  "resolved",
  "closed",
  "cancelled",
]);

export const supportTickets = pgTable(
  "support_tickets",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    submittedByUserId: varchar("submitted_by_user_id").notNull(),
    type: ticketTypeEnum("type").notNull(),
    subject: varchar("subject").notNull(),
    description: text("description").notNull(),
    status: ticketStatusEnum("status").notNull().default("open"),
    priority: varchar("priority"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    index("ticket_tenant_status").on(table.tenantId, table.status),
  ]
);

export const insertSupportTicketSchema = createInsertSchema(supportTickets).omit({
  id: true,
  status: true,
  priority: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertSupportTicket = z.infer<typeof insertSupportTicketSchema>;
export type SupportTicket = typeof supportTickets.$inferSelect;

export const ticketResponses = pgTable("ticket_responses", {
  id: serial("id").primaryKey(),
  ticketId: integer("ticket_id")
    .notNull()
    .references(() => supportTickets.id, { onDelete: "cascade" }),
  authorUserId: varchar("author_user_id").notNull(),
  content: text("content").notNull(),
  isInternal: boolean("is_internal").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTicketResponseSchema = createInsertSchema(ticketResponses).omit({
  id: true,
  createdAt: true,
});
export type InsertTicketResponse = z.infer<typeof insertTicketResponseSchema>;
export type TicketResponse = typeof ticketResponses.$inferSelect;

export const sectionTypeEnum = z.enum([
  "hero",
  "packages",
  "testimonials",
  "faq",
  "locations",
  "contact",
  "cta",
  "text",
  "features",
  "gallery",
  "stats",
  "team",
  "video",
  "pricing",
  "countdown",
  "logos",
  "divider",
  "map",
  "social",
  "before_after",
  "process",
  "newsletter",
  "tabs",
  "accordion",
  "comparison",
  "floating_cta",
  "hotspots",
  "parallax_cards",
  "activity_feed",
  "awards",
  "progress_bar",
  "google_reviews",
  "quiz",
  "scheduler",
  "schedule_offerings",
  "spacer",
  "columns",
]);
export type SectionType = z.infer<typeof sectionTypeEnum>;

export const pageSectionSchema = z.object({
  id: z.string(),
  type: sectionTypeEnum,
  title: z.string().optional(),
  subtitle: z.string().optional(),
  content: z.any().optional(),
  visible: z.boolean().default(true),
  order: z.number(),
  variant: z.string().optional(),
  groupId: z.string().optional(),
  style: z.object({
    backgroundColor: z.string().optional(),
    textColor: z.string().optional(),
    padding: z.enum(["small", "medium", "large"]).optional(),
    customPaddingTop: z.number().optional(),
    customPaddingBottom: z.number().optional(),
    customPaddingLeft: z.number().optional(),
    customPaddingRight: z.number().optional(),
    customMarginTop: z.number().optional(),
    customMarginBottom: z.number().optional(),
    useCustomSpacing: z.boolean().optional(),
    backgroundImage: z.string().optional(),
    overlayOpacity: z.number().optional(),
    gradientDirection: z.enum(["to-bottom", "to-right", "to-bottom-right", "radial"]).optional(),
    gradientFrom: z.string().optional(),
    gradientTo: z.string().optional(),
    gradientMid: z.string().optional(),
    borderRadius: z.enum(["none", "sm", "md", "lg", "xl"]).optional(),
    shadow: z.enum(["none", "sm", "md", "lg", "xl"]).optional(),
    animation: z.enum(["none", "fade-in", "slide-up", "slide-left", "slide-right", "zoom-in"]).optional(),
    animationDuration: z.number().optional(),
    animationDelay: z.number().optional(),
    fullWidth: z.boolean().optional(),
    sectionGap: z.enum(["none", "tight", "normal", "spacious"]).optional(),
    dividerShape: z.enum(["none", "wave", "angle", "curve", "zigzag"]).optional(),
    dividerColor: z.string().optional(),
    parallax: z.boolean().optional(),
    minHeight: z.enum(["auto", "half", "full", "custom"]).optional(),
    customMinHeight: z.number().optional(),
    verticalAlign: z.enum(["top", "center", "bottom"]).optional(),
    sticky: z.boolean().optional(),
    stickyPosition: z.enum(["top", "bottom"]).optional(),
    stickyOffset: z.number().optional(),
    stickyBlur: z.boolean().optional(),
    overlapOffset: z.number().optional(),
    zIndex: z.number().optional(),
    columnLayout: z.enum(["equal-2", "equal-3", "equal-4", "60-40", "40-60", "33-67", "67-33", "25-50-25"]).optional(),
    hideOnDesktop: z.boolean().optional(),
    hideOnTablet: z.boolean().optional(),
    hideOnMobile: z.boolean().optional(),
  }).optional(),
});
export type PageSection = z.infer<typeof pageSectionSchema>;

export const affiliateStatusEnum = pgEnum("affiliate_status", [
  "active",
  "suspended",
  "inactive",
]);

export const referralStatusEnum = pgEnum("referral_status", [
  "pending",
  "active",
  "churned",
]);

export const commissionStatusEnum = pgEnum("commission_status", [
  "pending",
  "approved",
  "paid",
  "reversed",
]);

export const commissionModelEnum = pgEnum("commission_model", [
  "recurring",
  "hybrid",
  "reseller",
]);

export const marketingProgramSettings = pgTable("marketing_program_settings", {
  id: serial("id").primaryKey(),
  enabledModels: text("enabled_models").array().notNull().default(sql`ARRAY['recurring']::text[]`),
  recurringDefaultRate: integer("recurring_default_rate").notNull().default(25),
  hybridDefaultUpfrontCents: integer("hybrid_default_upfront_cents").notNull().default(30000),
  hybridDefaultRecurringRate: integer("hybrid_default_recurring_rate").notNull().default(15),
  resellerDefaultWholesaleCents: integer("reseller_default_wholesale_cents").notNull().default(18000),
  tierSilverThreshold: integer("tier_silver_threshold").notNull().default(10),
  tierGoldThreshold: integer("tier_gold_threshold").notNull().default(25),
  tierSilverBonusRate: integer("tier_silver_bonus_rate").notNull().default(30),
  tierGoldBonusRate: integer("tier_gold_bonus_rate").notNull().default(35),
  minRetentionMonths: integer("min_retention_months").notNull().default(2),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertMarketingProgramSettingsSchema = createInsertSchema(marketingProgramSettings).omit({ id: true });
export type InsertMarketingProgramSettings = z.infer<typeof insertMarketingProgramSettingsSchema>;
export type MarketingProgramSettings = typeof marketingProgramSettings.$inferSelect;

export const affiliates = pgTable("affiliates", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  code: varchar("code").notNull().unique(),
  status: affiliateStatusEnum("status").notNull().default("active"),
  commissionModel: commissionModelEnum("commission_model").notNull(),
  recurringRate: integer("recurring_rate"),
  hybridUpfrontCents: integer("hybrid_upfront_cents"),
  hybridRecurringRate: integer("hybrid_recurring_rate"),
  resellerWholesaleCents: integer("reseller_wholesale_cents"),
  tier: varchar("tier").notNull().default("base"),
  paypalEmail: varchar("paypal_email"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertAffiliateSchema = createInsertSchema(affiliates).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertAffiliate = z.infer<typeof insertAffiliateSchema>;
export type Affiliate = typeof affiliates.$inferSelect;

export const affiliateReferrals = pgTable("affiliate_referrals", {
  id: serial("id").primaryKey(),
  affiliateId: integer("affiliate_id")
    .notNull()
    .references(() => affiliates.id, { onDelete: "cascade" }),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  status: referralStatusEnum("status").notNull().default("pending"),
  referredAt: timestamp("referred_at").defaultNow(),
  activatedAt: timestamp("activated_at"),
  churnedAt: timestamp("churned_at"),
});

export const insertAffiliateReferralSchema = createInsertSchema(affiliateReferrals).omit({ id: true });
export type InsertAffiliateReferral = z.infer<typeof insertAffiliateReferralSchema>;
export type AffiliateReferral = typeof affiliateReferrals.$inferSelect;

export const affiliateCommissions = pgTable("affiliate_commissions", {
  id: serial("id").primaryKey(),
  affiliateId: integer("affiliate_id")
    .notNull()
    .references(() => affiliates.id, { onDelete: "cascade" }),
  referralId: integer("referral_id")
    .notNull()
    .references(() => affiliateReferrals.id, { onDelete: "cascade" }),
  type: varchar("type").notNull(),
  amountCents: integer("amount_cents").notNull(),
  status: commissionStatusEnum("status").notNull().default("pending"),
  period: varchar("period"),
  description: varchar("description"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAffiliateCommissionSchema = createInsertSchema(affiliateCommissions).omit({ id: true, createdAt: true });
export type InsertAffiliateCommission = z.infer<typeof insertAffiliateCommissionSchema>;
export type AffiliateCommission = typeof affiliateCommissions.$inferSelect;

export const affiliatePayouts = pgTable("affiliate_payouts", {
  id: serial("id").primaryKey(),
  affiliateId: integer("affiliate_id")
    .notNull()
    .references(() => affiliates.id, { onDelete: "cascade" }),
  amountCents: integer("amount_cents").notNull(),
  method: varchar("method").notNull(),
  reference: varchar("reference"),
  paidAt: timestamp("paid_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAffiliatePayoutSchema = createInsertSchema(affiliatePayouts).omit({ id: true, createdAt: true });
export type InsertAffiliatePayout = z.infer<typeof insertAffiliatePayoutSchema>;
export type AffiliatePayout = typeof affiliatePayouts.$inferSelect;

export const affiliateApplicationStatusEnum = pgEnum("affiliate_application_status", [
  "pending",
  "approved",
  "rejected",
  "converted",
]);

export const affiliateApplications = pgTable("affiliate_applications", {
  id: serial("id").primaryKey(),
  firstName: varchar("first_name").notNull(),
  lastName: varchar("last_name").notNull(),
  email: varchar("email").notNull(),
  phone: varchar("phone"),
  company: varchar("company"),
  website: varchar("website"),
  preferredModel: varchar("preferred_model"),
  experience: text("experience"),
  status: affiliateApplicationStatusEnum("status").notNull().default("pending"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertAffiliateApplicationSchema = createInsertSchema(affiliateApplications).omit({ id: true, status: true, notes: true, createdAt: true });
export type InsertAffiliateApplication = z.infer<typeof insertAffiliateApplicationSchema>;
export type AffiliateApplication = typeof affiliateApplications.$inferSelect;

export const notifications = pgTable("notifications", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull(),
  type: varchar("type").notNull(),
  title: varchar("title").notNull(),
  message: text("message").notNull(),
  link: varchar("link"),
  read: boolean("read").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertNotificationSchema = createInsertSchema(notifications).omit({ id: true, createdAt: true });
export type InsertNotification = z.infer<typeof insertNotificationSchema>;
export type Notification = typeof notifications.$inferSelect;

export const staleCreditReminders = pgTable("stale_credit_reminders", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull(),
  enrollmentId: integer("enrollment_id").notNull(),
  recipientUserId: varchar("recipient_user_id"),
  recipientEmail: varchar("recipient_email").notNull(),
  classroomCredits: integer("classroom_credits").notNull().default(0),
  driveCredits: integer("drive_credits").notNull().default(0),
  channel: varchar("channel").notNull().default("email"),
  emailStatus: varchar("email_status").notNull().default("queued"),
  inAppStatus: varchar("in_app_status").notNull().default("created"),
  errorMsg: text("error_msg"),
  triggeredBy: varchar("triggered_by").notNull().default("cron"),
  actorUserId: varchar("actor_user_id"),
  sentAt: timestamp("sent_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertStaleCreditReminderSchema = createInsertSchema(staleCreditReminders).omit({ id: true, createdAt: true, sentAt: true });
export type InsertStaleCreditReminder = z.infer<typeof insertStaleCreditReminderSchema>;
export type StaleCreditReminder = typeof staleCreditReminders.$inferSelect;

export const cartReminders = pgTable("cart_reminders", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull(),
  kind: varchar("kind").notNull(), // "abandoned_cart" | "pending_cash"
  cartId: varchar("cart_id"),
  paymentId: integer("payment_id"),
  stage: integer("stage").notNull().default(1),
  recipientEmail: varchar("recipient_email").notNull(),
  emailStatus: varchar("email_status").notNull().default("queued"),
  errorMsg: text("error_msg"),
  triggeredBy: varchar("triggered_by").notNull().default("cron"),
  actorUserId: varchar("actor_user_id"),
  trackingToken: varchar("tracking_token"),
  openCount: integer("open_count").notNull().default(0),
  clickCount: integer("click_count").notNull().default(0),
  firstOpenedAt: timestamp("first_opened_at"),
  firstClickedAt: timestamp("first_clicked_at"),
  recoveredAt: timestamp("recovered_at"),
  sentAt: timestamp("sent_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("cart_reminder_tenant_kind").on(table.tenantId, table.kind),
  index("cart_reminder_cart").on(table.cartId),
  index("cart_reminder_payment").on(table.paymentId),
  uniqueIndex("cart_reminder_tracking_token").on(table.trackingToken),
]);

export const insertCartReminderSchema = createInsertSchema(cartReminders).omit({
  id: true,
  createdAt: true,
  sentAt: true,
  openCount: true,
  clickCount: true,
  firstOpenedAt: true,
  firstClickedAt: true,
  recoveredAt: true,
});
export type InsertCartReminder = z.infer<typeof insertCartReminderSchema>;
export type CartReminder = typeof cartReminders.$inferSelect;

export const emailUnsubscribes = pgTable("email_unsubscribes", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull(),
  email: varchar("email").notNull(),
  source: varchar("source").notNull().default("cart_reminder"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("email_unsub_tenant_email").on(table.tenantId, table.email),
]);

export const insertEmailUnsubscribeSchema = createInsertSchema(emailUnsubscribes).omit({ id: true, createdAt: true });
export type InsertEmailUnsubscribe = z.infer<typeof insertEmailUnsubscribeSchema>;
export type EmailUnsubscribe = typeof emailUnsubscribes.$inferSelect;

export const sessionEmailStatusEnum = pgEnum("session_email_status", [
  "queued",
  "sent",
  "skipped_no_provider",
  "skipped_unsubscribed",
  "failed",
]);

export const sessionChangeEmails = pgTable("session_change_emails", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull(),
  sessionId: integer("session_id"),
  bookingId: integer("booking_id"),
  recipientEmail: varchar("recipient_email").notNull(),
  recipientUserId: varchar("recipient_user_id"),
  subject: varchar("subject").notNull(),
  body: text("body").notNull(),
  status: sessionEmailStatusEnum("status").notNull().default("queued"),
  errorMsg: text("error_msg"),
  providerMessageId: varchar("provider_message_id"),
  sentAt: timestamp("sent_at"),
  // What this email was and what it was about, so an enrollment's full email
  // trail can be shown and traced against Resend's logs. Null on older rows
  // and on session/booking emails.
  kind: varchar("kind", { length: 40 }),
  enrollmentId: integer("enrollment_id"),
  paymentId: integer("payment_id"),
  // Latest delivery outcome reported by Resend's webhook:
  // delivered | delivery_delayed | bounced | complained.
  deliveryStatus: varchar("delivery_status", { length: 20 }),
  deliveryUpdatedAt: timestamp("delivery_updated_at"),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  index("session_change_email_enrollment").on(table.tenantId, table.enrollmentId),
  index("session_change_email_payment").on(table.tenantId, table.paymentId),
  index("session_change_email_provider_msg").on(table.providerMessageId),
]);

export const insertSessionChangeEmailSchema = createInsertSchema(sessionChangeEmails).omit({ id: true, createdAt: true, sentAt: true });
export type InsertSessionChangeEmail = z.infer<typeof insertSessionChangeEmailSchema>;
export type SessionChangeEmail = typeof sessionChangeEmails.$inferSelect;

export const sessionActivityActionEnum = pgEnum("session_activity_action", [
  "created",
  "cancelled",
  "rescheduled",
  "email_sent",
  "email_failed",
  "email_skipped",
  "booking_moved",
  "btw_scheduled",
  // SCH-3
  "pair_booked",
  "pair_made_solo",
]);

export const sessionActivityLog = pgTable("session_activity_log", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull(),
  sessionId: integer("session_id").notNull(),
  action: sessionActivityActionEnum("action").notNull(),
  actorUserId: varchar("actor_user_id"),
  message: text("message").notNull(),
  payload: jsonb("payload").default({}),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertSessionActivityLogSchema = createInsertSchema(sessionActivityLog).omit({ id: true, createdAt: true });
export type InsertSessionActivityLog = z.infer<typeof insertSessionActivityLogSchema>;
export type SessionActivityLog = typeof sessionActivityLog.$inferSelect;

export const promotionIconEnum = pgEnum("promotion_icon", ["tag", "zap", "gift", "star", "percent"]);
// FIX-5: NONE = banner only (today's behaviour). PERCENT: discountValue is a
// whole percent (1-100). FIXED: discountValue is cents off each matching item.
export const promotionDiscountTypeEnum = pgEnum("promotion_discount_type", ["NONE", "PERCENT", "FIXED"]);

export const promotions = pgTable("promotions", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  locationId: integer("location_id").references(() => locations.id, { onDelete: "set null" }),
  headline: varchar("headline").notNull(),
  description: text("description").notNull(),
  badgeText: varchar("badge_text").notNull(),
  icon: promotionIconEnum("icon").notNull().default("tag"),
  ctaLabel: varchar("cta_label").notNull().default("Claim Offer"),
  packageId: integer("package_id").references(() => packages.id, { onDelete: "set null" }),
  validFrom: timestamp("valid_from"),
  validUntil: timestamp("valid_until"),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  discountType: promotionDiscountTypeEnum("discount_type").notNull().default("NONE"),
  discountValue: integer("discount_value").notNull().default(0),
  // Optional promo code. Null = applies automatically; set = only when the
  // buyer enters it (case-insensitive).
  code: varchar("code", { length: 40 }),
  // Package IDs the discount applies to. Null/empty = the linked packageId,
  // or every package when that is null too.
  appliesToPackageIds: jsonb("applies_to_package_ids").$type<number[] | null>(),
  // Completed payments that may use this promotion. Null = unlimited.
  maxRedemptions: integer("max_redemptions"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertPromotionSchema = createInsertSchema(promotions, {
  discountValue: z.number().int().min(0).optional(),
  code: z.string().trim().max(40).nullable().optional(),
  appliesToPackageIds: z.array(z.number().int().positive()).nullable().optional(),
  maxRedemptions: z.number().int().positive().nullable().optional(),
}).omit({ id: true, createdAt: true, updatedAt: true });
export type InsertPromotion = z.infer<typeof insertPromotionSchema>;
export type Promotion = typeof promotions.$inferSelect;

export const tenantAnnouncements = pgTable(
  "tenant_announcements",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    title: varchar("title"),
    enabled: boolean("enabled").notNull().default(false),
    message: text("message").notNull().default(""),
    ctaLabel: varchar("cta_label"),
    ctaHref: varchar("cta_href"),
    phone: varchar("phone"),
    bgColor: varchar("bg_color").notNull().default("#0f172a"),
    textColor: varchar("text_color").notNull().default("#ffffff"),
    dismissable: boolean("dismissable").notNull().default(true),
    priority: integer("priority").notNull().default(0),
    validFrom: timestamp("valid_from"),
    validUntil: timestamp("valid_until"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [index("tenant_announcement_tenant_idx").on(table.tenantId)],
);

export const insertTenantAnnouncementSchema = createInsertSchema(tenantAnnouncements).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertTenantAnnouncement = z.infer<typeof insertTenantAnnouncementSchema>;
export type TenantAnnouncement = typeof tenantAnnouncements.$inferSelect;

export const onlineCourses = pgTable("online_courses", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  name: varchar("name").notNull(),
  description: text("description"),
  price: integer("price").notNull(),
  providerName: varchar("provider_name"),
  providerUrl: varchar("provider_url"),
  imageUrl: varchar("image_url"),
  // Primary language of instruction for marketing/admin display. Defaults to
  // ENGLISH for back-compat. Independent of any locale-aware UI.
  language: languageEnum("language").default("ENGLISH").notNull(),
  active: boolean("active").notNull().default(true),
  locationScopeMode: packageLocationScopeEnum("location_scope_mode").default("ALL_LOCATIONS").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertOnlineCourseSchema = createInsertSchema(onlineCourses).omit({ id: true, createdAt: true });
export type InsertOnlineCourse = z.infer<typeof insertOnlineCourseSchema>;
export type OnlineCourse = typeof onlineCourses.$inferSelect;

export const onlineCourseLocations = pgTable(
  "online_course_locations",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    onlineCourseId: integer("online_course_id")
      .notNull()
      .references(() => onlineCourses.id, { onDelete: "cascade" }),
    locationId: integer("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    uniqueIndex("online_course_locations_course_loc_unique").on(table.onlineCourseId, table.locationId),
    index("online_course_locations_tenant").on(table.tenantId),
  ]
);

export const insertOnlineCourseLocationSchema = createInsertSchema(onlineCourseLocations).omit({
  id: true,
  createdAt: true,
});
export type InsertOnlineCourseLocation = z.infer<typeof insertOnlineCourseLocationSchema>;
export type OnlineCourseLocation = typeof onlineCourseLocations.$inferSelect;

export const testimonialSourceEnum = pgEnum("testimonial_source", [
  "in_person",
  "google",
  "facebook",
  "yelp",
  "public_form",
  "other",
]);

export const testimonialStatusEnum = pgEnum("testimonial_status", [
  "pending",
  "approved",
  "rejected",
  "featured",
]);

export const testimonials = pgTable("testimonials", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  locationId: integer("location_id").references(() => locations.id, { onDelete: "set null" }),
  name: varchar("name").notNull(),
  email: varchar("email"),
  rating: integer("rating").notNull().default(5),
  quote: text("quote").notNull(),
  photoUrl: varchar("photo_url"),
  videoUrl: varchar("video_url"),
  source: testimonialSourceEnum("source").notNull().default("in_person"),
  status: testimonialStatusEnum("status").notNull().default("pending"),
  sortOrder: integer("sort_order").notNull().default(0),
  submittedFromIp: varchar("submitted_from_ip"),
  approvedByUserId: varchar("approved_by_user_id"),
  approvedAt: timestamp("approved_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export const insertTestimonialSchema = createInsertSchema(testimonials, {
  rating: z.coerce.number().int().min(1).max(5),
}).omit({ id: true, createdAt: true, approvedAt: true, approvedByUserId: true });
export type InsertTestimonial = z.infer<typeof insertTestimonialSchema>;
export type Testimonial = typeof testimonials.$inferSelect;
export type TestimonialStatus = (typeof testimonialStatusEnum.enumValues)[number];
export type TestimonialSource = (typeof testimonialSourceEnum.enumValues)[number];
export const tenantEmailTemplates = pgTable("tenant_email_templates", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  templateKey: varchar("template_key").notNull(),
  subjectOverride: text("subject_override"),
  bodyOverride: text("body_override"),
  updatedAt: timestamp("updated_at").defaultNow(),
  createdAt: timestamp("created_at").defaultNow(),
}, (table) => [
  uniqueIndex("tenant_email_template_key").on(table.tenantId, table.templateKey),
]);

export const insertTenantEmailTemplateSchema = createInsertSchema(tenantEmailTemplates).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertTenantEmailTemplate = z.infer<typeof insertTenantEmailTemplateSchema>;
export type TenantEmailTemplate = typeof tenantEmailTemplates.$inferSelect;

export type PublicTestimonial = Pick<
  Testimonial,
  "id" | "name" | "rating" | "quote" | "photoUrl" | "videoUrl" | "source" | "status" | "locationId" | "sortOrder" | "approvedAt"
>;

export const faqCategoryEnum = pgEnum("faq_category", [
  "packages",
  "resources",
  "road-test",
  "contact",
]);

export const faqs = pgTable("faqs", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  question: text("question").notNull(),
  answer: text("answer").notNull(),
  category: faqCategoryEnum("category").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const insertFaqSchema = createInsertSchema(faqs).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});
export type InsertFaq = z.infer<typeof insertFaqSchema>;
export type Faq = typeof faqs.$inferSelect;

// FEE-1: money a student owes outside a package purchase (no-show, late
// cancel/reschedule, or added by hand). PAID only via markChargesPaid, which
// provider payments reach through complete-payment.ts.
export const studentChargeTypeEnum = pgEnum("student_charge_type", ["NO_SHOW", "LATE_CANCEL", "LATE_RESCHEDULE", "MANUAL"]);
export const studentChargeStatusEnum = pgEnum("student_charge_status", ["OWED", "PAID", "WAIVED"]);

export const studentCharges = pgTable(
  "student_charges",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    enrollmentId: integer("enrollment_id").notNull().references(() => enrollments.id, { onDelete: "cascade" }),
    bookingId: integer("booking_id").references(() => bookings.id, { onDelete: "set null" }),
    type: studentChargeTypeEnum("type").notNull(),
    amountCents: integer("amount_cents").notNull(),
    status: studentChargeStatusEnum("status").notNull().default("OWED"),
    description: varchar("description", { length: 300 }),
    note: text("note"),
    paymentId: integer("payment_id").references(() => payments.id, { onDelete: "set null" }),
    paidAt: timestamp("paid_at"),
    waivedAt: timestamp("waived_at"),
    waivedBy: varchar("waived_by"),
    createdBy: varchar("created_by"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("student_charges_enrollment").on(table.tenantId, table.enrollmentId, table.status),
    // One automatic fee per booking and reason.
    uniqueIndex("student_charges_booking_type").on(table.bookingId, table.type),
  ],
);
export type StudentCharge = typeof studentCharges.$inferSelect;

// PERMIT-1: a learner permit photo and issue date sent from the storefront
// account. The date counts (permitIssuedAt) only once the office confirms it.
export const permitSubmissions = pgTable(
  "permit_submissions",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    enrollmentId: integer("enrollment_id").notNull().references(() => enrollments.id, { onDelete: "cascade" }),
    // Who sent it (the student's or a parent's email).
    sentByEmail: varchar("sent_by_email").notNull(),
    issuedAt: varchar("issued_at", { length: 10 }).notNull(),
    // Private bucket key (never served from /objects/uploads).
    fileKey: varchar("file_key", { length: 200 }).notNull(),
    contentType: varchar("content_type", { length: 40 }).notNull(),
    // PENDING | CONFIRMED | REJECTED | REPLACED
    status: varchar("status", { length: 12 }).notNull().default("PENDING"),
    reviewNote: varchar("review_note", { length: 300 }),
    reviewedBy: varchar("reviewed_by"),
    reviewedAt: timestamp("reviewed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("permit_submissions_enrollment").on(table.tenantId, table.enrollmentId, table.status)],
);
export type PermitSubmission = typeof permitSubmissions.$inferSelect;

// DOC-1: the school's own PDF forms, filled from student data.
export interface FormFieldMapping {
  /** AcroForm field name; when absent the value is drawn at page/x/y. */
  pdfField?: string;
  page?: number;
  /** PDF points from the bottom-left of the page. */
  x?: number;
  y?: number;
  size?: number;
  /** Shrink text to fit this width (points); flat placement only. */
  maxWidth?: number;
  /** A data source key from server/forms/sources.ts, or "literal:<text>". */
  source: string;
}

export const formTemplates = pgTable(
  "form_templates",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 200 }).notNull(),
    description: text("description"),
    /** /objects/uploads/<uuid> */
    fileUrl: varchar("file_url").notNull(),
    fields: jsonb("fields").$type<FormFieldMapping[]>().notNull().default(sql`'[]'::jsonb`),
    /** Offer this form for enrollments in these packages (empty = all). */
    packageIds: jsonb("package_ids").$type<number[]>().notNull().default(sql`'[]'::jsonb`),
    /** STU-2 journey step key this form belongs to, if any. */
    journeyStep: varchar("journey_step", { length: 60 }),
    active: boolean("active").notNull().default(true),
    createdBy: varchar("created_by"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("form_templates_tenant").on(table.tenantId)],
);
export type FormTemplate = typeof formTemplates.$inferSelect;

export const formGenerations = pgTable(
  "form_generations",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    enrollmentId: integer("enrollment_id").notNull().references(() => enrollments.id, { onDelete: "cascade" }),
    templateIds: jsonb("template_ids").$type<number[]>().notNull(),
    templateNames: jsonb("template_names").$type<string[]>().notNull(),
    generatedBy: varchar("generated_by").notNull(),
    /** The signed scan, uploaded afterwards. */
    signedFileUrl: varchar("signed_file_url"),
    signedUploadedAt: timestamp("signed_uploaded_at"),
    signedUploadedBy: varchar("signed_uploaded_by"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("form_generations_enrollment").on(table.tenantId, table.enrollmentId)],
);
export type FormGeneration = typeof formGenerations.$inferSelect;

// SCH-4: driving time the school publishes for students to book themselves.
// Unpublished availability stays office-only. Booking a slot creates the
// session and booking; cancelling it reopens the slot.
// C: which Learn lessons each staff member has finished, per real school
// (practice school progress counts for the school it copies).
export const trainingProgress = pgTable(
  "training_progress",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    userId: varchar("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    lessonKey: varchar("lesson_key", { length: 64 }).notNull(),
    completedAt: timestamp("completed_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("training_progress_unique").on(table.tenantId, table.userId, table.lessonKey)],
);
export type TrainingProgress = typeof trainingProgress.$inferSelect;

export const publishedSlots = pgTable(
  "published_slots",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    locationId: integer("location_id").notNull(),
    instructorId: varchar("instructor_id").notNull(),
    /** BTW_PRACTICE, BTW_OBSERVATION, ROAD_TEST or BTW_PAIR. */
    componentType: varchar("component_type", { length: 20 }).notNull(),
    startAt: timestamp("start_at").notNull(),
    endAt: timestamp("end_at").notNull(),
    /** OPEN, BOOKED or WITHDRAWN. */
    status: varchar("status", { length: 12 }).notNull().default("OPEN"),
    sessionId: integer("session_id"),
    createdBy: varchar("created_by").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("published_slots_tenant_start").on(table.tenantId, table.startAt),
    index("published_slots_session").on(table.sessionId),
  ],
);
export type PublishedSlot = typeof publishedSlots.$inferSelect;

// SCH-4: storefront sign-in for students and parents. A 6-digit code is
// emailed; exchanging it gives a token sent as X-Student-Token. Only hashes
// are stored.
export const studentPortalTokens = pgTable(
  "student_portal_tokens",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    email: varchar("email").notNull(),
    codeHash: varchar("code_hash", { length: 64 }).notNull(),
    codeExpiresAt: timestamp("code_expires_at").notNull(),
    attempts: integer("attempts").notNull().default(0),
    tokenHash: varchar("token_hash", { length: 64 }),
    tokenExpiresAt: timestamp("token_expires_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("student_portal_tokens_email").on(table.tenantId, table.email),
    uniqueIndex("student_portal_tokens_token").on(table.tokenHash),
  ],
);
export type StudentPortalToken = typeof studentPortalTokens.$inferSelect;

// SHOP-1: hours (or a road test) a student bought later for an existing
// enrollment. PENDING until paid; APPLIED adds the hours to the enrollment's
// requirements and grants the credits on that same enrollment.
export interface AddOnComponent { type: string; hours: number }
export const enrollmentAddOns = pgTable(
  "enrollment_add_ons",
  {
    id: serial("id").primaryKey(),
    tenantId: integer("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
    enrollmentId: integer("enrollment_id").notNull().references(() => enrollments.id, { onDelete: "cascade" }),
    packageId: integer("package_id").notNull(),
    packageName: varchar("package_name").notNull(),
    components: jsonb("components").$type<AddOnComponent[]>().notNull(),
    creditDrive: integer("credit_drive").notNull().default(0),
    creditClassroom: integer("credit_classroom").notNull().default(0),
    amountCents: integer("amount_cents").notNull(),
    /** PENDING, APPLIED or CANCELLED. */
    status: varchar("status", { length: 12 }).notNull().default("PENDING"),
    paymentId: integer("payment_id"),
    createdBy: varchar("created_by").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    appliedAt: timestamp("applied_at"),
  },
  (table) => [index("enrollment_add_ons_enrollment").on(table.tenantId, table.enrollmentId)],
);
export type EnrollmentAddOn = typeof enrollmentAddOns.$inferSelect;
