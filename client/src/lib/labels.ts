// G7: plain words for system values, so the office never sees AUTHORIZE_NET,
// COMPLETED or "Session #732". Uses the 2026-11-29 naming: Program, Class
// group, Lesson.

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  STRIPE: "Card",
  AUTHORIZE_NET: "Card",
  PAYPAL: "PayPal",
  CASH: "Cash",
};

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  CREATED: "Started",
  PENDING: "Pending",
  COMPLETED: "Paid",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
  REFUNDED: "Refunded",
  EXPIRED: "Expired",
};

export const SESSION_TYPE_LABELS: Record<string, string> = {
  CLASSROOM: "Class",
  DRIVE: "Driving lesson",
  BTW_PRACTICE: "Driving lesson",
  BTW_OBSERVATION: "Observation lesson",
  ROAD_TEST: "Road test",
};

export const paymentMethodLabel = (p: string | null | undefined) => (p ? PAYMENT_METHOD_LABELS[p] ?? titleCase(p) : "Unknown");
export const paymentStatusLabel = (s: string | null | undefined) => (s ? PAYMENT_STATUS_LABELS[s] ?? titleCase(s) : "Unknown");
export const sessionTypeLabel = (t: string | null | undefined) => (t ? SESSION_TYPE_LABELS[t] ?? titleCase(t) : "Session");

/** "Road test, Sun Dec 6, 11 AM": how a lesson or class is named instead of "Session #732". */
export function sessionTitle(s: { type?: string | null; startAt?: string | Date | null }): string {
  const type = sessionTypeLabel(s.type);
  if (!s.startAt) return type;
  const d = new Date(s.startAt);
  const day = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: d.getMinutes() ? "2-digit" : undefined });
  return `${type}, ${day.replace(",", "")}, ${time}`;
}

function titleCase(v: string): string {
  const s = v.replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
