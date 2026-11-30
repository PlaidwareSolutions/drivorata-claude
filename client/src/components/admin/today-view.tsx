// TODAY-1: the office work queue, oldest first, one main action per line.
// SETUP-1: a first-run checklist while anything a school needs is missing.

import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { formatDistanceToNowStrict } from "date-fns";
import { CheckCircle2, Circle, Loader2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useLocationFilter } from "@/lib/location-filter-context";

interface StudentRef { enrollmentId: number; studentKey: string; name: string; locationId: number | null }
interface TodayQueue {
  approvals: Array<StudentRef & { programName: string | null; since: string }>;
  cash: Array<{ paymentId: number; name: string; amountCents: number; since: string }>;
  unconfirmedCards: number;
  noShowFees: Array<StudentRef & { chargeId: number; amountCents: number; since: string }>;
  permitsToCheck?: Array<StudentRef & { submissionId: number; issuedAt: string; since: string }>;
  roadTestReady: StudentRef[];
  needsLesson: Array<StudentRef & { hoursLeft: number }>;
  sessions: Array<{ id: number; type: string; startAt: string; endAt: string; locationId: number | null; instructorName: string | null; students: string[]; bookedCount: number; capacity: number }>;
  setup: Array<{ key: string; label: string; done: boolean; href: string }>;
}

const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ago = (iso: string) => formatDistanceToNowStrict(new Date(iso), { addSuffix: true });
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const profileHref = (key: string) => `/admin/students/${encodeURIComponent(key)}`;
export const lessonsHref = (s: StudentRef) =>
  `/admin/driving?enrollmentId=${s.enrollmentId}${s.locationId ? `&locationId=${s.locationId}` : ""}`;

const SESSION_WORDS: Record<string, string> = {
  CLASSROOM: "Class", DRIVE: "Lesson", BTW_PRACTICE: "Lesson", BTW_OBSERVATION: "Observation", BTW_PAIR: "Pair lesson", ROAD_TEST: "Road test",
};

export function TodayView({ tenantId, children }: { tenantId: number; children?: ReactNode }) {
  const { data: unread } = useQuery<{ count: number }>({
    queryKey: ["/api/tenants", tenantId, "contact-submissions", "unread-count"],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/contact-submissions/unread-count`, { credentials: "include" });
      if (!res.ok) return { count: 0 };
      return res.json();
    },
  });
  const unreadMessages = unread?.count ?? 0;
  const { selectedLocationId } = useLocationFilter();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const key = ["/api/tenants", tenantId, "today", selectedLocationId ?? "all"];
  const { data, isLoading } = useQuery<TodayQueue>({
    queryKey: key,
    queryFn: async () => {
      const qs = selectedLocationId ? `?locationId=${selectedLocationId}` : "";
      const res = await fetch(`/api/tenants/${tenantId}/today${qs}`, { credentials: "include" });
      if (!res.ok) throw new Error("Couldn't load today");
      return res.json();
    },
    refetchInterval: 60_000,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] });

  const approve = useMutation({
    mutationFn: async (s: StudentRef) => {
      await apiRequest("POST", `/api/tenants/${tenantId}/enrollments/${s.enrollmentId}/approve`, {});
      return s;
    },
    onSuccess: (s) => {
      refresh();
      toast({ title: `${s.name} approved`, description: "Pick a time for the first lesson." });
      navigate(lessonsHref(s));
    },
    onError: (e: any) => toast({ title: "Could not approve", description: e?.message, variant: "destructive" }),
  });
  const confirmCash = useMutation({
    mutationFn: (paymentId: number) => apiRequest("POST", `/api/tenants/${tenantId}/payments/${paymentId}/confirm-cash`, {}),
    onSuccess: () => { refresh(); toast({ title: "Cash confirmed", description: "The enrollment is paid, and the student can now book lessons." }); },
    onError: (e: any) => toast({ title: "Could not confirm the cash", description: e?.message, variant: "destructive" }),
  });

  // A1: a brand-new school (nothing set up) opens the guided setup once.
  const brandNew = !!data && data.setup.every((s) => !s.done || s.key === "classGroups");
  useEffect(() => {
    if (!brandNew) return;
    const k = `drivorata:setup-opened:${tenantId}`;
    try {
      if (localStorage.getItem(k)) return;
      localStorage.setItem(k, "1");
    } catch { return; }
    navigate("/admin/setup");
  }, [brandNew, tenantId, navigate]);

  if (isLoading || !data) {
    return <div className="space-y-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}</div>;
  }

  const missing = data.setup.filter((s) => !s.done);
  const queueEmpty = !data.approvals.length && !data.cash.length && !data.unconfirmedCards && !data.noShowFees.length
    && !data.permitsToCheck?.length && !data.roadTestReady.length && !data.needsLesson.length;

  return (
    <div className="space-y-4" data-testid="today-view">
      {missing.length > 0 && (
        <Card data-testid="card-setup-checklist">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Finish setting up</CardTitle>
            <CardDescription>{data.setup.length - missing.length} of {data.setup.length} done. Students can book once these are in place.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            <Button asChild size="sm" className="mb-2" data-testid="button-open-setup"><Link href="/admin/setup">Open the step-by-step setup</Link></Button>
            {data.setup.map((s) => (
              <Link key={s.key} href={s.href} className="flex items-center gap-2 text-sm py-1 hover:underline" data-testid={`setup-${s.key}`}>
                {s.done ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
                <span className={s.done ? "text-muted-foreground line-through" : ""}>{s.label}</span>
              </Link>
            ))}
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 space-y-4">
          {queueEmpty && (
            <Card><CardContent className="py-8 text-center text-sm text-muted-foreground" data-testid="text-queue-empty">Nothing waiting. New work shows up here.</CardContent></Card>
          )}

          {/* ST4: website contact-form messages nobody has opened yet. */}
          <Section title="Messages to answer" hint="Sent from the contact form on your website" count={unreadMessages} testId="messages">
            <div className="flex items-center justify-between gap-3 py-2">
              <p className="text-sm">{unreadMessages} unread message{unreadMessages === 1 ? "" : "s"}</p>
              <Button asChild size="sm" variant="outline"><Link href="/admin/messages" data-testid="link-today-messages">Open messages</Link></Button>
            </div>
          </Section>

          <Section title="Waiting for approval" hint="Paid, waiting for the office" count={data.approvals.length} testId="approvals">
            {data.approvals.map((a) => (
              <Row key={a.enrollmentId} who={a} sub={`${a.programName ?? "Program"} · paid ${ago(a.since)}`} testId={`approval-${a.enrollmentId}`}>
                <ConfirmButton
                  label="Approve and schedule"
                  question={`Approve ${a.name} for ${a.programName ?? "this program"}?`}
                  detail="The family is emailed their next step. Then pick a time for the first lesson."
                  yes="Approve"
                  busy={approve.isPending && approve.variables?.enrollmentId === a.enrollmentId}
                  disabled={approve.isPending}
                  onConfirm={() => approve.mutate(a)}
                  testId={`button-approve-${a.enrollmentId}`}
                />
              </Row>
            ))}
          </Section>

          <Section title="Payments to check" hint="Cash to confirm, card payments not yet confirmed" count={data.cash.length + (data.unconfirmedCards ? 1 : 0)} testId="payments">
            {data.cash.map((c) => (
              <div key={c.paymentId} className="flex items-center justify-between gap-3 py-2" data-testid={`cash-${c.paymentId}`}>
                <div className="min-w-0"><p className="text-sm font-medium truncate">{c.name}</p><p className="text-xs text-muted-foreground">Cash {money(c.amountCents)} · {ago(c.since)}</p></div>
                <ConfirmButton
                  label="Confirm cash"
                  question={`Took ${money(c.amountCents)} cash from ${c.name}?`}
                  detail="This marks the payment as received and can't be undone here."
                  yes={`Yes, ${money(c.amountCents)} received`}
                  busy={confirmCash.isPending && confirmCash.variables === c.paymentId}
                  disabled={confirmCash.isPending}
                  onConfirm={() => confirmCash.mutate(c.paymentId)}
                  testId={`button-confirm-cash-${c.paymentId}`}
                />
              </div>
            ))}
            {data.unconfirmedCards > 0 && (
              <div className="flex items-center justify-between gap-3 py-2" data-testid="unconfirmed-cards">
                <p className="text-sm">{data.unconfirmedCards} card payment{data.unconfirmedCards === 1 ? "" : "s"} not confirmed by the provider</p>
                <Button size="sm" variant="outline" asChild><Link href="/admin/enrollments">Check</Link></Button>
              </div>
            )}
          </Section>

          <Section title="No-show fees to decide" count={data.noShowFees.length} testId="no-shows">
            {data.noShowFees.map((f) => (
              <Row key={f.chargeId} who={f} sub={`${money(f.amountCents)} · ${ago(f.since)}`} testId={`no-show-${f.chargeId}`}>
                <Button size="sm" asChild data-testid={`button-charge-${f.chargeId}`}><Link href={profileHref(f.studentKey)}>Charge fee</Link></Button>
                <WaiveButton tenantId={tenantId} chargeId={f.chargeId} onDone={refresh} />
              </Row>
            ))}
          </Section>

          <Section title="Permits to check" hint="Photos families sent from their account" count={data.permitsToCheck?.length ?? 0} testId="permits">
            {(data.permitsToCheck ?? []).map((p) => (
              <Row key={p.submissionId} who={p} sub={`Issued ${p.issuedAt} · sent ${ago(p.since)}`} testId={`permit-${p.submissionId}`}>
                <Button size="sm" asChild data-testid={`button-check-permit-${p.submissionId}`}><Link href={`${profileHref(p.studentKey)}?tab=profile`}>Check permit</Link></Button>
              </Row>
            ))}
          </Section>

          <Section title="Ready for a road test" count={data.roadTestReady.length} testId="road-test">
            {data.roadTestReady.map((s) => (
              <Row key={s.enrollmentId} who={s} sub="Hours and permit rules met" testId={`road-test-${s.enrollmentId}`}>
                <Button size="sm" asChild><Link href={lessonsHref(s)}>Book road test</Link></Button>
              </Row>
            ))}
          </Section>

          <Section title="Hours left, nothing booked" count={data.needsLesson.length} testId="needs-lesson">
            {data.needsLesson.map((s) => (
              <Row key={s.enrollmentId} who={s} sub={`${s.hoursLeft} h of driving left`} testId={`needs-lesson-${s.enrollmentId}`}>
                <Button size="sm" variant="outline" asChild><Link href={lessonsHref(s)}>Book lesson</Link></Button>
              </Row>
            ))}
          </Section>
        </div>

        <Card data-testid="card-today-sessions">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Today's lessons and classes</CardTitle>
          </CardHeader>
          <CardContent>
            {data.sessions.length === 0 ? (
              <p className="text-sm text-muted-foreground py-2">Nothing on the schedule today.</p>
            ) : (
              <ul className="divide-y">
                {data.sessions.map((s) => (
                  <li key={s.id} className="py-2 text-sm" data-testid={`today-session-${s.id}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{time(s.startAt)}–{time(s.endAt)}</span>
                      <Badge variant="outline" className="text-xs">{SESSION_WORDS[s.type] ?? s.type}</Badge>
                    </div>
                    <p className="text-muted-foreground truncate">
                      {s.type === "CLASSROOM" ? `${s.bookedCount}/${s.capacity} students` : s.students.join(", ") || "No student yet"}
                      {s.instructorName ? ` · ${s.instructorName}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            <Button variant="outline" size="sm" className="w-full mt-3" asChild><Link href="/admin/driving">Open the schedule</Link></Button>
          </CardContent>
        </Card>
      </div>

      {children}
    </div>
  );
}

function Section({ title, hint, count, testId, children }: { title: string; hint?: string; count: number; testId: string; children: ReactNode }) {
  if (count === 0) return null;
  return (
    <Card data-testid={`section-${testId}`}>
      <CardHeader className="pb-1">
        <CardTitle className="text-base flex items-center gap-2">{title}<Badge variant="secondary">{count}</Badge></CardTitle>
        {hint && <CardDescription>{hint}</CardDescription>}
      </CardHeader>
      <CardContent className="divide-y">{children}</CardContent>
    </Card>
  );
}

function Row({ who, sub, testId, children }: { who: StudentRef; sub: string; testId: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 flex-wrap" data-testid={testId}>
      <div className="min-w-0">
        <Link href={profileHref(who.studentKey)} className="text-sm font-medium hover:underline">{who.name}</Link>
        <p className="text-xs text-muted-foreground">{sub}</p>
      </div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

function WaiveButton({ tenantId, chargeId, onDone }: { tenantId: number; chargeId: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const { toast } = useToast();
  const waive = useMutation({
    mutationFn: () => apiRequest("POST", `/api/tenants/${tenantId}/charges/${chargeId}/waive`, { note }),
    onSuccess: () => { setOpen(false); setNote(""); onDone(); toast({ title: "Fee waived" }); },
    onError: (e: any) => toast({ title: "Could not waive the fee", description: e?.message, variant: "destructive" }),
  });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button size="sm" variant="outline" data-testid={`button-waive-${chargeId}`}>Waive</Button></PopoverTrigger>
      <PopoverContent className="w-72 space-y-2">
        <p className="text-sm font-medium">Why waive this fee?</p>
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: car broke down" className="min-h-[70px]" data-testid={`input-waive-note-${chargeId}`} />
        <Button size="sm" className="w-full" disabled={!note.trim() || waive.isPending} onClick={() => waive.mutate()} data-testid={`button-waive-confirm-${chargeId}`}>Waive fee</Button>
      </PopoverContent>
    </Popover>
  );
}

/** G6: one-tap actions that move money or email a family ask once, showing what will happen. */
function ConfirmButton({ label, question, detail, yes, busy, disabled, onConfirm, testId }: {
  label: string; question: string; detail: string; yes: string; busy?: boolean; disabled?: boolean; onConfirm: () => void; testId: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" disabled={disabled} data-testid={testId}>
          {busy && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-2" data-testid={`${testId}-confirm`}>
        <p className="text-sm font-medium">{question}</p>
        <p className="text-xs text-muted-foreground">{detail}</p>
        <div className="flex justify-end gap-2 pt-1">
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
          <Button size="sm" onClick={() => { setOpen(false); onConfirm(); }} data-testid={`${testId}-yes`}>{yes}</Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
