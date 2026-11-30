// INS-1: the instructor's phone-first home. My day (today and the next 7
// days, attendance, hours left, lesson note), My availability and My students.
// INS-2: marking a no-show records the school's no-show fee for the office.

import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Link } from "wouter";
import { formatInTimeZone } from "date-fns-tz";
import { Car, Check, Clock, MapPin, Phone, UserX } from "lucide-react";
import { useTenant } from "@/lib/tenant-context";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { InstructorTabBar } from "@/components/instructor-tab-bar";

interface Hours { classroom: number; drive: number }
interface DayStudent { bookingId: number; enrollmentId: number; studentKey: string; name: string; phone: string | null; status: string; hoursLeft: Hours; note: string | null }
interface DaySession { id: number; type: string; startAt: string; endAt: string; locationName: string | null; vehicleName: string | null; students: DayStudent[] }
interface MyStudent { enrollmentId: number; studentKey: string; name: string; phone: string | null; hoursLeft: Hours; lastLessonAt: string | null; nextLessonAt: string | null; lastNote: string | null }
interface MyDay { timezone: string; from: string; sessions: DaySession[]; students: MyStudent[] }

const TYPE_LABELS: Record<string, string> = {
  CLASSROOM: "Class", DRIVE: "Lesson", BTW_PRACTICE: "Driving lesson", BTW_OBSERVATION: "Observation",
  BTW_PAIR: "Pair lesson", ROAD_TEST: "Road test",
};
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const hoursLine = (h: Hours, type: string) => type === "CLASSROOM" ? `${h.classroom}h classroom left` : `${h.drive}h driving left`;

type Tab = "day" | "students";

export default function MyDayPage() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const [tab, setTabState] = useState<Tab>(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "students" ? "students" : "day");
  const setTab = (t: Tab) => {
    setTabState(t);
    const url = new URL(window.location.href);
    if (t === "students") url.searchParams.set("tab", "students"); else url.searchParams.delete("tab");
    window.history.replaceState(null, "", url.pathname + url.search);
  };
  const key = ["/api/tenants", tenantId, "instructor", "my-day"];
  const { data, isLoading } = useQuery<MyDay>({ queryKey: key, enabled: !!tenantId });

  return (
    <div className="p-4 pb-24 sm:p-6 md:pb-6 max-w-2xl mx-auto space-y-4">
      <div className="hidden md:inline-flex rounded-md border p-0.5" role="tablist" data-testid="tabs-my-day">
        <Button size="sm" variant={tab === "day" ? "secondary" : "ghost"} role="tab" aria-selected={tab === "day"} onClick={() => setTab("day")} data-testid="tab-my-day">My day</Button>
        <Link href="/admin/instructor-availability"><Button size="sm" variant="ghost" data-testid="tab-my-availability">My availability</Button></Link>
        <Button size="sm" variant={tab === "students" ? "secondary" : "ghost"} role="tab" aria-selected={tab === "students"} onClick={() => setTab("students")} data-testid="tab-my-students">My students</Button>
      </div>
      {isLoading || !data ? (
        <div className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div>
      ) : tab === "day" ? (
        <DayList data={data} tenantId={tenantId!} queryKey={key} />
      ) : (
        <StudentList data={data} />
      )}
      <InstructorTabBar
        active={tab}
        onSelect={(t) => {
          if (t === "availability") return false;
          setTab(t);
          window.scrollTo({ top: 0 });
          return true;
        }}
      />
    </div>
  );
}

function DayList({ data, tenantId, queryKey }: { data: MyDay; tenantId: number; queryKey: unknown[] }) {
  const tz = data.timezone;
  const days = useMemo(() => {
    const today = formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
    const tomorrow = formatInTimeZone(new Date(Date.now() + 86400_000), tz, "yyyy-MM-dd");
    const m = new Map<string, DaySession[]>();
    for (const s of data.sessions) {
      const d = formatInTimeZone(new Date(s.startAt), tz, "yyyy-MM-dd");
      m.set(d, [...(m.get(d) ?? []), s]);
    }
    if (!m.has(today)) m.set(today, []);
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([d, list]) => ({
      d, list,
      label: d === today ? "Today" : d === tomorrow ? "Tomorrow" : formatInTimeZone(new Date(list[0]?.startAt ?? `${d}T12:00:00Z`), tz, "EEEE, MMM d"),
    }));
  }, [data, tz]);

  return (
    <div className="space-y-5">
      {days.map(({ d, label, list }) => (
        <section key={d} className="space-y-2" data-testid={`day-${d}`}>
          <h2 className="text-lg font-semibold">{label}</h2>
          {list.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing booked.</p>
          ) : list.map((s) => <SessionCard key={s.id} s={s} tz={tz} tenantId={tenantId} queryKey={queryKey} />)}
        </section>
      ))}
    </div>
  );
}

function SessionCard({ s, tz, tenantId, queryKey }: { s: DaySession; tz: string; tenantId: number; queryKey: unknown[] }) {
  const past = new Date(s.startAt) <= new Date();
  return (
    <Card data-testid={`card-my-session-${s.id}`}>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <div className="font-medium flex items-center gap-2">
              <Clock className="h-4 w-4 text-muted-foreground" />
              {formatInTimeZone(new Date(s.startAt), tz, "h:mm a")} to {formatInTimeZone(new Date(s.endAt), tz, "h:mm a")}
            </div>
            <div className="text-xs text-muted-foreground flex items-center gap-3 flex-wrap mt-1">
              <span>{TYPE_LABELS[s.type] ?? s.type}</span>
              {s.locationName && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" />{s.locationName}</span>}
              {s.vehicleName && <span className="flex items-center gap-1"><Car className="h-3 w-3" />{s.vehicleName}</span>}
            </div>
          </div>
        </div>
        {s.students.length === 0 ? (
          <p className="text-sm text-muted-foreground">No students booked.</p>
        ) : s.students.map((st) => <StudentRow key={st.bookingId} st={st} type={s.type} canMark={past} tenantId={tenantId} queryKey={queryKey} />)}
      </CardContent>
    </Card>
  );
}

function StudentRow({ st, type, canMark, tenantId, queryKey }: { st: DayStudent; type: string; canMark: boolean; tenantId: number; queryKey: unknown[] }) {
  const { toast } = useToast();
  const [note, setNote] = useState(st.note ?? "");
  useEffect(() => setNote(st.note ?? ""), [st.note]);

  const mark = useMutation({
    mutationFn: async (status: "ATTENDED" | "NO_SHOW") =>
      (await apiRequest("PATCH", `/api/tenants/${tenantId}/bookings/${st.bookingId}/attendance`, { status })).json(),
    onSuccess: (res: any, status) => {
      queryClient.invalidateQueries({ queryKey });
      if (status === "NO_SHOW") {
        toast({
          title: `${st.name} marked as no-show`,
          description: res?.fee?.amountCents ? `A ${money(res.fee.amountCents)} no-show fee is recorded. The office will take or waive it.` : undefined,
        });
      } else toast({ title: `${st.name} attended` });
    },
    onError: (e: Error) => toast({ title: e.message || "Failed to update attendance", variant: "destructive" }),
  });
  const save = useMutation({
    mutationFn: async () => apiRequest("PATCH", `/api/tenants/${tenantId}/bookings/${st.bookingId}/note`, { note }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey }); toast({ title: "Note saved" }); },
    onError: () => toast({ title: "Failed to save note", variant: "destructive" }),
  });

  return (
    <div className="rounded-md border p-3 space-y-2" data-testid={`my-student-${st.bookingId}`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <div className="font-medium">{st.name}</div>
          <div className="text-xs text-muted-foreground">{hoursLine(st.hoursLeft, type)}</div>
        </div>
        <div className="flex items-center gap-2">
          {st.phone && <a href={`tel:${st.phone}`} aria-label={`Call ${st.name}`}><Button size="icon" variant="outline" className="h-9 w-9"><Phone className="h-4 w-4" /></Button></a>}
          {st.status === "ATTENDED" && <Badge variant="secondary" data-testid={`badge-attended-${st.bookingId}`}>Attended</Badge>}
          {st.status === "NO_SHOW" && <Badge variant="destructive" data-testid={`badge-no-show-${st.bookingId}`}>No-show</Badge>}
        </div>
      </div>
      {canMark && (
        <div className="grid grid-cols-2 gap-2">
          <Button className="h-11" variant={st.status === "ATTENDED" ? "default" : "outline"} disabled={mark.isPending || st.status === "ATTENDED"}
            onClick={() => mark.mutate("ATTENDED")} data-testid={`button-attended-${st.bookingId}`}><Check className="h-4 w-4 mr-1" />Attended</Button>
          <Button className="h-11" variant={st.status === "NO_SHOW" ? "destructive" : "outline"} disabled={mark.isPending || st.status === "NO_SHOW"}
            onClick={() => mark.mutate("NO_SHOW")} data-testid={`button-no-show-${st.bookingId}`}><UserX className="h-4 w-4 mr-1" />No-show</Button>
        </div>
      )}
      <div className="space-y-1">
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Lesson note: what went well, what to work on next"
          className="min-h-[60px] text-sm" maxLength={2000} data-testid={`input-note-${st.bookingId}`} />
        {note !== (st.note ?? "") ? (
          <Button size="sm" variant="secondary" disabled={save.isPending} onClick={() => save.mutate()} data-testid={`button-save-note-${st.bookingId}`}>
            {save.isPending ? "Saving…" : "Save note"}
          </Button>
        ) : st.note ? (
          <p className="flex items-center gap-1 text-xs text-muted-foreground" data-testid={`text-note-saved-${st.bookingId}`}>
            <Check className="h-3 w-3" /> Note saved
          </p>
        ) : null}
      </div>
    </div>
  );
}

function StudentList({ data }: { data: MyDay }) {
  const tz = data.timezone;
  const when = (iso: string | null) => (iso ? formatInTimeZone(new Date(iso), tz, "EEE, MMM d") : null);
  if (data.students.length === 0) return <p className="text-sm text-muted-foreground">No students in the last 60 days or the next week.</p>;
  return (
    <div className="space-y-2">
      {data.students.map((s) => (
        <Card key={s.enrollmentId} data-testid={`card-my-student-${s.enrollmentId}`}>
          <CardContent className="p-4 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <div className="font-medium">{s.name}</div>
              {s.phone && <a href={`tel:${s.phone}`} className="text-sm text-muted-foreground flex items-center gap-1"><Phone className="h-3 w-3" />{s.phone}</a>}
            </div>
            <div className="text-xs text-muted-foreground">
              {s.hoursLeft.drive}h driving and {s.hoursLeft.classroom}h classroom left
              {s.nextLessonAt ? ` · next ${when(s.nextLessonAt)}` : " · nothing booked"}
              {s.lastLessonAt ? ` · last ${when(s.lastLessonAt)}` : ""}
            </div>
            {s.lastNote && <p className="text-sm border-l-2 pl-2 mt-1">{s.lastNote}</p>}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
