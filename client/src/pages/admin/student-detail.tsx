import { useTenant } from "@/lib/tenant-context";
import { paymentMethodLabel, paymentStatusLabel, sessionTitle } from "@/lib/labels";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useRoute, Link } from "wouter";
import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  ArrowLeft,
  GraduationCap,
  BookOpen,
  Car,
  Calendar,
  Clock,
  MapPin,
  ArrowUp,
  ArrowDown,
  CreditCard,
  User,
  Mail,
  Phone,
  Cake,
  Users,
  Pencil,
} from "lucide-react";
import { EnrollmentEmailActivity, type EnrollmentEmail } from "@/components/admin/enrollment-email-activity";
import { IdCard, UserCheck, UserX, Wallet } from "lucide-react";
import { BtwScheduler } from "@/components/admin/btw-scheduler";
import { ObjectUploader } from "@/components/ObjectUploader";
import { JourneyCard, type JourneyView } from "@/components/journey-card";
import { apiErrorMessage, apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

interface ComponentProgress {
  type: string;
  label: string | null;
  requiredHours: number;
  bookedHours: number;
  attendedHours: number;
  remainingHours: number;
}

interface RoadTestRequirement { code: string; label: string; detail: string }
interface RoadTestEligibility {
  eligible: boolean;
  eligibleFrom: string | null;
  completed: RoadTestRequirement[];
  outstanding: RoadTestRequirement[];
  amountOwedCents: number;
}

interface StudentChargeRow {
  id: number;
  enrollmentId: number;
  type: "NO_SHOW" | "LATE_CANCEL" | "LATE_RESCHEDULE" | "MANUAL";
  amountCents: number;
  status: "OWED" | "PAID" | "WAIVED";
  description: string | null;
  note: string | null;
  createdAt: string;
}

interface StudentDetailData {
  studentKey?: string | null;
  hasAccount?: boolean;
  guardians?: Array<{ id: number; name: string; email: string | null; phone: string | null; relationship: string; hasAccount: boolean }>;
  licence?: { permitNumber: string | null; permitExpiry: string | null; permitIssuedAt?: string | null; licenseNumber: string | null; licenseExpiry: string | null } | null;
  permitIssuedAt?: string | null;
  permitSubmission?: { id: number; enrollmentId: number; sentByEmail: string; issuedAt: string; status: string; reviewNote: string | null; reviewedAt: string | null; createdAt: string } | null;
  roadTest?: Record<number, RoadTestEligibility | null>;
  journeys?: Record<number, JourneyView>;
  attendance?: { upcoming: number; attended: number; noShow: number; cancelled: number };
  balance?: { chargedCents: number; paidCents: number; owedCents: number; feesOwedCents?: number } | null;
  charges?: StudentChargeRow[];
  emails?: Record<number, EnrollmentEmail[]>;
  progress?: Record<number, { credits: { classroom: number; drive: number }; components: ComponentProgress[] }>;
  enrollments: any[];
  bookings: any[];
  creditLedger: Record<number, any[]>;
  payments: any[];
  packages: any[];
  locations: any[];
}

const COMPONENT_LABELS: Record<string, string> = {
  IN_CLASS: "Classroom",
  BTW_PRACTICE: "Driving practice",
  BTW_OBSERVATION: "Observation",
  ROAD_TEST: "Road test",
  ONLINE_PERMIT: "Online permit course",
  STUDY_GUIDE: "Study guide",
};

const statusLabels: Record<string, string> = {
  pending: "Pending",
  pending_payment: "Awaiting Payment",
  awaiting_approval: "Awaiting Approval",
  confirmed: "Confirmed",
  active: "Confirmed",
  in_progress: "In Progress",
  completed: "Completed",
  cancelled: "Cancelled",
  expired: "Expired",
  refunded: "Refunded",
};

function getStatusBadgeVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "confirmed":
    case "active":
      return "default";
    case "in_progress":
      return "secondary";
    case "completed":
      return "default";
    case "cancelled":
    case "expired":
    case "refunded":
      return "destructive";
    default:
      return "outline";
  }
}

function getStatusBadgeClassName(status: string): string {
  if (status === "completed") {
    return "bg-green-600 hover:bg-green-700 text-white border-green-600 no-default-hover-elevate no-default-active-elevate";
  }
  return "";
}

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function formatDob(dob: string | null | undefined): string | null {
  if (!dob) return null;
  // Accept YYYY-MM-DD or ISO; render in local without timezone shift for plain dates.
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    if (!isNaN(d.getTime())) {
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    }
  }
  const d = new Date(dob);
  return isNaN(d.getTime()) ? dob : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function calcAge(dob: string | null | undefined): number | null {
  if (!dob) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dob);
  let birth: Date | null = null;
  if (m) birth = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  else {
    const d = new Date(dob);
    if (!isNaN(d.getTime())) birth = d;
  }
  if (!birth) return null;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const md = today.getMonth() - birth.getMonth();
  if (md < 0 || (md === 0 && today.getDate() < birth.getDate())) age--;
  return age >= 0 && age < 130 ? age : null;
}

type ContactFields = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  dateOfBirth: string;
  parentName: string;
  parentEmail: string;
  parentPhone: string;
};

function resolveContact(enrollments: any[]): ContactFields & { sourceEnrollmentId: number | null } {
  const sorted = [...enrollments].sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime();
    const tb = new Date(b.createdAt || 0).getTime();
    return tb - ta;
  });
  const pick = (key: keyof ContactFields): string => {
    for (const e of sorted) {
      const v = e?.[key];
      if (v != null && String(v).trim() !== "") return String(v);
    }
    return "";
  };
  return {
    firstName: pick("firstName"),
    lastName: pick("lastName"),
    email: pick("email"),
    phone: pick("phone"),
    dateOfBirth: pick("dateOfBirth"),
    parentName: pick("parentName"),
    parentEmail: pick("parentEmail"),
    parentPhone: pick("parentPhone"),
    sourceEnrollmentId: sorted[0]?.id ?? null,
  };
}

function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function formatTime(dateStr: string): string {
  return new Date(dateStr).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function formatDateTime(dateStr: string): string {
  return new Date(dateStr).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

const reasonLabels: Record<string, string> = {
  PACKAGE_GRANT: "Program Grant",
  SESSION_CONSUME: "Lesson Booking",
  ADJUSTMENT: "Manual Adjustment",
  REFUND_REVERSAL: "Refund Reversal",
  BOOKING_CANCEL: "Booking Cancelled",
};

const bookingStatusLabels: Record<string, string> = {
  BOOKED: "Booked",
  ATTENDED: "Attended",
  NO_SHOW: "No Show",
  CANCELLED: "Cancelled",
};

function getBookingBadgeVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "ATTENDED":
      return "default";
    case "BOOKED":
      return "secondary";
    case "NO_SHOW":
    case "CANCELLED":
      return "destructive";
    default:
      return "outline";
  }
}

export default function StudentDetailPage() {
  const { currentTenant, hasAnyRole } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const [, params] = useRoute("/admin/students/:userId");
  // STU-1: a user id, or "email:<address>" for a guest-checkout student.
  const userId = params?.userId ? safeDecode(params.userId) : undefined;
  const { toast } = useToast();
  const canEditContact = hasAnyRole("tenant_admin", "office_manager");
  const [editOpen, setEditOpen] = useState(false);
  // STU-5: the profile is a summary strip over tabs instead of one long scroll.
  // ?tab=profile opens a tab directly (Today's "Check permit" links there).
  const [tab, setTab] = useState(() => {
    const t = new URLSearchParams(window.location.search).get("tab");
    return t && ["lessons", "payments", "forms", "notes", "emails", "profile"].includes(t) ? t : "lessons";
  });

  const { data, isLoading } = useQuery<StudentDetailData>({
    queryKey: ["/api/tenants", tenantId, "students", userId, "detail"],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/students/${encodeURIComponent(userId!)}/detail`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to fetch student detail");
      return res.json();
    },
    enabled: !!tenantId && !!userId,
  });

  if (!currentTenant) {
    return <div className="p-6 text-muted-foreground">Select a school first.</div>;
  }

  if (isLoading) {
    return (
      <div className="p-6 space-y-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (!data || data.enrollments.length === 0) {
    return (
      <div className="p-6">
        <Link href="/admin/enrollments">
          <Button variant="ghost" size="sm" className="mb-4" data-testid="button-back-enrollments">
            <ArrowLeft className="h-4 w-4 mr-1" />
            Back to Enrollments
          </Button>
        </Link>
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            <User className="h-10 w-10 mx-auto mb-3 opacity-50" />
            <p className="text-base font-medium">Student not found</p>
            <p className="text-sm">No enrollment data found for this student.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const packageMap = new Map(data.packages.map((p: any) => [p.id, p]));
  const locationMap = new Map(data.locations.map((l: any) => [l.id, l]));
  const contact = resolveContact(data.enrollments);
  const student = { firstName: contact.firstName, lastName: contact.lastName, email: contact.email };
  const dobLabel = formatDob(contact.dateOfBirth);
  const age = calcAge(contact.dateOfBirth);
  const hasParentInfo = !!(contact.parentName || contact.parentEmail || contact.parentPhone);

  return (
    <div className="p-6">
      <Link href="/admin/students">
        <Button variant="ghost" size="sm" className="mb-4" data-testid="button-back-enrollments">
          <ArrowLeft className="h-4 w-4 mr-1" />
          Back to Students
        </Button>
      </Link>

      <div className="flex items-center gap-4 mb-6 flex-wrap">
        <Avatar className="h-12 w-12">
          <AvatarFallback className="text-lg">
            {(student.firstName?.[0] || "").toUpperCase()}{(student.lastName?.[0] || "").toUpperCase()}
          </AvatarFallback>
        </Avatar>
        <div>
          <h1 className="text-2xl font-bold" data-testid="text-student-detail-name">
            {student.firstName} {student.lastName}
          </h1>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]" data-testid="text-student-detail-email">{student.email}</p>
          {/* S4: the numbers the office calls, at the top. */}
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="student-header-contacts">
            {contact.phone && (
              <a href={`tel:${contact.phone}`} className="inline-flex items-center gap-1 hover:underline" data-testid="link-student-phone">
                <Phone className="h-3.5 w-3.5" />{contact.phone}
              </a>
            )}
            {(data.guardians?.length ?? 0) > 0
              ? data.guardians!.map((g) => (
                <span key={g.id} className="inline-flex items-center gap-1 text-muted-foreground" data-testid={`header-guardian-${g.id}`}>
                  {g.name} ({g.relationship || "parent"})
                  {g.phone && <a href={`tel:${g.phone}`} className="text-foreground hover:underline inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" />{g.phone}</a>}
                </span>
              ))
              : (contact.parentName || contact.parentPhone) && (
                <span className="inline-flex items-center gap-1 text-muted-foreground" data-testid="header-parent">
                  {contact.parentName || "Parent"}
                  {contact.parentPhone && <a href={`tel:${contact.parentPhone}`} className="text-foreground hover:underline inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" />{contact.parentPhone}</a>}
                </span>
              )}
          </div>
        </div>
        {data.hasAccount === false && (
          <Badge variant="outline" data-testid="badge-guest-student" title="Checked out as a guest; no login yet">Guest (no login)</Badge>
        )}
      </div>

      <ProfileSummary
        data={data}
        onTab={(t, toOwed) => {
          setTab(t);
          // S3: land on what's owed: fees (with the cash button) or the program balance.
          if (toOwed) setTimeout(() => {
            const el = document.querySelector((data.balance?.feesOwedCents ?? 0) > 0 ? '[data-testid="section-fees"]' : '[data-testid="section-payments"]');
            el?.scrollIntoView({ behavior: "smooth", block: "start" });
          }, 50);
        }}
        contactEmails={[contact.email, contact.parentEmail]}
      />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4 h-auto max-w-full justify-start overflow-x-auto" data-testid="tabs-student">
          <TabsTrigger value="lessons" data-testid="tab-student-lessons">Lessons</TabsTrigger>
          {data.balance && <TabsTrigger value="payments" data-testid="tab-student-payments">Payments</TabsTrigger>}
          {canEditContact && <TabsTrigger value="forms" data-testid="tab-student-forms">Forms</TabsTrigger>}
          <TabsTrigger value="notes" data-testid="tab-student-notes">Notes</TabsTrigger>
          <TabsTrigger value="emails" data-testid="tab-student-emails">Emails</TabsTrigger>
          <TabsTrigger value="profile" data-testid="tab-student-profile">Profile</TabsTrigger>
        </TabsList>

      <TabsContent value="profile" className="mt-0">
      {tenantId && data.journeys && (
        <ProfileJourneys tenantId={tenantId} data={data} canOverride={canEditContact}
          detailKey={["/api/tenants", tenantId, "students", userId, "detail"]} />
      )}

      <Card className="mb-6" data-testid="card-student-contact">
        <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <User className="h-4 w-4 text-muted-foreground" />
            Contact information
          </CardTitle>
          {canEditContact && contact.sourceEnrollmentId && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setEditOpen(true)}
              data-testid="button-edit-contact"
            >
              <Pencil className="h-4 w-4 mr-1" />
              Edit
            </Button>
          )}
        </CardHeader>
        <CardContent>
          <div className={`grid gap-6 ${hasParentInfo ? "md:grid-cols-2" : "md:grid-cols-1"}`}>
            <div className="space-y-2">
              <p className="text-xs uppercase tracking-wide text-muted-foreground font-medium">Student</p>
              <ContactRow icon={Mail} label="Email" value={contact.email}
                href={contact.email ? `mailto:${contact.email}` : undefined}
                testId="text-contact-student-email" />
              <ContactRow icon={Phone} label="Phone" value={contact.phone}
                href={contact.phone ? `tel:${contact.phone}` : undefined}
                testId="text-contact-student-phone" />
              <ContactRow icon={Cake} label="Date of birth"
                value={dobLabel ? `${dobLabel}${age != null ? ` (${age} yrs)` : ""}` : ""}
                testId="text-contact-student-dob" />
            </div>
            {(data.guardians?.length ?? 0) > 0 ? (
              <div className="space-y-3" data-testid="list-guardians">
                <p className="text-xs uppercase tracking-wide text-muted-foreground font-medium flex items-center gap-2">
                  <Users className="h-3 w-3" />
                  Parents and guardians
                </p>
                {data.guardians!.map((g) => (
                  <div key={g.id} className="space-y-2" data-testid={`guardian-${g.id}`}>
                    <ContactRow icon={User} label={g.relationship === "parent" ? "Parent" : g.relationship}
                      value={`${g.name}${g.hasAccount ? "" : " (no account yet)"}`} testId={`text-guardian-name-${g.id}`} />
                    <ContactRow icon={Mail} label="Email" value={g.email ?? ""}
                      href={g.email ? `mailto:${g.email}` : undefined} testId={`text-guardian-email-${g.id}`} />
                    <ContactRow icon={Phone} label="Phone" value={g.phone ?? ""}
                      href={g.phone ? `tel:${g.phone}` : undefined} testId={`text-guardian-phone-${g.id}`} />
                  </div>
                ))}
              </div>
            ) : hasParentInfo && (
              <div className="space-y-2">
                <p className="text-xs uppercase tracking-wide text-muted-foreground font-medium flex items-center gap-2">
                  <Users className="h-3 w-3" />
                  Parent / Guardian
                </p>
                <ContactRow icon={User} label="Name" value={contact.parentName}
                  testId="text-contact-parent-name" />
                <ContactRow icon={Mail} label="Email" value={contact.parentEmail}
                  href={contact.parentEmail ? `mailto:${contact.parentEmail}` : undefined}
                  testId="text-contact-parent-email" />
                <ContactRow icon={Phone} label="Phone" value={contact.parentPhone}
                  href={contact.parentPhone ? `tel:${contact.parentPhone}` : undefined}
                  testId="text-contact-parent-phone" />
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {canEditContact && contact.sourceEnrollmentId && tenantId && (
        <EditContactDialog
          open={editOpen}
          onOpenChange={setEditOpen}
          tenantId={tenantId}
          enrollmentId={contact.sourceEnrollmentId}
          studentUserId={userId}
          initial={contact}
          onSaved={() => {
            toast({ title: "Contact updated" });
            setEditOpen(false);
          }}
        />
      )}

      <Card className="mb-6" data-testid="card-student-licence">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <IdCard className="h-4 w-4 text-muted-foreground" />
            Permit and licence
          </CardTitle>
        </CardHeader>
        <CardContent>
          {data.licence ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <ContactRow icon={IdCard} label="Permit"
                value={[data.licence.permitNumber, data.licence.permitExpiry ? `expires ${formatDob(data.licence.permitExpiry)}` : null].filter(Boolean).join(", ")}
                testId="text-student-permit" />
              <ContactRow icon={IdCard} label="Licence"
                value={[data.licence.licenseNumber, data.licence.licenseExpiry ? `expires ${formatDob(data.licence.licenseExpiry)}` : null].filter(Boolean).join(", ")}
                testId="text-student-licence" />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground italic" data-testid="text-student-licence-none">
              Not on file. The student adds these to their profile after creating a login.
            </p>
          )}
          {data.permitSubmission?.status === "PENDING" && (
            <PermitPhotoReview
              tenantId={tenantId!}
              sub={data.permitSubmission}
              canReview={canEditContact}
              detailKey={["/api/tenants", tenantId, "students", userId, "detail"]}
            />
          )}
          <PermitIssuedRow
            tenantId={tenantId!}
            studentKey={data.studentKey ?? userId!}
            value={data.permitIssuedAt ?? null}
            canEdit={canEditContact}
            detailKey={["/api/tenants", tenantId, "students", userId, "detail"]}
          />
          <RoadTestReadiness data={data} />
        </CardContent>
      </Card>

      </TabsContent>

      <TabsContent value="lessons" className="mt-0">
      {data.attendance && (
        <p className="text-sm text-muted-foreground mb-4" data-testid="text-attendance-summary">
          {data.attendance.upcoming} upcoming · {data.attendance.attended} attended · {data.attendance.noShow} no-show{data.attendance.noShow === 1 ? "" : "s"} · {data.attendance.cancelled} cancelled
        </p>
      )}
      <div className="space-y-8">
        <section className="space-y-4" data-testid="section-enrollments">
          <h2 className="text-lg font-semibold">Enrollments ({data.enrollments.length})</h2>
          {data.enrollments.map((enrollment: any) => {
            const pkg = packageMap.get(enrollment.packageId);
            const loc = locationMap.get(enrollment.locationId);
            const credits = data.creditLedger[enrollment.id] || [];
            const totalClassroom = pkg?.creditClassroom ?? 0;
            const totalDrive = pkg?.creditDrive ?? 0;
            // FIX-3: balances come from the credit ledger, not enrollment columns
            // (which don't exist, so this always showed 0).
            const progress = data.progress?.[enrollment.id];
            const remainClassroom = progress?.credits.classroom ?? 0;
            const remainDrive = progress?.credits.drive ?? 0;
            const components = progress?.components ?? [];

            return (
              <Card key={enrollment.id} data-testid={`card-enrollment-${enrollment.id}`}>
                <CardHeader className="flex flex-row items-start justify-between gap-4 pb-3">
                  <div className="min-w-0">
                    <CardTitle className="text-base" data-testid={`text-enrollment-package-${enrollment.id}`}>
                      {pkg?.name || (enrollment.packageId ? `Program #${enrollment.packageId}` : "Online Course")}
                    </CardTitle>
                    <p className="text-sm text-muted-foreground mt-1">
                      {loc?.name || "No location"} | Enrolled {formatDate(enrollment.createdAt)}
                      {enrollment.approvedAt && <> | Approved {formatDate(enrollment.approvedAt)}</>}
                    </p>
                  </div>
                  <Badge
                    variant={getStatusBadgeVariant(enrollment.status)}
                    className={getStatusBadgeClassName(enrollment.status)}
                    data-testid={`badge-enrollment-status-${enrollment.id}`}
                  >
                    {statusLabels[enrollment.status] || enrollment.status}
                  </Badge>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex items-center gap-6 flex-wrap">
                    {(totalClassroom > 0 || remainClassroom > 0) && (
                      <div className="flex items-center gap-2">
                        <BookOpen className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm">
                          Classroom: <span className="font-medium">{remainClassroom}</span>
                          {totalClassroom > 0 && <span className="text-muted-foreground"> / {totalClassroom}</span>}
                        </span>
                      </div>
                    )}
                    {(totalDrive > 0 || remainDrive > 0) && (
                      <div className="flex items-center gap-2">
                        <Car className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm">
                          Drive: <span className="font-medium">{remainDrive}</span>
                          {totalDrive > 0 && <span className="text-muted-foreground"> / {totalDrive}</span>}
                        </span>
                      </div>
                    )}
                    {pkg?.price != null && (
                      <div className="flex items-center gap-2">
                        <CreditCard className="h-4 w-4 text-muted-foreground" />
                        <span className="text-sm text-muted-foreground">${(pkg.price / 100).toFixed(2)}</span>
                      </div>
                    )}
                  </div>

                  {components.length > 0 && (
                    <div data-testid={`table-hours-${enrollment.id}`}>
                      <p className="text-xs font-medium text-muted-foreground mb-2">Hours</p>
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="text-left text-muted-foreground">
                              <th className="font-medium py-1 pr-3">Component</th>
                              <th className="font-medium py-1 pr-3 text-right">Required</th>
                              <th className="font-medium py-1 pr-3 text-right">Booked</th>
                              <th className="font-medium py-1 pr-3 text-right">Attended</th>
                              <th className="font-medium py-1 text-right">Remaining</th>
                            </tr>
                          </thead>
                          <tbody>
                            {components.map((c) => (
                              <tr key={c.type} className="border-t" data-testid={`row-hours-${enrollment.id}-${c.type}`}>
                                <td className="py-1 pr-3">{c.label || COMPONENT_LABELS[c.type] || c.type}</td>
                                <td className="py-1 pr-3 text-right">{c.requiredHours}</td>
                                <td className="py-1 pr-3 text-right">{c.bookedHours}</td>
                                <td className="py-1 pr-3 text-right">{c.attendedHours}</td>
                                <td className="py-1 text-right font-medium">{c.remainingHours}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {credits.length > 0 && (
                    <div>
                      <p className="text-xs font-medium text-muted-foreground mb-2">Hours history</p>
                      <div className="space-y-1.5">
                        {credits.slice(0, 5).map((entry: any) => (
                          <div key={entry.id} className="flex items-center justify-between text-sm border rounded-md px-3 py-2">
                            <div className="flex items-center gap-2">
                              {entry.delta > 0 ? (
                                <ArrowUp className="h-3.5 w-3.5 text-green-600 dark:text-green-400" />
                              ) : (
                                <ArrowDown className="h-3.5 w-3.5 text-destructive" />
                              )}
                              <span>
                                {entry.delta > 0 ? "+" : ""}{entry.delta} {entry.type}
                              </span>
                              <Badge variant="outline" className="text-xs">
                                {reasonLabels[entry.reason] || entry.reason}
                              </Badge>
                            </div>
                            <span className="text-xs text-muted-foreground">
                              {entry.createdAt ? formatDate(entry.createdAt) : ""}
                            </span>
                          </div>
                        ))}
                        {credits.length > 5 && (
                          <p className="text-xs text-muted-foreground text-center py-1">
                            + {credits.length - 5} more entries
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {tenantId && <BtwScheduler tenantId={tenantId} enrollmentId={enrollment.id} />}

                </CardContent>
              </Card>
            );
          })}
        </section>

        <section className="space-y-4" data-testid="section-lessons">
          <h2 className="text-lg font-semibold">Lessons and classes</h2>
          {(() => {
            const now = Date.now();
            const upcoming = data.bookings
              .filter((b: any) => b.status === "BOOKED" && b.session && new Date(b.session.startAt).getTime() >= now)
              .sort((a: any, b: any) => new Date(a.session.startAt).getTime() - new Date(b.session.startAt).getTime());
            const past = data.bookings.filter((b: any) => !upcoming.includes(b));
            return (
              <>
                <BookingsTable title="Upcoming" rows={upcoming} locationMap={locationMap} testId="table-student-upcoming" empty="Nothing booked." />
                <BookingsTable title="Past and cancelled" rows={past} locationMap={locationMap} testId="table-student-bookings" empty="No past lessons yet." />
              </>
            );
          })()}
        </section>

      </div>
      </TabsContent>

      <TabsContent value="payments" className="mt-0">
      <div className="space-y-8">
        {data.balance && (
        <section className="space-y-4" data-testid="section-payments">
          <h2 className="text-lg font-semibold">Payments</h2>
          <p className="text-sm text-muted-foreground" data-testid="text-balance-summary">
            Charged {money(data.balance.chargedCents)} · Paid {money(data.balance.paidCents)} ·{" "}
            <span className={data.balance.owedCents > 0 ? "text-destructive font-medium" : "font-medium"}>
              Owed {money(data.balance.owedCents)}
            </span>
          </p>
          {data.balance.owedCents > 0 && (
            <BalanceCash
              tenantId={tenantId!}
              owedCents={data.balance.owedCents}
              enrollments={data.enrollments
                .filter((e: any) => BALANCE_PAYABLE.has(e.status))
                .map((e: any) => ({ id: e.id, name: data.packages.find((p: any) => p.id === e.packageId)?.name ?? `Enrollment ${e.id}` }))}
              detailKey={["/api/tenants", tenantId, "students", userId, "detail"]}
            />
          )}
          {data.payments.length === 0 ? (
            <Card>
              <CardContent className="py-12 text-center text-muted-foreground">
                <CreditCard className="h-10 w-10 mx-auto mb-3 opacity-50" />
                <p className="text-base font-medium">No payments recorded</p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="p-0">
                <div className="overflow-x-auto">
                  <table className="w-full" data-testid="table-student-payments">
                    <thead>
                      <tr className="border-b text-left text-sm text-muted-foreground">
                        <th className="px-4 py-3 font-medium">Provider</th>
                        <th className="px-4 py-3 font-medium">Amount</th>
                        <th className="px-4 py-3 font-medium">Status</th>
                        <th className="px-4 py-3 font-medium hidden md:table-cell">Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.payments.map((payment: any) => (
                        <tr
                          key={payment.id}
                          className="border-b last:border-b-0"
                          data-testid={`row-payment-${payment.id}`}
                        >
                          <td className="px-4 py-3">
                            <span className="text-sm font-medium">{paymentMethodLabel(payment.provider)}</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className="text-sm font-medium">
                              ${((payment.amountCents || 0) / 100).toFixed(2)}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <Badge variant={payment.status === "COMPLETED" ? "default" : "outline"}>
                              {paymentStatusLabel(payment.status)}
                            </Badge>
                          </td>
                          <td className="px-4 py-3 hidden md:table-cell">
                            <span className="text-sm text-muted-foreground">
                              {payment.createdAt ? formatDate(payment.createdAt) : "--"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          )}
        </section>
        )}

        {data.balance && (
          <FeesSection
            tenantId={tenantId!}
            charges={data.charges ?? []}
            enrollments={data.enrollments.map((e: any) => ({ ...e, packageName: data.packages.find((p: any) => p.id === e.packageId)?.name }))}
            detailKey={["/api/tenants", tenantId, "students", userId, "detail"]}
          />
        )}

        {data.balance && data.enrollments.length > 0 && (
          <AddOnsSection
            tenantId={tenantId!}
            enrollments={data.enrollments.map((e: any) => ({ id: e.id, name: data.packages.find((p: any) => p.id === e.packageId)?.name ?? `Enrollment #${e.id}` }))}
            detailKey={["/api/tenants", tenantId, "students", userId, "detail"]}
          />
        )}

      </div>
      </TabsContent>

      <TabsContent value="forms" className="mt-0">
        {canEditContact && (
          <PrintFormsSection
            tenantId={tenantId!}
            studentKey={data.studentKey ?? userId!}
            enrollments={data.enrollments.map((e: any) => ({ id: e.id, name: data.packages.find((p: any) => p.id === e.packageId)?.name ?? `Enrollment #${e.id}` }))}
          />
        )}
      </TabsContent>

      <TabsContent value="notes" className="mt-0" data-testid="panel-student-notes">
        {data.enrollments.some((e: any) => e.notes) ? (
          <div className="space-y-3">
            {data.enrollments.filter((e: any) => e.notes).map((e: any) => (
              <Card key={e.id}>
                <CardHeader className="pb-2"><CardTitle className="text-sm">{packageMap.get(e.packageId)?.name ?? `Enrollment #${e.id}`}</CardTitle></CardHeader>
                <CardContent><p className="text-sm whitespace-pre-wrap" data-testid={`text-enrollment-notes-${e.id}`}>{e.notes}</p></CardContent>
              </Card>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No notes yet. Notes added to an enrollment show here.</p>
        )}
      </TabsContent>

      <TabsContent value="emails" className="mt-0" data-testid="panel-student-emails">
        {tenantId && data.emails && Object.keys(data.emails).length > 0 ? (
          <div className="space-y-4">
            {data.enrollments.filter((e: any) => data.emails?.[e.id]).map((e: any) => (
              <div key={e.id} className="space-y-2">
                {data.enrollments.length > 1 && <p className="text-sm font-medium">{packageMap.get(e.packageId)?.name ?? `Enrollment #${e.id}`}</p>}
                <EnrollmentEmailActivity
                  tenantId={tenantId}
                  enrollmentId={e.id}
                  emails={data.emails![e.id]}
                  detailsQueryKey={["/api/tenants", tenantId, "students", userId, "detail"]}
                />
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No emails sent to this student yet.</p>
        )}
      </TabsContent>
      </Tabs>
    </div>
  );
}

/** STU-5: what the office needs at a glance, with the three common actions. */
function ProfileSummary({ data, onTab, contactEmails }: { data: StudentDetailData; onTab: (t: string, toOwed?: boolean) => void; contactEmails: Array<string | null | undefined> }) {
  const live = data.enrollments.filter((e: any) => !["cancelled", "refunded", "expired"].includes(e.status));
  const now = Date.now();
  const next = data.bookings
    .filter((b: any) => b.status === "BOOKED" && b.session && new Date(b.session.startAt).getTime() >= now)
    .sort((a: any, b: any) => new Date(a.session.startAt).getTime() - new Date(b.session.startAt).getTime())[0];
  const hours = new Map<string, number>();
  for (const e of live) {
    for (const c of data.progress?.[e.id]?.components ?? []) {
      if (c.type === "ROAD_TEST") continue;
      hours.set(c.type, (hours.get(c.type) ?? 0) + Math.max(0, c.remainingHours));
    }
  }
  const main = live.find((e: any) => data.journeys?.[e.id]) ?? live[0];
  const journey = main ? data.journeys?.[main.id] : undefined;
  const roadTestRows = live.filter((e: any) => data.progress?.[e.id]?.components.some((c) => c.type === "ROAD_TEST"));
  const roadTest = roadTestRows.map((e: any) => data.roadTest?.[e.id]).find(Boolean);
  const roadTestTaken = roadTestRows.some((e: any) => data.progress?.[e.id]?.components.some((c) => c.type === "ROAD_TEST" && c.attendedHours > 0));
  const roadTestBooked = !roadTestTaken && data.bookings.some((b: any) => b.status === "BOOKED" && (b.componentType === "ROAD_TEST" || b.session?.type === "ROAD_TEST"));
  const owed = data.balance ? data.balance.owedCents + (data.balance.feesOwedCents ?? 0) : null;
  const driving = live.find((e: any) => (data.progress?.[e.id]?.components ?? []).some((c) => (c.type === "BTW_PRACTICE" || c.type === "BTW_OBSERVATION") && c.remainingHours > 0)) ?? main;
  const bookHref = driving ? `/admin/driving?enrollmentId=${driving.id}${driving.locationId ? `&locationId=${driving.locationId}` : ""}` : "/admin/driving";
  // S2: the main button follows where the student is: money owed first, then
  // driving hours to book, then a road test that's ready. Otherwise no main button.
  const drivingLeft = (hours.get("BTW_PRACTICE") ?? 0) + (hours.get("BTW_OBSERVATION") ?? 0) > 0;
  const roadTestToBook = !roadTestTaken && !roadTestBooked && !!roadTest?.eligible;
  const roadRow = roadTestRows.find((e: any) => data.roadTest?.[e.id]?.eligible) ?? roadTestRows[0];
  const roadHref = roadRow ? `/admin/driving?enrollmentId=${roadRow.id}${roadRow.locationId ? `&locationId=${roadRow.locationId}` : ""}` : "/admin/driving";
  const primary: "pay" | "book" | "road" | null = owed != null && owed > 0 ? "pay" : drivingLeft ? "book" : roadTestToBook ? "road" : null;
  const emails = Array.from(new Set(contactEmails.filter((x): x is string => !!x)));

  const Item = ({ label, children, testId }: { label: string; children: React.ReactNode; testId: string }) => (
    <div className="min-w-[140px]" data-testid={testId}>
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="text-sm font-medium mt-0.5">{children}</div>
    </div>
  );

  return (
    <Card className="mb-4" data-testid="card-student-summary">
      <CardContent className="py-4 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-x-8 gap-y-3">
          <Item label="Next lesson" testId="summary-next-lesson">
            {next ? `${formatDateTime(next.session.startAt)}` : <span className="text-muted-foreground font-normal">None booked</span>}
          </Item>
          <Item label="Hours left" testId="summary-hours-left">
            {hours.size === 0 ? <span className="text-muted-foreground font-normal">None</span>
              : Array.from(hours.entries()).map(([t, h]) => `${h}h ${(COMPONENT_LABELS[t] ?? t).toLowerCase()}`).join(" · ")}
          </Item>
          <Item label="Journey" testId="summary-journey">
            {journey ? (journey.complete ? "All steps done" : `Step ${journey.current} of ${journey.total}: ${journey.steps.find((x) => x.status === "now")?.label ?? ""}`) : <span className="text-muted-foreground font-normal">—</span>}
          </Item>
          {owed != null && (
            <Item label="Balance" testId="summary-balance">
              <span className={owed > 0 ? "text-destructive" : ""}>{owed > 0 ? `${money(owed)} owed` : "Paid up"}</span>
            </Item>
          )}
          {roadTestRows.length > 0 && (
            <Item label="Road test" testId="summary-road-test">
              {roadTestTaken ? "Taken" : roadTestBooked ? "Booked" : roadTest?.eligible ? "Ready to book" : "Not yet"}
            </Item>
          )}
        </div>
        <div className="flex gap-2 flex-wrap">
          {owed != null && owed > 0 && (
            <Button size="sm" variant={primary === "pay" ? "default" : "outline"} onClick={() => onTab("payments", true)} data-testid="button-summary-payment">Take payment</Button>
          )}
          {drivingLeft && (
            <Button size="sm" variant={primary === "book" ? "default" : "outline"} asChild data-testid="button-summary-book"><Link href={bookHref}>Book lesson</Link></Button>
          )}
          {roadTestToBook && (
            <Button size="sm" variant={primary === "road" ? "default" : "outline"} asChild data-testid="button-summary-road-test"><Link href={roadHref}>Book road test</Link></Button>
          )}
          {emails.length > 0 && (
            <Button size="sm" variant="outline" asChild data-testid="button-summary-email"><a href={`mailto:${emails.join(",")}`}>Email family</a></Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** DOC-1: print the school's forms filled for this student, and keep the signed scans. */
function PrintFormsSection({ tenantId, studentKey, enrollments }: {
  tenantId: number; studentKey: string; enrollments: Array<{ id: number; name: string }>;
}) {
  const { toast } = useToast();
  const key = ["/api/tenants", tenantId, "students", studentKey, "forms"];
  const { data } = useQuery<{
    offered: Record<number, Array<{ id: number; name: string }>>;
    history: Array<{ id: number; enrollmentId: number; templateNames: string[]; createdAt: string; signedFileUrl: string | null }>;
  }>({
    queryKey: key,
    queryFn: async () => (await fetch(`/api/tenants/${tenantId}/students/${encodeURIComponent(studentKey)}/forms`, { credentials: "include" })).json(),
  });
  const [picked, setPicked] = useState<Record<number, number[]>>({});
  const [printing, setPrinting] = useState<number | null>(null);
  const print = async (enrollmentId: number) => {
    const ids = picked[enrollmentId] ?? [];
    if (ids.length === 0) return;
    setPrinting(enrollmentId);
    // Open the tab now so the browser doesn't treat it as a pop-up.
    const tab = window.open("", "_blank");
    try {
      const res = await apiRequest("POST", `/api/tenants/${tenantId}/enrollments/${enrollmentId}/forms`, { templateIds: ids });
      const problems = Number(res.headers.get("X-Form-Problems") || 0);
      const blobUrl = URL.createObjectURL(await res.blob());
      if (tab) tab.location.href = blobUrl; else window.location.href = blobUrl;
      if (problems > 0) toast({ title: "Printed, with gaps", description: `${problems} mapped field(s) couldn't be filled. Check the form's mapping.` });
      queryClient.invalidateQueries({ queryKey: key });
    } catch (e) {
      tab?.close();
      toast({ title: "Couldn't fill the forms", description: apiErrorMessage(e), variant: "destructive" });
    } finally {
      setPrinting(null);
    }
  };
  const attach = useMutation({
    mutationFn: async ({ id, fileUrl }: { id: number; fileUrl: string }) => apiRequest("PUT", `/api/tenants/${tenantId}/form-generations/${id}/signed`, { fileUrl }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: key }); toast({ title: "Signed copy saved" }); },
    onError: (e) => toast({ title: "Not saved", description: apiErrorMessage(e), variant: "destructive" }),
  });
  if (!data) return null;
  const any = enrollments.some((e) => (data.offered[e.id] ?? []).length > 0);
  return (
    <section className="space-y-4" data-testid="section-forms">
      <h2 className="text-lg font-semibold">Forms</h2>
      {!any ? (
        <p className="text-sm text-muted-foreground">No forms set up yet. Add them under Forms.</p>
      ) : enrollments.filter((e) => (data.offered[e.id] ?? []).length > 0).map((e) => (
        <Card key={e.id}>
          <CardContent className="p-4 space-y-2">
            {enrollments.length > 1 && <p className="text-sm font-medium">{e.name}</p>}
            <div className="flex flex-wrap gap-3">
              {data.offered[e.id].map((t) => (
                <label key={t.id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" data-testid={`checkbox-form-${e.id}-${t.id}`}
                    checked={(picked[e.id] ?? []).includes(t.id)}
                    onChange={(ev) => setPicked({ ...picked, [e.id]: ev.target.checked ? [...(picked[e.id] ?? []), t.id] : (picked[e.id] ?? []).filter((x) => x !== t.id) })} />
                  {t.name}
                </label>
              ))}
            </div>
            <Button size="sm" onClick={() => print(e.id)} disabled={!(picked[e.id] ?? []).length || printing === e.id} data-testid={`button-print-forms-${e.id}`}>
              {printing === e.id ? "Filling…" : "Print forms"}
            </Button>
          </CardContent>
        </Card>
      ))}
      {data.history.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm font-medium">Printed</p>
          {data.history.map((h) => (
            <div key={h.id} className="flex items-center gap-2 flex-wrap text-sm" data-testid={`row-form-history-${h.id}`}>
              <span className="text-muted-foreground">{formatDate(h.createdAt)}</span>
              <span className="mr-auto">{h.templateNames.join(", ")}</span>
              {h.signedFileUrl ? (
                <a href={h.signedFileUrl} target="_blank" rel="noreferrer" className="underline">Signed copy</a>
              ) : (
                <ObjectUploader onUploaded={(u: string) => attach.mutate({ id: h.id, fileUrl: u })}>
                  <span data-testid={`button-upload-signed-${h.id}`}>Upload signed copy</span>
                </ObjectUploader>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** PERMIT-1: a permit photo the family sent; the date counts once the office confirms it. */
function PermitPhotoReview({ tenantId, sub, canReview, detailKey }: {
  tenantId: number; sub: NonNullable<StudentDetailData["permitSubmission"]>; canReview: boolean; detailKey: unknown[];
}) {
  const { toast } = useToast();
  const [date, setDate] = useState(sub.issuedAt);
  const [note, setNote] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const photo = `/api/tenants/${tenantId}/permit-submissions/${sub.id}/photo`;
  const review = useMutation({
    mutationFn: async (decision: "confirm" | "reject") =>
      apiRequest("POST", `/api/tenants/${tenantId}/permit-submissions/${sub.id}/review`, decision === "confirm" ? { decision, issuedAt: date } : { decision, note }),
    onSuccess: (_r, decision) => {
      queryClient.invalidateQueries({ queryKey: detailKey });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "today"] });
      toast({ title: decision === "confirm" ? "Permit confirmed" : "Sent back to the family" });
    },
    onError: (e: any) => toast({ title: "Not saved", description: apiErrorMessage(e), variant: "destructive" }),
  });
  return (
    <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-3" data-testid="card-permit-review">
      <p className="text-sm font-medium">Permit photo to check</p>
      <p className="text-xs text-muted-foreground">Sent by {sub.sentByEmail} on {formatDob(sub.createdAt.slice(0, 10))}. The issue date counts for the road test only after you confirm it.</p>
      <a href={photo} target="_blank" rel="noreferrer" className="block">
        <img src={photo} alt="Learner permit photo" className="max-h-64 rounded border bg-white object-contain" data-testid="img-permit-photo" />
      </a>
      {canReview && (
        <div className="flex items-center gap-2 flex-wrap text-sm">
          <span className="text-muted-foreground">Issued</span>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="h-8 w-[160px]" data-testid="input-permit-review-date" />
          <Button size="sm" onClick={() => review.mutate("confirm")} disabled={review.isPending || !date} data-testid="button-permit-confirm">Confirm permit</Button>
          {rejecting ? (
            <>
              <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why (the family sees this)" maxLength={300} className="h-8 w-[240px]" data-testid="input-permit-reject-note" />
              <Button size="sm" variant="outline" onClick={() => review.mutate("reject")} disabled={review.isPending} data-testid="button-permit-reject-send">Send back</Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setRejecting(true)} data-testid="button-permit-reject">Can't use it</Button>
          )}
        </div>
      )}
    </div>
  );
}

/** STU-3: the learner permit's issue date, which starts the holding period. */
function PermitIssuedRow({ tenantId, studentKey, value, canEdit, detailKey }: {
  tenantId: number; studentKey: string; value: string | null; canEdit: boolean; detailKey: unknown[];
}) {
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const save = useMutation({
    mutationFn: async () => apiRequest("PATCH", `/api/tenants/${tenantId}/students/${encodeURIComponent(studentKey)}/permit`, { permitIssuedAt: draft || null }),
    onSuccess: () => { setEditing(false); queryClient.invalidateQueries({ queryKey: detailKey }); toast({ title: "Permit date saved" }); },
    onError: (e: any) => toast({ title: "Not saved", description: apiErrorMessage(e), variant: "destructive" }),
  });
  return (
    <div className="mt-3 flex items-center gap-2 flex-wrap text-sm" data-testid="row-permit-issued">
      <span className="text-muted-foreground">Permit issued:</span>
      {editing ? (
        <>
          <Input type="date" value={draft} onChange={(e) => setDraft(e.target.value)} className="h-8 w-[160px]" data-testid="input-permit-issued" />
          <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-permit-issued-save">Save</Button>
          <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button>
        </>
      ) : (
        <>
          <span className="font-medium" data-testid="text-permit-issued">{value ? formatDob(value) : "Not on file"}</span>
          {canEdit && (
            <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => { setDraft(value ?? ""); setEditing(true); }} data-testid="button-permit-issued-edit">
              <Pencil className="h-3.5 w-3.5" />
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** STU-2: the journey per active enrollment, with step overrides for the office. */
function ProfileJourneys({ tenantId, data, canOverride, detailKey }: {
  tenantId: number; data: StudentDetailData; canOverride: boolean; detailKey: unknown[];
}) {
  const { toast } = useToast();
  const override = useMutation({
    mutationFn: async (v: { enrollmentId: number; step: string; done: boolean | null; note: string }) =>
      apiRequest("PUT", `/api/tenants/${tenantId}/enrollments/${v.enrollmentId}/journey/${v.step}`, { done: v.done, note: v.note }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: detailKey }); toast({ title: "Step updated" }); },
    onError: (e) => toast({ title: "Not saved", description: apiErrorMessage(e), variant: "destructive" }),
  });
  const rows = data.enrollments.filter((e: any) => data.journeys?.[e.id] && !["cancelled", "refunded"].includes(e.status));
  if (rows.length === 0) return null;
  const packageName = (e: any) => data.packages.find((p: any) => p.id === e.packageId)?.name ?? null;
  return (
    <>
      {rows.map((e: any) => (
        <JourneyCard key={e.id} title="Journey" journey={{ ...data.journeys![e.id], packageName: rows.length > 1 ? packageName(e) : null }}
          onOverride={canOverride ? (step, done, note) => override.mutate({ enrollmentId: e.id, step, done, note }) : undefined} />
      ))}
    </>
  );
}

/** STU-3: one line per enrollment with a road test: ready, or what's left. */
function RoadTestReadiness({ data }: { data: StudentDetailData }) {
  const rows = data.enrollments.filter((e: any) =>
    data.roadTest?.[e.id] && data.progress?.[e.id]?.components.some((c) => c.type === "ROAD_TEST"));
  if (rows.length === 0) return null;
  const packageName = (e: any) => data.packages.find((p: any) => p.id === e.packageId)?.name ?? `Enrollment #${e.id}`;
  return (
    <div className="mt-4 space-y-2" data-testid="section-road-test">
      <p className="text-sm font-medium">Road test</p>
      {rows.map((e: any) => {
        const r = data.roadTest![e.id]!;
        return (
          <div key={e.id} className="rounded-md border p-3 text-sm" data-testid={`road-test-${e.id}`}>
            <div className="flex items-center gap-2 flex-wrap">
              <Badge variant={r.eligible ? "default" : "outline"} data-testid={`badge-road-test-${e.id}`}>{r.eligible ? "Eligible" : "Not eligible yet"}</Badge>
              {rows.length > 1 && <span className="text-muted-foreground">{packageName(e)}</span>}
              {!r.eligible && r.eligibleFrom && <span className="text-muted-foreground">Eligible from {formatDob(r.eligibleFrom)} if the rest is done</span>}
            </div>
            {r.outstanding.length > 0 && (
              <ul className="mt-2 space-y-0.5">
                {r.outstanding.map((x) => (
                  <li key={x.code} className="text-destructive">{x.label}: {x.detail}</li>
                ))}
              </ul>
            )}
            {r.completed.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">Done: {r.completed.map((x) => x.label.toLowerCase()).join(", ")}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}

const CHARGE_LABELS: Record<StudentChargeRow["type"], string> = {
  NO_SHOW: "No-show",
  LATE_CANCEL: "Late cancel",
  LATE_RESCHEDULE: "Late reschedule",
  MANUAL: "Charge",
};

/** SHOP-1: extra hours bought for an enrollment, and selling one at the desk. */
function AddOnsSection({ tenantId, enrollments, detailKey }: {
  tenantId: number; enrollments: Array<{ id: number; name: string }>; detailKey: unknown[];
}) {
  return (
    <section className="space-y-3" data-testid="section-add-ons">
      <h2 className="text-lg font-semibold">Extra hours</h2>
      {enrollments.map((e) => (
        <AddOnsFor key={e.id} tenantId={tenantId} enrollment={e} detailKey={detailKey} showName={enrollments.length > 1} />
      ))}
    </section>
  );
}

function AddOnsFor({ tenantId, enrollment, detailKey, showName }: {
  tenantId: number; enrollment: { id: number; name: string }; detailKey: unknown[]; showName: boolean;
}) {
  const { toast } = useToast();
  const key = [`/api/tenants/${tenantId}/enrollments/${enrollment.id}/add-ons`];
  const { data } = useQuery<{
    addOns: Array<{ packageId: number; name: string; priceCents: number }>;
    purchased: Array<{ id: number; packageName: string; amountCents: number; appliedAt: string | null }>;
  }>({ queryKey: key });
  const [selling, setSelling] = useState<{ packageId: number; name: string; priceCents: number } | null>(null);
  const [receiver, setReceiver] = useState("");
  const sell = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/tenants/${tenantId}/enrollments/${enrollment.id}/add-ons/record-cash`, {
      packageId: selling!.packageId, receiverName: receiver || undefined,
    }),
    onSuccess: () => {
      toast({ title: "Hours added", description: `${selling!.name} is on ${enrollment.name}.` });
      setSelling(null); setReceiver("");
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({ queryKey: detailKey });
    },
    onError: (e) => toast({ title: "Not recorded", description: apiErrorMessage(e), variant: "destructive" }),
  });
  const offers = data?.addOns ?? [];
  const bought = data?.purchased ?? [];
  if (offers.length === 0 && bought.length === 0) return null;
  return (
    <Card data-testid={`card-add-ons-${enrollment.id}`}>
      <CardContent className="p-4 space-y-2 text-sm">
        {showName && <p className="font-medium">{enrollment.name}</p>}
        {bought.map((b) => (
          <div key={b.id} className="flex gap-2 text-muted-foreground" data-testid={`row-add-on-${b.id}`}>
            <span className="mr-auto">{b.packageName}</span>
            <span>{money(b.amountCents)}</span>
            {b.appliedAt && <span>{formatDate(b.appliedAt)}</span>}
          </div>
        ))}
        {offers.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {offers.map((o) => (
              <Button key={o.packageId} size="sm" variant="outline" onClick={() => setSelling(o)} data-testid={`button-sell-add-on-${enrollment.id}-${o.packageId}`}>
                Sell {o.name} ({money(o.priceCents)})
              </Button>
            ))}
          </div>
        )}
      </CardContent>
      <Dialog open={!!selling} onOpenChange={(o) => !o && setSelling(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Took {selling ? money(selling.priceCents) : ""} cash for {selling?.name}</DialogTitle>
            <DialogDescription>The hours are added to {enrollment.name} right away.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label>Received by (optional)</Label>
            <Input value={receiver} onChange={(e) => setReceiver(e.target.value)} placeholder="Front desk" />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSelling(null)}>Cancel</Button>
            <Button onClick={() => sell.mutate()} disabled={sell.isPending} data-testid="button-confirm-sell-add-on">Record cash sale</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** FEE-1: fees owed, paid and waived, with waive / add / take cash. */
// Same statuses the server lets a balance be paid on (server/shop/charges.ts).
const BALANCE_PAYABLE = new Set(["confirmed", "active", "in_progress", "awaiting_approval", "completed"]);

/** Cash at the office toward the program balance; the family can also pay it by card. */
function BalanceCash({ tenantId, owedCents, enrollments, detailKey }: {
  tenantId: number; owedCents: number; enrollments: { id: number; name: string }[]; detailKey: unknown[];
}) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [enrollmentId, setEnrollmentId] = useState<number | undefined>(enrollments[0]?.id);
  const [amount, setAmount] = useState((owedCents / 100).toFixed(2));
  const [receiver, setReceiver] = useState("");
  const cents = Math.round(Number(amount) * 100);
  const take = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/tenants/${tenantId}/enrollments/${enrollmentId}/balance/record-cash`, {
      amountCents: cents, receiverName: receiver.trim() || null,
    })).json(),
    onSuccess: (r: any) => {
      setOpen(false);
      queryClient.invalidateQueries({ queryKey: detailKey });
      toast({ title: `Cash ${money(cents)} recorded`, description: r?.owedCents > 0 ? `${money(r.owedCents)} still owed on this program.` : "This program is paid up." });
    },
    onError: (e: any) => toast({ title: "Not recorded", description: apiErrorMessage(e), variant: "destructive" }),
  });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="text-balance-how-to-pay">
      <span className="flex-1 min-w-[12rem]">The family can pay this by card from their account, or you can take cash here.</span>
      {enrollments.length > 0 && (
        <Button size="sm" onClick={() => { setAmount((owedCents / 100).toFixed(2)); setOpen(true); }} data-testid="button-balance-cash">
          <Wallet className="h-4 w-4 mr-1" /> Take cash
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Take cash toward the program</DialogTitle>
            <DialogDescription>Records a completed cash payment. {money(owedCents)} is owed in total.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {enrollments.length > 1 && (
              <div className="space-y-1">
                <Label>Program</Label>
                <select className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={enrollmentId} onChange={(e) => setEnrollmentId(Number(e.target.value))} data-testid="select-balance-enrollment">
                  {enrollments.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="balance-cash-amount">Amount ($)</Label>
              <Input id="balance-cash-amount" type="number" inputMode="decimal" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="input-balance-cash-amount" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="balance-cash-receiver">Taken by (optional)</Label>
              <Input id="balance-cash-receiver" value={receiver} onChange={(e) => setReceiver(e.target.value)} placeholder="Your name" data-testid="input-balance-cash-receiver" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={() => take.mutate()} disabled={take.isPending || !enrollmentId || !(cents > 0)} data-testid="button-balance-cash-confirm">
              {take.isPending ? "Recording…" : `Took ${cents > 0 ? money(cents) : ""} cash`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FeesSection({ tenantId, charges, enrollments, detailKey }: {
  tenantId: number; charges: StudentChargeRow[]; enrollments: any[]; detailKey: unknown[];
}) {
  const { toast } = useToast();
  const [waiving, setWaiving] = useState<StudentChargeRow | null>(null);
  const [note, setNote] = useState("");
  const [adding, setAdding] = useState(false);
  const [add, setAdd] = useState({ enrollmentId: enrollments[0]?.id as number | undefined, amount: "", description: "", email: true });
  const refresh = () => queryClient.invalidateQueries({ queryKey: detailKey });
  const fail = (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" });
  const waive = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/tenants/${tenantId}/charges/${waiving!.id}/waive`, { note }),
    onSuccess: () => { setWaiving(null); setNote(""); refresh(); toast({ title: "Fee waived" }); },
    onError: fail,
  });
  const create = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/tenants/${tenantId}/enrollments/${add.enrollmentId}/charges`, {
      amountCents: Math.round(Number(add.amount) * 100), description: add.description, sendEmail: add.email,
    }),
    onSuccess: () => { setAdding(false); setAdd({ ...add, amount: "", description: "" }); refresh(); toast({ title: "Charge added" }); },
    onError: fail,
  });
  const cash = useMutation({
    mutationFn: async (enrollmentId: number) => apiRequest("POST", `/api/tenants/${tenantId}/enrollments/${enrollmentId}/charges/record-cash`, {}),
    onSuccess: () => { refresh(); toast({ title: "Cash payment recorded" }); },
    onError: fail,
  });
  const owedByEnrollment = new Map<number, number>();
  for (const c of charges) if (c.status === "OWED") owedByEnrollment.set(c.enrollmentId, (owedByEnrollment.get(c.enrollmentId) ?? 0) + c.amountCents);
  const owed = Array.from(owedByEnrollment.values()).reduce((a, b) => a + b, 0);

  return (
    <section className="space-y-4" data-testid="section-fees">
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="text-lg font-semibold mr-auto">Fees</h2>
        {Array.from(owedByEnrollment.entries()).map(([enrollmentId, cents]) => (
          <Button key={enrollmentId} size="sm" variant="outline" onClick={() => cash.mutate(enrollmentId)} disabled={cash.isPending} data-testid={`button-fees-cash-${enrollmentId}`}>
            Took {money(cents)} cash
          </Button>
        ))}
        <Button size="sm" variant="outline" onClick={() => setAdding(true)} disabled={enrollments.length === 0} data-testid="button-fee-add">Add charge</Button>
      </div>
      <p className="text-sm text-muted-foreground" data-testid="text-fees-owed">
        {owed > 0 ? <span className="text-destructive font-medium">Owes {money(owed)} in fees</span> : "No fees owed."}
      </p>
      {charges.length > 0 && (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full" data-testid="table-student-fees">
                <thead>
                  <tr className="border-b text-left text-sm text-muted-foreground">
                    <th className="px-4 py-3 font-medium">Fee</th>
                    <th className="px-4 py-3 font-medium">Amount</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium hidden md:table-cell">Date</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {charges.map((c) => (
                    <tr key={c.id} className="border-b last:border-b-0" data-testid={`row-fee-${c.id}`}>
                      <td className="px-4 py-3 text-sm">
                        <span className="font-medium">{CHARGE_LABELS[c.type]}</span>
                        {c.description && <span className="text-muted-foreground"> · {c.description}</span>}
                        {c.status === "WAIVED" && c.note && <div className="text-xs text-muted-foreground">Waived: {c.note}</div>}
                      </td>
                      <td className="px-4 py-3 text-sm font-medium">{money(c.amountCents)}</td>
                      <td className="px-4 py-3">
                        <Badge variant={c.status === "OWED" ? "destructive" : c.status === "PAID" ? "default" : "outline"}>{c.status.toLowerCase()}</Badge>
                      </td>
                      <td className="px-4 py-3 hidden md:table-cell text-sm text-muted-foreground">{formatDate(c.createdAt)}</td>
                      <td className="px-4 py-3 text-right">
                        {c.status === "OWED" && (
                          <Button size="sm" variant="ghost" onClick={() => setWaiving(c)} data-testid={`button-fee-waive-${c.id}`}>Waive</Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!waiving} onOpenChange={(o) => !o && setWaiving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Waive {waiving ? money(waiving.amountCents) : ""} fee</DialogTitle>
            <DialogDescription>The note is kept with the fee so others can see why.</DialogDescription>
          </DialogHeader>
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why it's waived" data-testid="input-fee-waive-note" />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setWaiving(null)}>Cancel</Button>
            <Button onClick={() => waive.mutate()} disabled={!note.trim() || waive.isPending} data-testid="button-fee-waive-confirm">Waive</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a charge</DialogTitle>
            <DialogDescription>For anything not covered by a program, such as a replacement certificate.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {enrollments.length > 1 && (
              <div className="space-y-1">
                <Label>Enrollment</Label>
                <select className="w-full h-9 rounded-md border bg-background px-2 text-sm" value={add.enrollmentId}
                  onChange={(e) => setAdd({ ...add, enrollmentId: Number(e.target.value) })} data-testid="select-fee-enrollment">
                  {enrollments.map((e: any) => <option key={e.id} value={e.id}>{e.packageName ?? `Enrollment #${e.id}`}</option>)}
                </select>
              </div>
            )}
            <div className="space-y-1">
              <Label htmlFor="fee-amount">Amount ($)</Label>
              <Input id="fee-amount" type="number" min={0} step="0.01" value={add.amount} onChange={(e) => setAdd({ ...add, amount: e.target.value })} data-testid="input-fee-amount" />
            </div>
            <div className="space-y-1">
              <Label htmlFor="fee-desc">What it's for</Label>
              <Input id="fee-desc" value={add.description} onChange={(e) => setAdd({ ...add, description: e.target.value })} data-testid="input-fee-description" />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={add.email} onChange={(e) => setAdd({ ...add, email: e.target.checked })} /> Email the student
            </label>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
            <Button onClick={() => create.mutate()} disabled={!(Number(add.amount) > 0) || !add.description.trim() || create.isPending} data-testid="button-fee-add-confirm">Add</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function BookingsTable({
  title,
  rows,
  locationMap,
  testId,
  empty,
}: {
  title: string;
  rows: any[];
  locationMap: Map<any, any>;
  testId: string;
  empty: string;
}) {
  return (
    <div className="space-y-2">
      <h3 className="text-sm font-medium text-muted-foreground">{title} ({rows.length})</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground italic">{empty}</p>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full table-stack" data-testid={testId}>
                <thead>
                  <tr className="border-b text-left text-sm text-muted-foreground">
                    <th className="px-4 py-3 font-medium">Lesson</th>
                    <th className="px-4 py-3 font-medium">Type</th>
                    <th className="px-4 py-3 font-medium">Date & Time</th>
                    <th className="px-4 py-3 font-medium hidden md:table-cell">Instructor</th>
                    <th className="px-4 py-3 font-medium hidden md:table-cell">Vehicle</th>
                    <th className="px-4 py-3 font-medium hidden lg:table-cell">Location</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((booking: any) => {
                    const session = booking.session;
                    const loc = session ? locationMap.get(session.locationId) : null;
                    return (
                      <tr key={booking.id} className="border-b last:border-b-0" data-testid={`row-booking-${booking.id}`}>
                        <td className="px-4 py-3">
                          {session ? (
                            <Link
                              href={
                                booking.packageId && booking.offeringId
                                  ? `/admin/packages/${booking.packageId}/cohorts/${booking.offeringId}/sessions/${session.id}`
                                  : `/admin/sessions/${session.id}`
                              }
                              className="text-sm font-medium hover:underline text-foreground"
                              data-testid={`link-session-${session.id}`}
                            >
                              {sessionTitle(session)}
                            </Link>
                          ) : (
                            <span className="text-sm text-muted-foreground">Lesson</span>
                          )}
                        </td>
                        <td data-label="Type" className="px-4 py-3">
                          <Badge variant="outline" className="text-xs">
                            {COMPONENT_LABELS[booking.componentType] || session?.type || "N/A"}
                          </Badge>
                        </td>
                        <td data-label="When" className="px-4 py-3">
                          {session ? (
                            <div>
                              <p className="text-sm">{formatDate(session.startAt)}</p>
                              <p className="text-xs text-muted-foreground">
                                {formatTime(session.startAt)} - {formatTime(session.endAt)}
                              </p>
                            </div>
                          ) : (
                            <span className="text-sm text-muted-foreground">--</span>
                          )}
                        </td>
                        <td data-label="Instructor" className="px-4 py-3 hidden md:table-cell text-sm" data-testid={`text-booking-instructor-${booking.id}`}>
                          {booking.instructorName || <span className="text-muted-foreground">--</span>}
                        </td>
                        <td data-label="Vehicle" className="px-4 py-3 hidden md:table-cell text-sm" data-testid={`text-booking-vehicle-${booking.id}`}>
                          {booking.vehicleName || <span className="text-muted-foreground">--</span>}
                        </td>
                        <td data-label="Location" className="px-4 py-3 hidden lg:table-cell">
                          <span className="text-sm text-muted-foreground">{loc?.name || "--"}</span>
                        </td>
                        <td data-label="Status" className="px-4 py-3">
                          <Badge variant={getBookingBadgeVariant(booking.status)}>
                            {bookingStatusLabels[booking.status] || booking.status}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function ContactRow({
  icon: Icon,
  label,
  value,
  href,
  testId,
}: {
  icon: any;
  label: string;
  value: string;
  href?: string;
  testId: string;
}) {
  const empty = !value || value.trim() === "";
  return (
    <div className="flex items-start gap-2 text-sm">
      <Icon className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        {empty ? (
          <p className="text-sm text-muted-foreground italic" data-testid={testId}>Not on file</p>
        ) : href ? (
          <a href={href} className="text-sm hover:underline break-all" data-testid={testId}>{value}</a>
        ) : (
          <p className="text-sm break-all" data-testid={testId}>{value}</p>
        )}
      </div>
    </div>
  );
}

function EditContactDialog({
  open,
  onOpenChange,
  tenantId,
  enrollmentId,
  studentUserId,
  initial,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  tenantId: number;
  enrollmentId: number;
  studentUserId: string | undefined;
  initial: ContactFields;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const [form, setForm] = useState<ContactFields>(initial);

  // Re-seed when reopened with new initial values
  const initialKey = JSON.stringify(initial);
  const [seededKey, setSeededKey] = useState(initialKey);
  if (open && seededKey !== initialKey) {
    setForm(initial);
    setSeededKey(initialKey);
  }

  const isoDob = (() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(form.dateOfBirth || "");
    return m ? `${m[1]}-${m[2]}-${m[3]}` : "";
  })();

  const mutation = useMutation({
    mutationFn: async (payload: Partial<ContactFields>) => {
      return apiRequest("PATCH", `/api/tenants/${tenantId}/enrollments/${enrollmentId}`, payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "students", studentUserId, "detail"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "enrollments"] });
      onSaved();
    },
    onError: (err: any) => {
      toast({
        title: "Could not save changes",
        description: err?.message || "Please try again.",
        variant: "destructive",
      });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const payload: Record<string, string | null> = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      email: form.email.trim(),
      phone: form.phone.trim() || null,
      dateOfBirth: form.dateOfBirth.trim() || null,
      parentName: form.parentName.trim() || null,
      parentEmail: form.parentEmail.trim() || null,
      parentPhone: form.parentPhone.trim() || null,
    };
    mutation.mutate(payload);
  };

  const set = (k: keyof ContactFields) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm(prev => ({ ...prev, [k]: e.target.value }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit contact information</DialogTitle>
          <DialogDescription>
            Updates apply to the student's most recent enrollment record.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground font-medium mb-2">Student</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="contact-firstName">First name</Label>
                <Input id="contact-firstName" value={form.firstName} onChange={set("firstName")} data-testid="input-contact-firstName" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="contact-lastName">Last name</Label>
                <Input id="contact-lastName" value={form.lastName} onChange={set("lastName")} data-testid="input-contact-lastName" />
              </div>
              <div className="space-y-1 col-span-2">
                <Label htmlFor="contact-email">Email</Label>
                <Input id="contact-email" type="email" value={form.email} onChange={set("email")} data-testid="input-contact-email" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="contact-phone">Phone</Label>
                <Input id="contact-phone" value={form.phone} onChange={set("phone")} data-testid="input-contact-phone" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="contact-dob">Date of birth</Label>
                <Input id="contact-dob" type="date" value={isoDob} onChange={set("dateOfBirth")} data-testid="input-contact-dob" />
              </div>
            </div>
          </div>
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground font-medium mb-2">
              Parent / Guardian <span className="normal-case font-normal text-muted-foreground">(leave blank for adult students)</span>
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1 col-span-2">
                <Label htmlFor="contact-parentName">Parent name</Label>
                <Input id="contact-parentName" value={form.parentName} onChange={set("parentName")} data-testid="input-contact-parentName" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="contact-parentEmail">Parent email</Label>
                <Input id="contact-parentEmail" type="email" value={form.parentEmail} onChange={set("parentEmail")} data-testid="input-contact-parentEmail" />
              </div>
              <div className="space-y-1">
                <Label htmlFor="contact-parentPhone">Parent phone</Label>
                <Input id="contact-parentPhone" value={form.parentPhone} onChange={set("parentPhone")} data-testid="input-contact-parentPhone" />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} data-testid="button-cancel-contact">
              Cancel
            </Button>
            <Button type="submit" disabled={mutation.isPending} data-testid="button-save-contact">
              {mutation.isPending ? "Saving..." : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
