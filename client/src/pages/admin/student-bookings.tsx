import { useTenant } from "@/lib/tenant-context";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import {
  Calendar,
  Clock,
  MapPin,
  User,
  BookOpen,
  XCircle,
  CheckCircle,
} from "lucide-react";
import { useState, useMemo } from "react";
import type { Location } from "@shared/schema";
import { JourneyCard, type JourneyView } from "@/components/journey-card";

interface EnrichedEnrollment {
  id: number;
  packageId: number;
  status: string;
  package?: { name: string } | null;
  creditClassroom: number;
  creditDrive: number;
}

interface AvailableSession {
  id: number;
  type: string;
  startAt: string;
  endAt: string;
  capacity: number;
  bookedCount: number;
  locationId: number | null;
  instructorId: string | null;
  instructorName?: string;
  locationName?: string;
}

interface StudentBooking {
  id: number;
  status: string;
  sessionId: number;
  enrollmentId: number;
  session?: {
    id: number;
    type: string;
    startAt: string;
    endAt: string;
    locationId: number | null;
    instructorId: string | null;
    instructorName?: string;
    locationName?: string;
  };
}

function formatSessionDateTime(startAt: string, endAt: string): string {
  const start = new Date(startAt);
  const end = new Date(endAt);
  const dayStr = start.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
  const startTime = start.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  const endTime = end.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
  return `${dayStr} \u2022 ${startTime} - ${endTime}`;
}

export default function StudentBookingsPage() {
  const { currentTenant } = useTenant();
  const { toast } = useToast();
  const tenantId = currentTenant?.tenant.id;

  const [selectedEnrollmentId, setSelectedEnrollmentId] = useState<string>("");
  const [filterType, setFilterType] = useState("ALL");
  const [filterLocation, setFilterLocation] = useState("ALL");

  const { data: enrollments = [], isLoading: enrollmentsLoading } = useQuery<EnrichedEnrollment[]>({
    queryKey: ["/api/tenants", tenantId, "student", "enrollments"],
    enabled: !!tenantId,
  });

  const { data: availableSessions = [], isLoading: sessionsLoading } = useQuery<AvailableSession[]>({
    queryKey: ["/api/tenants", tenantId, "student", "available-sessions"],
    enabled: !!tenantId,
  });

  const { data: studentBookings = [], isLoading: bookingsLoading } = useQuery<StudentBooking[]>({
    queryKey: ["/api/tenants", tenantId, "student", "bookings"],
    enabled: !!tenantId,
  });

  const { data: locations = [] } = useQuery<Location[]>({
    queryKey: ["/api/tenants", tenantId, "locations"],
    enabled: !!tenantId,
  });

  const selectedEnrollment = useMemo(() => {
    if (!selectedEnrollmentId) return enrollments.length === 1 ? enrollments[0] : null;
    return enrollments.find((e) => String(e.id) === selectedEnrollmentId) || null;
  }, [enrollments, selectedEnrollmentId]);

  const effectiveEnrollmentId = selectedEnrollment?.id;

  const filteredSessions = useMemo(() => {
    return availableSessions.filter((s) => {
      if (filterType !== "ALL" && s.type !== filterType) return false;
      if (filterLocation !== "ALL" && String(s.locationId) !== filterLocation) return false;
      return true;
    });
  }, [availableSessions, filterType, filterLocation]);

  const sortedBookings = useMemo(() => {
    return [...studentBookings].sort((a, b) => {
      const dateA = a.session?.startAt ? new Date(a.session.startAt).getTime() : 0;
      const dateB = b.session?.startAt ? new Date(b.session.startAt).getTime() : 0;
      return dateA - dateB;
    });
  }, [studentBookings]);

  const bookMutation = useMutation({
    mutationFn: async ({ sessionId, enrollmentId }: { sessionId: number; enrollmentId: number }) => {
      return apiRequest("POST", `/api/tenants/${tenantId}/bookings`, { sessionId, enrollmentId });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "student", "available-sessions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "student", "bookings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "student", "enrollments"] });
      toast({ title: "Session booked!" });
    },
    onError: (error: Error) => {
      toast({ title: error.message || "Failed to book session", variant: "destructive" });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (bookingId: number) => {
      return apiRequest("POST", `/api/tenants/${tenantId}/bookings/${bookingId}/cancel`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "student", "bookings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "student", "available-sessions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "student", "enrollments"] });
      toast({ title: "Booking cancelled. Credits will be restored if within the cancellation window." });
    },
    onError: (error: Error) => {
      toast({ title: error.message || "Failed to cancel booking", variant: "destructive" });
    },
  });

  if (!currentTenant) {
    return <div className="p-6 text-muted-foreground">Select a school first.</div>;
  }

  const cancellationWindowHours = currentTenant.tenant.cancellationWindowHours ?? 24;

  const getTypeBadge = (type: string) => {
    if (type === "CLASSROOM") return <Badge variant="default">CLASSROOM</Badge>;
    return <Badge variant="secondary">DRIVE</Badge>;
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "BOOKED": return <Badge variant="default">BOOKED</Badge>;
      case "CANCELLED": return <Badge variant="destructive">CANCELLED</Badge>;
      case "ATTENDED": return <Badge variant="outline">ATTENDED</Badge>;
      case "NO_SHOW": return <Badge variant="destructive">NO_SHOW</Badge>;
      default: return <Badge variant="outline">{status}</Badge>;
    }
  };

  const canBook = (sessionType: string) => {
    if (!selectedEnrollment) return false;
    if (sessionType === "CLASSROOM") return selectedEnrollment.creditClassroom > 0;
    if (sessionType === "DRIVE") return selectedEnrollment.creditDrive > 0;
    return false;
  };

  return (
    <div className="p-6">
      <Tabs defaultValue="available">
        <div className="flex items-center justify-between gap-4 flex-wrap mb-6">
          <h1 className="text-2xl font-bold" data-testid="text-page-title">Book a Session</h1>
          <TabsList>
            <TabsTrigger value="available" data-testid="tab-available-sessions">Available Sessions</TabsTrigger>
            <TabsTrigger value="bookings" data-testid="tab-my-bookings">My Bookings</TabsTrigger>
            <TabsTrigger value="driving" data-testid="tab-book-driving">Book driving</TabsTrigger>
          </TabsList>
        </div>

        {tenantId && <StudentJourneys tenantId={tenantId} />}
        {tenantId && <FeesOwedBanner tenantId={tenantId} />}
        {tenantId && <BuyMore tenantId={tenantId} />}

        <TabsContent value="available">
          {enrollmentsLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : enrollments.length === 0 ? (
            <Card>
              <CardContent className="p-6">
                <p className="text-muted-foreground" data-testid="text-no-enrollments">
                  You don't have any active enrollments. Contact your driving school to get started.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {enrollments.length > 1 && (
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-muted-foreground">Enrollment:</span>
                  <Select
                    value={selectedEnrollmentId || (enrollments.length === 1 ? String(enrollments[0].id) : "")}
                    onValueChange={setSelectedEnrollmentId}
                  >
                    <SelectTrigger className="w-[280px]" data-testid="select-enrollment">
                      <SelectValue placeholder="Select enrollment" />
                    </SelectTrigger>
                    <SelectContent>
                      {enrollments.map((e) => (
                        <SelectItem key={e.id} value={String(e.id)}>
                          {e.package?.name || `Enrollment #${e.id}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {selectedEnrollment && (
                <div className="flex items-center gap-2 flex-wrap" data-testid="credit-summary">
                  <BookOpen className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm font-medium">{selectedEnrollment.package?.name || "Package"}</span>
                  <Badge variant="outline">Classroom Credits: {selectedEnrollment.creditClassroom} remaining</Badge>
                  <Badge variant="outline">Drive Credits: {selectedEnrollment.creditDrive} remaining</Badge>
                </div>
              )}

              <div className="flex items-center gap-2 flex-wrap">
                <Select value={filterType} onValueChange={setFilterType}>
                  <SelectTrigger className="w-[140px]" data-testid="filter-type">
                    <SelectValue placeholder="Type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Types</SelectItem>
                    <SelectItem value="CLASSROOM">Classroom</SelectItem>
                    <SelectItem value="DRIVE">Drive</SelectItem>
                  </SelectContent>
                </Select>
                <Select value={filterLocation} onValueChange={setFilterLocation}>
                  <SelectTrigger className="w-[180px]" data-testid="filter-location">
                    <SelectValue placeholder="Location" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Locations</SelectItem>
                    {locations.map((loc) => (
                      <SelectItem key={loc.id} value={String(loc.id)}>
                        {loc.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {sessionsLoading ? (
                <div className="space-y-4">
                  <Skeleton className="h-32 w-full" />
                  <Skeleton className="h-32 w-full" />
                </div>
              ) : filteredSessions.length === 0 ? (
                <Card>
                  <CardContent className="p-6">
                    <p className="text-muted-foreground" data-testid="text-no-sessions">
                      No available sessions match your filters.
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-3">
                  {filteredSessions.map((session) => (
                    <Card key={session.id} data-testid={`card-session-${session.id}`}>
                      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 pb-2">
                        <div className="space-y-1">
                          {getTypeBadge(session.type)}
                          <CardTitle className="text-base mt-1" data-testid={`text-session-date-${session.id}`}>
                            <div className="flex items-center gap-1 flex-wrap">
                              <Calendar className="h-4 w-4 text-muted-foreground" />
                              {formatSessionDateTime(session.startAt, session.endAt)}
                            </div>
                          </CardTitle>
                        </div>
                        <AlertDialog>
                          <AlertDialogTrigger asChild>
                            <Button
                              disabled={!canBook(session.type) || bookMutation.isPending}
                              data-testid={`button-book-session-${session.id}`}
                            >
                              Book
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Book this session?</AlertDialogTitle>
                              <AlertDialogDescription>
                                This will use 1 {session.type.toLowerCase()} credit.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction
                                onClick={() => {
                                  if (effectiveEnrollmentId) {
                                    bookMutation.mutate({ sessionId: session.id, enrollmentId: effectiveEnrollmentId });
                                  }
                                }}
                                data-testid={`button-confirm-book-${session.id}`}
                              >
                                Confirm
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </CardHeader>
                      <CardContent>
                        <div className="flex flex-col gap-1 text-sm text-muted-foreground">
                          <div className="flex items-center gap-1 flex-wrap">
                            <User className="h-4 w-4" />
                            <span data-testid={`text-session-instructor-${session.id}`}>
                              {session.instructorName || "Instructor TBD"}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 flex-wrap">
                            <MapPin className="h-4 w-4" />
                            <span data-testid={`text-session-location-${session.id}`}>
                              {session.locationName || "Location TBD"}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 flex-wrap">
                            <Clock className="h-4 w-4" />
                            <span data-testid={`text-session-spots-${session.id}`}>
                              {session.capacity - session.bookedCount} of {session.capacity} spots available
                            </span>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="driving">
          {tenantId && <DrivingSlots tenantId={tenantId} enrollments={enrollments} bookings={sortedBookings} />}
        </TabsContent>

        <TabsContent value="bookings">
          {bookingsLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : sortedBookings.length === 0 ? (
            <Card>
              <CardContent className="p-6">
                <p className="text-muted-foreground" data-testid="text-no-bookings">
                  You haven't booked any sessions yet.
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              {sortedBookings.map((booking) => (
                <Card key={booking.id} data-testid={`card-booking-${booking.id}`}>
                  <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 pb-2">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        {booking.session && getTypeBadge(booking.session.type)}
                        {getStatusBadge(booking.status)}
                      </div>
                      {booking.session && (
                        <CardTitle className="text-base mt-1" data-testid={`text-booking-date-${booking.id}`}>
                          <div className="flex items-center gap-1 flex-wrap">
                            <Calendar className="h-4 w-4 text-muted-foreground" />
                            {formatSessionDateTime(booking.session.startAt, booking.session.endAt)}
                          </div>
                        </CardTitle>
                      )}
                    </div>
                    {booking.status === "BOOKED" && (
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button
                            size="icon"
                            variant="ghost"
                            data-testid={`button-cancel-booking-${booking.id}`}
                          >
                            <XCircle className="h-4 w-4" />
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>Cancel this booking?</AlertDialogTitle>
                            <AlertDialogDescription>
                              Credits will be restored if cancelled more than {cancellationWindowHours} hours before the session.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>Keep Booking</AlertDialogCancel>
                            <AlertDialogAction
                              onClick={() => cancelMutation.mutate(booking.id)}
                              data-testid={`button-confirm-cancel-${booking.id}`}
                            >
                              Cancel Booking
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    )}
                  </CardHeader>
                  {booking.session && (
                    <CardContent>
                      <div className="flex flex-col gap-1 text-sm text-muted-foreground">
                        <div className="flex items-center gap-1 flex-wrap">
                          <User className="h-4 w-4" />
                          <span data-testid={`text-booking-instructor-${booking.id}`}>
                            {booking.session.instructorName || "Instructor TBD"}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 flex-wrap">
                          <MapPin className="h-4 w-4" />
                          <span data-testid={`text-booking-location-${booking.id}`}>
                            {booking.session.locationName || "Location TBD"}
                          </span>
                        </div>
                      </div>
                    </CardContent>
                  )}
                </Card>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** FEE-1: what the student (or a parent's student) owes, with Pay now. */
const SLOT_LABELS: Record<string, string> = {
  BTW_PRACTICE: "Driving lesson", BTW_OBSERVATION: "Observation", BTW_PAIR: "Shared driving lesson", ROAD_TEST: "Road test",
};

interface OpenSlot {
  id: number; kind: "SLOT" | "PAIR_SEAT"; componentType: string; startAt: string; endAt: string; hours: number; instructorName: string;
}

/** SCH-4: book (or move a lesson to) a time the school published. */
function DrivingSlots({ tenantId, enrollments, bookings }: { tenantId: number; enrollments: EnrichedEnrollment[]; bookings: StudentBooking[] }) {
  const { toast } = useToast();
  const [chosen, setChosen] = useState<string>("");
  const [moving, setMoving] = useState<string>("");
  const enrollmentId = chosen ? Number(chosen) : enrollments[0]?.id;
  const key = ["/api/tenants", tenantId, "student", "slots", enrollmentId];
  const { data, isLoading } = useQuery<{
    blocked: { code: string; message: string } | null;
    limits: { bookAheadDays: number; minNoticeHours: number; maxFutureBookings: number; futureBookings: number };
    remainingHours: Record<string, number>;
    slots: OpenSlot[];
  }>({
    queryKey: key,
    queryFn: async () => (await fetch(`/api/tenants/${tenantId}/student/slots?enrollmentId=${enrollmentId}`, { credentials: "include" })).json(),
    enabled: !!enrollmentId,
  });
  const movable = bookings.filter((b) => b.enrollmentId === enrollmentId && b.status === "BOOKED" && b.session
    && b.session.type !== "CLASSROOM" && new Date(b.session.startAt) > new Date());
  const book = useMutation({
    mutationFn: async (slotId: number) => (await apiRequest("POST", `/api/tenants/${tenantId}/student/slots/${slotId}/book`, {
      enrollmentId, ...(moving ? { rescheduleBookingId: Number(moving) } : {}),
    })).json(),
    onSuccess: (r: any) => {
      for (const k of ["slots", "bookings", "enrollments", "journeys", "charges"]) queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "student", k] });
      setMoving("");
      toast({ title: r.rescheduled ? "Lesson moved" : "Lesson booked", description: r.rescheduled?.fee ? "A late-change fee applies." : undefined });
    },
    onError: (e: Error) => toast({ title: "Not booked", description: e.message, variant: "destructive" }),
  });

  if (enrollments.length === 0) return <p className="text-sm text-muted-foreground">No enrollments yet.</p>;
  const groups = new Map<string, OpenSlot[]>();
  for (const sl of data?.slots ?? []) {
    const d = new Date(sl.startAt).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    groups.set(d, [...(groups.get(d) ?? []), sl]);
  }
  const hoursLeft = Object.entries(data?.remainingHours ?? {})
    .filter(([t]) => t in SLOT_LABELS && t !== "BTW_PAIR")
    .map(([t, h]) => `${SLOT_LABELS[t].toLowerCase()} ${h}h`).join(", ");
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        {enrollments.length > 1 && (
          <Select value={String(enrollmentId ?? "")} onValueChange={(v) => { setChosen(v); setMoving(""); }}>
            <SelectTrigger className="w-64" data-testid="select-slot-enrollment"><SelectValue /></SelectTrigger>
            <SelectContent>{enrollments.map((e) => <SelectItem key={e.id} value={String(e.id)}>{e.package?.name ?? `Enrollment #${e.id}`}</SelectItem>)}</SelectContent>
          </Select>
        )}
        {movable.length > 0 && (
          <Select value={moving || "none"} onValueChange={(v) => setMoving(v === "none" ? "" : v)}>
            <SelectTrigger className="w-72" data-testid="select-slot-move"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Book a new lesson</SelectItem>
              {movable.map((b) => (
                <SelectItem key={b.id} value={String(b.id)}>Move my {new Date(b.session!.startAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} lesson</SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {data && (
        <p className="text-sm text-muted-foreground">
          {hoursLeft ? `Hours left: ${hoursLeft}. ` : ""}Book up to {data.limits.bookAheadDays} days ahead, at least {data.limits.minNoticeHours}h before the start, {data.limits.maxFutureBookings} upcoming at a time.
        </p>
      )}
      {isLoading ? <Skeleton className="h-24" /> : data?.blocked ? (
        <Card><CardContent className="p-4 text-sm" data-testid="text-slots-blocked">{data.blocked.message}</CardContent></Card>
      ) : groups.size === 0 ? (
        <Card><CardContent className="p-4 text-sm text-muted-foreground" data-testid="text-no-slots">No open times right now. Check back soon, or call the office.</CardContent></Card>
      ) : (
        <div className="space-y-3">
          {Array.from(groups).map(([d, list]) => (
            <Card key={d}>
              <CardHeader className="pb-2"><CardTitle className="text-base">{d}</CardTitle></CardHeader>
              <CardContent className="grid gap-2 sm:grid-cols-2">
                {list.map((sl) => (
                  <div key={sl.id} className="flex items-center gap-2 rounded-md border p-2 text-sm" data-testid={`slot-${sl.id}`}>
                    <div className="mr-auto">
                      <div className="font-medium">
                        {new Date(sl.startAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })} to {new Date(sl.endAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {SLOT_LABELS[sl.componentType] ?? sl.componentType}{sl.kind === "PAIR_SEAT" ? " (1 seat left)" : ""} with {sl.instructorName}
                      </div>
                    </div>
                    <Button size="sm" disabled={book.isPending} onClick={() => book.mutate(sl.id)} data-testid={`button-book-slot-${sl.id}`}>
                      {moving ? "Move here" : "Book"}
                    </Button>
                  </div>
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

/** STU-2: where I am (or each linked student is), and what to do next. */
function StudentJourneys({ tenantId }: { tenantId: number }) {
  const { data } = useQuery<{ journeys: JourneyView[] }>({ queryKey: ["/api/tenants", tenantId, "student", "journeys"] });
  const journeys = data?.journeys ?? [];
  if (journeys.length === 0) return null;
  const names = new Set(journeys.map((j) => j.studentName));
  return (
    <div className={journeys.length > 1 ? "grid gap-4 md:grid-cols-2" : ""}>
      {journeys.map((j) => (
        <JourneyCard key={j.enrollmentId} journey={j}
          title={names.size > 1 ? j.studentName ?? "Progress" : "Your progress"} />
      ))}
    </div>
  );
}

/** SHOP-1: buy more hours (or a road test) for an enrollment I already have. */
function BuyMore({ tenantId }: { tenantId: number }) {
  const { data } = useQuery<{ journeys: JourneyView[] }>({ queryKey: ["/api/tenants", tenantId, "student", "journeys"] });
  const journeys = data?.journeys ?? [];
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  return (
    <>
      {params.get("addOnPaid") && (
        <Card className="mb-6" data-testid="banner-add-on-paid">
          <CardContent className="p-4 text-sm">Thanks. Your hours are added as soon as the payment is confirmed, usually within a minute.</CardContent>
        </Card>
      )}
      {journeys.map((j) => (
        <BuyMoreCard key={j.enrollmentId} tenantId={tenantId} journey={j} showName={journeys.length > 1} />
      ))}
    </>
  );
}

function BuyMoreCard({ tenantId, journey, showName }: { tenantId: number; journey: JourneyView; showName: boolean }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const { data } = useQuery<{ addOns: Array<{ packageId: number; name: string; description: string | null; priceCents: number }> }>({
    queryKey: [`/api/tenants/${tenantId}/student/add-ons?enrollmentId=${journey.enrollmentId}`],
  });
  const buy = useMutation({
    mutationFn: async (packageId: number) =>
      (await apiRequest("POST", `/api/tenants/${tenantId}/student/add-ons/checkout`, { enrollmentId: journey.enrollmentId, packageId })).json(),
    onSuccess: (r: { redirectUrl: string }) => { window.location.href = r.redirectUrl; },
    onError: (e: any) => toast({ title: "Can't pay online", description: e?.message, variant: "destructive" }),
  });
  const addOns = data?.addOns ?? [];
  if (addOns.length === 0) return null;
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  const hint = journey.suggestion;
  const who = showName && journey.studentName ? journey.studentName : "";
  if (!hint && !open) {
    return (
      <div className="mb-4 text-sm">
        <Button variant="ghost" size="sm" className="px-2 h-7 text-primary" onClick={() => setOpen(true)} data-testid={`button-buy-more-${journey.enrollmentId}`}>
          Buy more hours{who ? ` for ${who}` : ""}
        </Button>
      </div>
    );
  }
  return (
    <Card className="mb-6" data-testid={`card-buy-more-${journey.enrollmentId}`}>
      <CardContent className="p-4 space-y-3 text-sm">
        <p className="font-medium">{hint ? hint.message : "Buy more"}{who ? ` (${who})` : ""}</p>
        {addOns.map((a) => (
          <div key={a.packageId} className="flex items-center gap-3 flex-wrap">
            <span className="mr-auto">
              {a.name}
              {a.description && <span className="block text-xs text-muted-foreground">{a.description}</span>}
            </span>
            <span className="tabular-nums">{money(a.priceCents)}</span>
            <Button size="sm" variant={hint?.packageId === a.packageId ? "default" : "outline"} disabled={buy.isPending}
              onClick={() => buy.mutate(a.packageId)} data-testid={`button-buy-add-on-${journey.enrollmentId}-${a.packageId}`}>
              Buy
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function FeesOwedBanner({ tenantId }: { tenantId: number }) {
  const { toast } = useToast();
  const params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  const { data } = useQuery<{ charges: Array<{ id: number; enrollmentId: number; amountCents: number; status: string; type: string; description: string | null }>; owedCents: number }>({
    queryKey: ["/api/tenants", tenantId, "student", "charges"],
    enabled: !!tenantId,
  });
  const pay = useMutation({
    mutationFn: async (enrollmentId: number) =>
      (await apiRequest("POST", `/api/tenants/${tenantId}/student/charges/checkout`, { enrollmentId })).json(),
    onSuccess: (r: { redirectUrl: string }) => { window.location.href = r.redirectUrl; },
    onError: (e: any) => toast({ title: "Can't pay online", description: e?.message, variant: "destructive" }),
  });
  const owed = (data?.charges ?? []).filter((c) => c.status === "OWED");
  if (params.get("feesPaid") && owed.length > 0) {
    return (
      <Card className="mb-6" data-testid="banner-fees-processing">
        <CardContent className="p-4 text-sm">Thanks. Your payment is being confirmed; this page updates in a minute.</CardContent>
      </Card>
    );
  }
  if (owed.length === 0) return null;
  const byEnrollment = new Map<number, number>();
  for (const c of owed) byEnrollment.set(c.enrollmentId, (byEnrollment.get(c.enrollmentId) ?? 0) + c.amountCents);
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  const label = (t: string) => (t === "NO_SHOW" ? "No-show" : t === "MANUAL" ? "Charge" : "Late change");
  return (
    <Card className="mb-6 border-destructive" data-testid="banner-fees-owed">
      <CardContent className="p-4 flex items-center gap-3 flex-wrap text-sm">
        <span className="font-medium mr-auto">
          You owe {money(data!.owedCents)} in fees.
          <span className="block text-xs text-muted-foreground font-normal">
            {owed.map((c) => `${label(c.type)}${c.description ? ` (${c.description})` : ""}: ${money(c.amountCents)}`).join(" · ")}
          </span>
        </span>
        {Array.from(byEnrollment.entries()).map(([enrollmentId, cents]) => (
          <Button key={enrollmentId} size="sm" onClick={() => pay.mutate(enrollmentId)} disabled={pay.isPending} data-testid={`button-pay-fees-${enrollmentId}`}>
            Pay {byEnrollment.size > 1 ? money(cents) : "now"}
          </Button>
        ))}
      </CardContent>
    </Card>
  );
}
