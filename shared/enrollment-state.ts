// MOD-3: the enrollment's stage (where the student is in the course) and its
// payment state, derived from the legacy `status`. The database trigger in
// migrations/0020_enrollment_stage.sql applies the same table on every write;
// this copy is for screens and tests. Keep the two in step.

export type EnrollmentStatus =
  | "pending" | "pending_payment" | "awaiting_approval" | "confirmed" | "active"
  | "in_progress" | "completed" | "cancelled" | "expired" | "refunded";
export type EnrollmentStage = "applied" | "approved" | "in_progress" | "completed" | "cancelled";
export type EnrollmentPaymentState = "unpaid" | "partly_paid" | "paid" | "refunded" | "expired";

export interface EnrollmentState { stage: EnrollmentStage; paymentState: EnrollmentPaymentState }

/**
 * `previous` is the payment state before this write; a plain cancel keeps it
 * (a paid enrollment cancelled without a refund is still paid).
 */
export function deriveEnrollmentState(status: EnrollmentStatus, previous: EnrollmentPaymentState = "unpaid"): EnrollmentState {
  switch (status) {
    case "pending":
    case "pending_payment": return { stage: "applied", paymentState: "unpaid" };
    case "awaiting_approval": return { stage: "applied", paymentState: "paid" };
    case "confirmed":
    case "active": return { stage: "approved", paymentState: "paid" };
    case "in_progress": return { stage: "in_progress", paymentState: "paid" };
    case "completed": return { stage: "completed", paymentState: "paid" };
    case "cancelled": return { stage: "cancelled", paymentState: previous };
    case "refunded": return { stage: "cancelled", paymentState: "refunded" };
    case "expired": return { stage: "cancelled", paymentState: "expired" };
  }
}

/** Office words (NAV-2). "Waiting for approval" is an applied enrollment that is paid. */
export const STAGE_LABELS: Record<EnrollmentStage, string> = {
  applied: "Applied",
  approved: "Approved",
  in_progress: "In progress",
  completed: "Completed",
  cancelled: "Cancelled",
};
export const PAYMENT_STATE_LABELS: Record<EnrollmentPaymentState, string> = {
  unpaid: "Unpaid",
  partly_paid: "Partly paid",
  paid: "Paid",
  refunded: "Refunded",
  expired: "Expired",
};
