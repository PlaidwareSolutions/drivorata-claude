import { syncGuardianFromEnrollment } from "../lib/guardians";
import { storage } from "../storage";
import { db, pool } from "../db";
import { and, eq } from "drizzle-orm";
import { enrollments, type Enrollment, type Payment } from "@shared/schema";
import { sendPaymentReceived, sendEnrollmentApproved, fireAndForget } from "../enrollment-emails";
import { syncJourneySoon } from "../lib/journey";
import { sendAdminEnrollmentNotification } from "../admin-enrollment-notifications";

// Hash a string into a 32-bit signed int for use with Postgres advisory locks.
// (pg_advisory_lock takes a bigint or two ints; we use the single-int variant.)
function cartLockKey(cartId: string): number {
  let h = 0;
  for (let i = 0; i < cartId.length; i++) {
    h = ((h << 5) - h + cartId.charCodeAt(i)) | 0;
  }
  // Keep it positive-ish; pg accepts negative ints fine but readable logs help.
  return h;
}

/**
 * Side effects of activation. Everything defaults to on; payment recovery
 * turns them off so a customer who paid months ago isn't emailed out of the
 * blue and no seat is booked on a class that has already run.
 */
export interface ActivationOptions {
  notifyCustomer?: boolean;
  notifyAdmin?: boolean;
  bookOfferings?: boolean;
}

export interface ActivationResult {
  ok: boolean;
  alreadyActive?: boolean;
  enrollmentId: number;
  error?: string;
}

export async function activateEnrollment(
  enrollmentId: number,
  paymentId: number,
  opts: ActivationOptions = {},
): Promise<ActivationResult> {
  const payment = await storage.getPayment(paymentId);
  if (!payment || payment.status !== "COMPLETED") {
    return { ok: false, enrollmentId, error: "Payment not completed" };
  }

  if (payment.enrollmentId !== enrollmentId) {
    return { ok: false, enrollmentId, error: "Payment does not belong to this enrollment" };
  }

  const enrollment = await storage.getEnrollmentById(enrollmentId, payment.tenantId);
  if (!enrollment) {
    return { ok: false, enrollmentId, error: "Enrollment not found for this tenant" };
  }

  const result = await activateWithEnrollment(enrollment, payment, payment.amountCents, opts);
  if (result.ok) {
    try {
      await storage.markCartRemindersRecovered(payment.tenantId, {
        cartId: payment.cartId,
        paymentId: payment.id,
      });
    } catch (err) {
      console.error("[CartReminders] failed to mark recovered:", err);
    }
    syncJourneySoon(payment.tenantId, enrollmentId);
  }
  return result;
}

export interface CartActivationResult {
  ok: boolean;
  cartId: string;
  enrollmentIds: number[];
  errors?: string[];
}

export async function activateCart(paymentId: number, opts: ActivationOptions = {}): Promise<CartActivationResult> {
  const payment = await storage.getPayment(paymentId);
  if (!payment) {
    return { ok: false, cartId: "", enrollmentIds: [], errors: ["Payment not found"] };
  }
  if (!payment.cartId) {
    return { ok: false, cartId: "", enrollmentIds: [], errors: ["Payment has no associated cart"] };
  }
  if (payment.status !== "COMPLETED") {
    return { ok: false, cartId: payment.cartId, enrollmentIds: [], errors: ["Payment not completed"] };
  }

  const cartId = payment.cartId;
  const errors: string[] = [];

  // Serialize concurrent activation attempts for the same cart with a
  // Postgres advisory lock. This prevents two simultaneous webhook deliveries
  // (or admin confirms) from racing past the "no enrollments yet" check and
  // both creating duplicate enrollments.
  //
  // The lock MUST be taken on a single pinned connection. Advisory locks are
  // session-scoped, and `db.execute()` runs on an arbitrary connection from the
  // pool — so lock and unlock could land on different sessions, making the lock
  // grant no mutual exclusion at all (and leaking the held lock until its
  // connection happened to be recycled). Only the lock/unlock pair needs to be
  // pinned; the work inside may use the pool normally, since what matters is
  // that the lock is *held* for the duration.
  const lockKey = cartLockKey(cartId);
  const lockClient = await pool.connect();
  let cartEnrollments: Enrollment[];
  try {
    await lockClient.query("SELECT pg_advisory_lock($1)", [lockKey]);
    // Idempotency: if enrollments already exist for this cart, skip the
    // create+book step (this is a webhook re-delivery / retry).
    cartEnrollments = await storage.getEnrollmentsByCart(cartId);

    if (cartEnrollments.length === 0) {
      // Capture-time atomic step: create enrollments AND book offerings inside
      // a single DB transaction. If anything fails, nothing is persisted.
      const created = await storage.createCartEnrollmentsAndBookAtomic(
        cartId,
        { id: payment.id, tenantId: payment.tenantId, amountCents: payment.amountCents, reference: payment.reference },
        { bookOfferings: opts.bookOfferings ?? true },
      );
      if (!created.ok) {
        errors.push(`Cart capture failed: ${created.error}`);
        return { ok: false, cartId, enrollmentIds: [], errors };
      }
      cartEnrollments = created.enrollments;
    }
  } finally {
    await lockClient
      .query("SELECT pg_advisory_unlock($1)", [lockKey])
      .catch(() => {})
      .finally(() => lockClient.release());
  }

  // Now run the per-enrollment side-effects (user creation, roles, credits,
  // audit). These are idempotent; failures here can be retried without
  // creating duplicates because grant/role checks short-circuit.
  const ids: number[] = [];
  for (const enrollment of cartEnrollments) {
    if (isActivated(enrollment.status)) {
      ids.push(enrollment.id);
      continue;
    }
    const result = await activateWithEnrollment(enrollment, payment, enrollment.amountPaid || 0, opts);
    if (result.ok) {
      ids.push(enrollment.id);
    } else {
      errors.push(`Activation failed for enrollment #${enrollment.id}: ${result.error}`);
    }
  }

  // Only mark converted on full success; keep cart in checkout_pending for
  // diagnostics/retry otherwise.
  if (errors.length === 0) {
    await storage.setCartStatus(cartId, "converted");
    // Mark any cart reminders sent for this cart/payment as "recovered" so the
    // tenant summary can attribute the conversion to the reminder cadence.
    try {
      await storage.markCartRemindersRecovered(payment.tenantId, { cartId, paymentId: payment.id });
    } catch (err) {
      console.error("[CartReminders] failed to mark recovered:", err);
    }
  }
  return { ok: errors.length === 0, cartId, enrollmentIds: ids, errors: errors.length ? errors : undefined };
}

export async function confirmEnrollmentManually(
  enrollmentId: number,
  tenantId: number,
  actorUserId: string
): Promise<ActivationResult> {
  const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
  if (!enrollment) {
    return { ok: false, enrollmentId, error: "Enrollment not found" };
  }

  if (enrollment.status === "confirmed" || enrollment.status === "active") {
    return { ok: true, alreadyActive: true, enrollmentId };
  }

  if (!["pending", "pending_payment"].includes(enrollment.status)) {
    return { ok: false, enrollmentId, error: `Cannot confirm enrollment with status: ${enrollment.status}` };
  }

  const studentName = `${enrollment.firstName} ${enrollment.lastName}`;
  const user = await storage.createUserByEmail(
    enrollment.email,
    studentName,
    enrollment.phone
  );

  await ensureStudentRole(enrollment.tenantId, user.id);
  await ensureParentRole(enrollment);
  await grantCreditsIfNeeded(enrollment, `manual-confirm-${actorUserId}`);

  await storage.updateEnrollment(enrollment.id, enrollment.tenantId, {
    status: "confirmed",
    userId: user.id,
    activatedAt: new Date(),
  } as any);

  fireAndForget(
    () => sendPaymentReceived(enrollment.id, enrollment.tenantId),
    `payment_received (manual) enrollment#${enrollment.id}`,
  );

  try {
    await storage.createAuditEvent({
      tenantId: enrollment.tenantId,
      actorUserId,
      action: "ENROLLMENT_CONFIRMED",
      targetType: "ENROLLMENT",
      targetId: enrollment.id,
      details: { method: "manual" },
    });
  } catch {}

  return { ok: true, enrollmentId };
}

async function activateWithEnrollment(
  enrollment: Enrollment,
  payment: Payment,
  amountPaidCents: number,
  opts: ActivationOptions = {},
): Promise<ActivationResult> {
  if (isActivated(enrollment.status)) {
    return { ok: true, alreadyActive: true, enrollmentId: enrollment.id };
  }

  if (enrollment.status !== "pending_payment") {
    return { ok: false, enrollmentId: enrollment.id, error: `Invalid enrollment status: ${enrollment.status}` };
  }

  if (enrollment.tenantId !== payment.tenantId) {
    return { ok: false, enrollmentId: enrollment.id, error: "Tenant mismatch" };
  }

  const studentName = `${enrollment.firstName} ${enrollment.lastName}`;
  const user = await storage.createUserByEmail(
    enrollment.email,
    studentName,
    enrollment.phone
  );

  await ensureStudentRole(enrollment.tenantId, user.id);
  await ensureParentRole(enrollment);
  await grantCreditsIfNeeded(enrollment, `payment-${payment.id}`);

  // FIX-6: a school that approves each new student holds the paid
  // enrollment in awaiting_approval (credits granted, booking blocked).
  // Cash is confirmed by the office in person, so it needs no second step.
  const needsApproval = payment.provider !== "CASH" && await approvalRequired(enrollment.tenantId);
  await storage.updateEnrollment(enrollment.id, enrollment.tenantId, {
    status: needsApproval ? "awaiting_approval" : "confirmed",
    userId: user.id,
    activatedAt: new Date(),
    amountPaid: amountPaidCents,
  } as any);

  if (opts.notifyCustomer !== false) {
    fireAndForget(
      () => sendPaymentReceived(enrollment.id, enrollment.tenantId),
      `payment_received enrollment#${enrollment.id}`,
    );
  }
  // The owner's PAID notification, for every payment path (cart, single
  // package, online course, confirmed cash). Deduplicated per enrollment by
  // the notification itself, so webhook retries don't double-send.
  if (opts.notifyAdmin !== false) {
    fireAndForget(
      () => sendAdminEnrollmentNotification(enrollment.id, enrollment.tenantId),
      `admin_enrollment_notification (paid) enrollment#${enrollment.id}`,
    );
  }

  try {
    await storage.createAuditEvent({
      tenantId: enrollment.tenantId,
      actorUserId: user.id,
      action: "ENROLLMENT_ACTIVATED",
      targetType: "ENROLLMENT",
      targetId: enrollment.id,
      details: { paymentId: payment.id, provider: payment.provider },
    });
  } catch {}

  return { ok: true, enrollmentId: enrollment.id };
}

/** Paid and set up: confirmed, active, or (FIX-6) waiting for approval. */
export function isActivated(status: string): boolean {
  return status === "confirmed" || status === "active" || status === "awaiting_approval";
}

async function approvalRequired(tenantId: number): Promise<boolean> {
  const tenant = await storage.getTenant(tenantId);
  return !!tenant?.requireEnrollmentApproval;
}

/**
 * FIX-6: the office approves a paid enrollment. It moves to confirmed and the
 * "you're approved" email goes out once, even if two admins click together.
 */
export async function approveEnrollment(
  enrollmentId: number,
  tenantId: number,
  actorUserId: string,
  opts: { notifyCustomer?: boolean } = {},
): Promise<ActivationResult> {
  const enrollment = await storage.getEnrollmentById(enrollmentId, tenantId);
  if (!enrollment) return { ok: false, enrollmentId, error: "Enrollment not found" };
  if (enrollment.status !== "awaiting_approval") {
    if (enrollment.approvedAt) return { ok: true, alreadyActive: true, enrollmentId };
    return { ok: false, enrollmentId, error: `Only enrollments awaiting approval can be approved (status: ${enrollment.status})` };
  }
  const [approved] = await db.update(enrollments)
    .set({ status: "confirmed", approvedAt: new Date(), approvedByUserId: actorUserId, updatedAt: new Date() })
    .where(and(
      eq(enrollments.id, enrollmentId),
      eq(enrollments.tenantId, tenantId),
      eq(enrollments.status, "awaiting_approval"),
    ))
    .returning();
  if (!approved) return { ok: true, alreadyActive: true, enrollmentId };

  if (opts.notifyCustomer !== false) {
    fireAndForget(
      () => sendEnrollmentApproved(enrollmentId, tenantId),
      `enrollment_approved enrollment#${enrollmentId}`,
    );
  }
  try {
    await storage.createAuditEvent({
      tenantId,
      actorUserId,
      action: "ENROLLMENT_APPROVED",
      targetType: "ENROLLMENT",
      targetId: enrollmentId,
      details: {},
    });
  } catch {}
  return { ok: true, enrollmentId };
}

async function ensureStudentRole(tenantId: number, userId: string) {
  const existingRoles = await storage.getTenantMemberRoles(tenantId, userId);
  const hasStudentRole = existingRoles.some(m => m.role === "student");
  if (!hasStudentRole) {
    await storage.createTenantMember({
      tenantId,
      userId,
      role: "student",
      status: "ACTIVE",
    });
  }
}

async function ensureParentRole(enrollment: Enrollment) {
  if (!enrollment.parentEmail) return;

  try {
    const parentName = enrollment.parentName || `Parent of ${enrollment.firstName}`;
    const parentUser = await storage.createUserByEmail(
      enrollment.parentEmail,
      parentName,
      enrollment.parentPhone
    );

    // MOD-2: the parent's account is the guardian's account.
    await syncGuardianFromEnrollment(enrollment, { userId: parentUser.id });

    const existingRoles = await storage.getTenantMemberRoles(enrollment.tenantId, parentUser.id);
    const hasParentRole = existingRoles.some(m => m.role === "parent");
    if (!hasParentRole) {
      await storage.createTenantMember({
        tenantId: enrollment.tenantId,
        userId: parentUser.id,
        role: "parent",
        status: "ACTIVE",
      });
    }
  } catch (err) {
    console.error("Failed to create parent account:", err);
  }
}

async function grantCreditsIfNeeded(enrollment: Enrollment, refId: string) {
  const hasGrant = await storage.hasPackageGrant(enrollment.id);
  if (hasGrant) return;

  const pkgSnapshot = enrollment.packageSnapshotJson as any;
  const credits: any[] = [];

  const classroomHours = pkgSnapshot?.classroomHoursRequired || pkgSnapshot?.classroomCredits || pkgSnapshot?.creditClassroom || 0;
  const driveHours = pkgSnapshot?.driveHoursRequired || pkgSnapshot?.driveCredits || pkgSnapshot?.creditDrive || 0;

  if (classroomHours > 0) {
    credits.push({
      tenantId: enrollment.tenantId,
      enrollmentId: enrollment.id,
      type: "CLASSROOM" as const,
      delta: classroomHours,
      reason: "PACKAGE_GRANT" as const,
      refId,
    });
  }
  if (driveHours > 0) {
    credits.push({
      tenantId: enrollment.tenantId,
      enrollmentId: enrollment.id,
      type: "DRIVE" as const,
      delta: driveHours,
      reason: "PACKAGE_GRANT" as const,
      refId,
    });
  }

  if (credits.length > 0) {
    await storage.createCreditLedgerEntries(credits);
  }
}
