// STU-4: one row per student, with the filters the office works from.

import { useMemo, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { Term } from "@/components/term";
import { useQuery } from "@tanstack/react-query";
import { Link, Redirect } from "wouter";
import { GraduationCap, Search, X } from "lucide-react";
import { useTenant } from "@/lib/tenant-context";
import { useLocationFilter } from "@/lib/location-filter-context";
import { LocationFilterIndicator } from "@/components/admin/location-filter-indicator";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface StudentRow {
  key: string;
  studentId: number | null;
  name: string;
  email: string | null;
  phone: string | null;
  hasAccount: boolean;
  locationIds: number[];
  programs: Array<{ id: number; name: string }>;
  stage: string;
  step: { key: string; label: string; current: number; total: number; complete: boolean } | null;
  balanceCents: number;
  roadTestReady: boolean;
  nextLessonAt: string | null;
  lastEnrolledAt: string | null;
}

type Flag = "owes" | "roadTest" | "noLesson";
const FLAGS: Array<{ key: Flag; label: string }> = [
  { key: "owes", label: "Owes money" },
  { key: "roadTest", label: "Road test ready" },
  { key: "noLesson", label: "No lesson booked" },
];

const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function matchesStudent(
  s: StudentRow,
  f: { q: string; programId: string; step: string; account: string; flags: Set<Flag> },
): boolean {
  if (f.q) {
    const q = f.q.toLowerCase();
    const digits = q.replace(/\D/g, "");
    const hay = `${s.name} ${s.email ?? ""}`.toLowerCase();
    if (!hay.includes(q) && !(digits.length >= 3 && (s.phone ?? "").replace(/\D/g, "").includes(digits))) return false;
  }
  if (f.programId !== "all" && !s.programs.some((p) => String(p.id) === f.programId)) return false;
  if (f.step !== "all" && s.step?.key !== f.step) return false;
  if (f.account === "account" && !s.hasAccount) return false;
  if (f.account === "guest" && s.hasAccount) return false;
  if (f.flags.has("owes") && s.balanceCents <= 0) return false;
  if (f.flags.has("roadTest") && !s.roadTestReady) return false;
  if (f.flags.has("noLesson") && (s.nextLessonAt || s.stage === "completed" || s.stage === "cancelled")) return false;
  return true;
}

export default function StudentsPage() {
  const { currentTenant, hasAnyRole } = useTenant();
  // Instructors see their own students on My day (the office list is admin-only).
  if (currentTenant && !hasAnyRole("platform_admin", "tenant_admin", "office_manager")) return <Redirect to="/admin/my-day?tab=students" />;
  return <OfficeStudents />;
}

function OfficeStudents() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const { selectedLocationId } = useLocationFilter();
  const [q, setQ] = useState("");
  const [programId, setProgramId] = useState("all");
  const [step, setStep] = useState("all");
  const [account, setAccount] = useState("all");
  const [flags, setFlags] = useState<Set<Flag>>(new Set());

  const { data, isLoading } = useQuery<{ students: StudentRow[] }>({
    queryKey: ["/api/tenants", tenantId, "students", "list", selectedLocationId ?? "all"],
    queryFn: async () => {
      const qs = selectedLocationId ? `?locationId=${selectedLocationId}` : "";
      const res = await fetch(`/api/tenants/${tenantId}/students${qs}`, { credentials: "include" });
      if (!res.ok) throw new Error("Couldn't load students");
      return res.json();
    },
    enabled: !!tenantId,
  });
  const rows = data?.students ?? [];

  const programs = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of rows) for (const p of r.programs) m.set(p.id, p.name);
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  const steps = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows) if (r.step) m.set(r.step.key, r.step.label);
    return Array.from(m.entries());
  }, [rows]);

  const filtered = rows.filter((s) => matchesStudent(s, { q: q.trim(), programId, step, account, flags }));
  const anyFilter = !!q || programId !== "all" || step !== "all" || account !== "all" || flags.size > 0;
  const toggle = (f: Flag) => setFlags((cur) => { const n = new Set(cur); if (n.has(f)) n.delete(f); else n.add(f); return n; });
  const clear = () => { setQ(""); setProgramId("all"); setStep("all"); setAccount("all"); setFlags(new Set()); };

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-2xl font-bold" data-testid="text-students-heading">Students</h1>
        <Badge variant="secondary" data-testid="badge-student-count">{isLoading ? "…" : `${filtered.length}${anyFilter ? ` of ${rows.length}` : ""}`}</Badge>
        <LocationFilterIndicator appliesHere />
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, email or phone" className="pl-9" data-testid="input-students-search" />
        </div>
        <Select value={programId} onValueChange={setProgramId}>
          <SelectTrigger className="w-[190px]" data-testid="select-students-program"><SelectValue placeholder="Program" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All programs</SelectItem>
            {programs.map(([id, name]) => <SelectItem key={id} value={String(id)}>{name}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={step} onValueChange={setStep}>
          <SelectTrigger className="w-[190px]" data-testid="select-students-step"><SelectValue placeholder="Journey step" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Any journey step</SelectItem>
            {steps.map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={account} onValueChange={setAccount}>
          <SelectTrigger className="w-[200px]" data-testid="select-students-account"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Guests and accounts</SelectItem>
            <SelectItem value="account">Signed in</SelectItem>
            <SelectItem value="guest">Guest checkout</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center gap-2 flex-wrap">
        {FLAGS.map((f) => (
          <Button key={f.key} size="sm" variant={flags.has(f.key) ? "default" : "outline"} onClick={() => toggle(f.key)} data-testid={`chip-students-${f.key}`}>
            {f.label}
          </Button>
        ))}
        {anyFilter && <Button size="sm" variant="ghost" onClick={clear} data-testid="button-students-clear"><X className="h-4 w-4 mr-1" />Clear</Button>}
      </div>

      {isLoading ? (
        <div className="space-y-2">{[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
      ) : rows.length === 0 ? (
        <div data-testid="text-students-empty">
          <EmptyState
            icon={GraduationCap}
            title="No students yet"
            why="A student appears here after their first enrollment: when a family buys a program on your website, or when you add one for someone paying in the office."
            actionLabel="Go to Enrollments"
            actionHref="/admin/enrollments"
            article="approve-and-schedule"
            testId="empty-students"
          />
        </div>
      ) : (
        <div className="rounded-md border overflow-x-auto">
          <Table className="table-stack">
            <TableHeader>
              <TableRow>
                <TableHead>Student</TableHead>
                <TableHead><Term>Program</Term></TableHead>
                <TableHead><Term term="Step">Journey</Term></TableHead>
                <TableHead className="text-right"><Term term="Balance owed">Balance</Term></TableHead>
                <TableHead>Next lesson</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.map((s) => (
                <TableRow key={s.key} data-testid={`row-student-${s.studentId ?? s.key}`}>
                  <TableCell>
                    <Link href={`/admin/students/${encodeURIComponent(s.key)}`} className="font-medium hover:underline">{s.name}</Link>
                    <div className="text-xs text-muted-foreground flex items-center gap-2 flex-wrap">
                      <span className="break-words [overflow-wrap:anywhere]">{s.email ?? s.phone ?? ""}</span>
                      {!s.hasAccount && <Badge variant="outline" className="text-[10px] py-0">Guest</Badge>}
                    </div>
                  </TableCell>
                  <TableCell className="text-sm" data-label="Program">{s.programs.map((p) => p.name).join(", ") || "—"}</TableCell>
                  <TableCell className="text-sm" data-label="Step">
                    {s.stage === "cancelled" ? <span className="text-muted-foreground">Cancelled</span>
                      : s.step ? (
                        <span className="flex items-center gap-2">
                          {s.step.complete ? "Done" : `${s.step.current}/${s.step.total} ${s.step.label}`}
                          {s.roadTestReady && <Badge className="text-[10px] py-0">Road test ready</Badge>}
                        </span>
                      ) : "—"}
                  </TableCell>
                  <TableCell data-label="Balance" className={`text-right text-sm ${s.balanceCents > 0 ? "font-medium text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}>
                    {s.balanceCents > 0 ? money(s.balanceCents) : "—"}
                  </TableCell>
                  <TableCell className="text-sm" data-label="Next lesson">{s.nextLessonAt ? when(s.nextLessonAt) : <span className="text-muted-foreground">None booked</span>}</TableCell>
                </TableRow>
              ))}
              {filtered.length === 0 && (
                <TableRow><TableCell colSpan={5} className="text-center text-sm text-muted-foreground py-6">No students match these filters.</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}
