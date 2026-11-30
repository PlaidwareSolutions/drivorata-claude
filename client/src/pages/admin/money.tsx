// MNY-1: the Money hub's Revenue and Balances owed tabs (Payments keeps its
// own page). Revenue: collected, refunded and net for a date range, by
// location and by program, with the refunds listed. Balances owed: students
// whose price is not fully paid or who owe a fee. Both follow the header
// location filter. Server: GET /api/tenants/:id/money.

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { format } from "date-fns";
import { useTenant } from "@/lib/tenant-context";
import { useLocationFilter } from "@/lib/location-filter-context";
import { LocationFilterIndicator } from "@/components/admin/location-filter-indicator";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface Row { key: string; name: string; cents: number; payments: number }
interface Refund { paymentId: number; reference: string | null; at: string; amountCents: number; enrollmentId: number | null; studentName: string | null; method: string | null }
interface Balance { key: string; studentId: number | null; name: string; email: string | null; phone: string | null; locationIds: number[]; balanceCents: number }
interface Money { from: string; to: string; collectedCents: number; refundedCents: number; netCents: number; owedCents: number; byLocation: Row[]; byProgram: Row[]; refunds: Refund[]; balances: Balance[] }

const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d: Date) => format(d, "yyyy-MM-dd");

function useMoney(from: string, to: string) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const { selectedLocationId } = useLocationFilter();
  return useQuery<Money>({
    queryKey: ["/api/tenants", tenantId, "money", from, to, selectedLocationId ?? "all"],
    queryFn: async () => {
      const qs = new URLSearchParams({ from, to });
      if (selectedLocationId) qs.set("locationId", String(selectedLocationId));
      const res = await fetch(`/api/tenants/${tenantId}/money?${qs}`, { credentials: "include" });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message ?? "Couldn't load this page");
      return res.json();
    },
    enabled: !!tenantId && !!from && !!to,
  });
}

function Stat({ label, value, testId, change }: { label: string; value: string; testId: string; change?: { now: number; before: number } | null }) {
  // M3: change against the period just before, same length.
  let delta: string | null = null;
  let up = true;
  if (change) {
    if (change.before === 0) delta = change.now === 0 ? "Same as before" : "New this period";
    else {
      const pct = Math.round(((change.now - change.before) / Math.abs(change.before)) * 100);
      up = pct >= 0;
      delta = `${up ? "+" : ""}${pct}% vs previous period`;
    }
  }
  return (
    <Card><CardContent className="p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="text-2xl font-semibold tabular-nums" data-testid={testId}>{value}</div>
      {delta && <div className={`text-xs mt-1 ${up ? "text-green-700 dark:text-green-400" : "text-destructive"}`} data-testid={`${testId}-change`}>{delta}</div>}
    </CardContent></Card>
  );
}

type RangeKey = "this_month" | "last_month" | "ytd" | "custom";

function rangeFor(key: Exclude<RangeKey, "custom">, now = new Date()): { from: string; to: string } {
  if (key === "last_month") return { from: day(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: day(new Date(now.getFullYear(), now.getMonth(), 0)) };
  if (key === "ytd") return { from: day(new Date(now.getFullYear(), 0, 1)), to: day(now) };
  return { from: day(new Date(now.getFullYear(), now.getMonth(), 1)), to: day(new Date(now.getFullYear(), now.getMonth() + 1, 0)) };
}

/** The same number of days, ending the day before `from`. */
function previousRange(from: string, to: string): { from: string; to: string } {
  const f = new Date(`${from}T00:00:00`);
  const t = new Date(`${to}T00:00:00`);
  const days = Math.max(1, Math.round((t.getTime() - f.getTime()) / 86400000) + 1);
  const prevTo = new Date(f.getFullYear(), f.getMonth(), f.getDate() - 1);
  const prevFrom = new Date(prevTo.getFullYear(), prevTo.getMonth(), prevTo.getDate() - (days - 1));
  return { from: day(prevFrom), to: day(prevTo) };
}

function Breakdown({ title, rows, total, testId }: { title: string; rows: Row[]; total: number; testId: string }) {
  return (
    <Card data-testid={testId}>
      <CardHeader className="pb-2"><CardTitle className="text-base">{title}</CardTitle></CardHeader>
      <CardContent>
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">Nothing collected in these dates.</p> : (
          <div className="space-y-2">
            {rows.map((r) => (
              <div key={r.key} className="space-y-1">
                <div className="flex justify-between text-sm gap-2">
                  <span>{r.name} <span className="text-muted-foreground">· {r.payments} payment{r.payments === 1 ? "" : "s"}</span></span>
                  <span className="tabular-nums font-medium">{money(r.cents)}</span>
                </div>
                <div className="h-1.5 rounded bg-muted overflow-hidden">
                  <div className="h-full bg-primary" style={{ width: `${total > 0 ? Math.round((r.cents / total) * 100) : 0}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function MoneyRevenuePage() {
  const [range, setRange] = useState<RangeKey>("this_month");
  const [from, setFrom] = useState(rangeFor("this_month").from);
  const [to, setTo] = useState(rangeFor("this_month").to);
  const { data, isLoading, error } = useMoney(from, to);
  const prev = previousRange(from, to);
  const { data: before } = useMoney(prev.from, prev.to);
  const pick = (k: Exclude<RangeKey, "custom">) => { const r = rangeFor(k); setRange(k); setFrom(r.from); setTo(r.to); };

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-2xl font-bold" data-testid="text-revenue-heading">Revenue</h1>
        <LocationFilterIndicator appliesHere />
      </div>
      <div className="flex items-center gap-2 flex-wrap" data-testid="revenue-ranges">
        {([["this_month", "This month"], ["last_month", "Last month"], ["ytd", "Year to date"]] as const).map(([k, label]) => (
          <Button key={k} size="sm" variant={range === k ? "default" : "outline"} onClick={() => pick(k)} data-testid={`button-range-${k}`}>{label}</Button>
        ))}
      </div>
      <div className="flex items-center gap-2 flex-wrap text-sm">
        <span className="text-muted-foreground">From</span>
        <Input type="date" className="w-[160px]" value={from} onChange={(e) => { setRange("custom"); setFrom(e.target.value); }} data-testid="input-revenue-from" />
        <span className="text-muted-foreground">to</span>
        <Input type="date" className="w-[160px]" value={to} onChange={(e) => { setRange("custom"); setTo(e.target.value); }} data-testid="input-revenue-to" />
      </div>
      {error ? <p className="text-sm text-destructive">{(error as Error).message}</p> : isLoading || !data ? (
        <div className="grid gap-3 sm:grid-cols-3">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label="Collected" value={money(data.collectedCents)} testId="text-collected" change={before ? { now: data.collectedCents, before: before.collectedCents } : null} />
            <Stat label="Refunded" value={money(data.refundedCents)} testId="text-refunded" />
            <Stat label="Net" value={money(data.netCents)} testId="text-net" change={before ? { now: data.netCents, before: before.netCents } : null} />
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <Breakdown title="By location" rows={data.byLocation} total={data.collectedCents} testId="card-by-location" />
            <Breakdown title="By program" rows={data.byProgram} total={data.collectedCents} testId="card-by-program" />
          </div>
          <Card data-testid="card-refunds">
            <CardHeader className="pb-2"><CardTitle className="text-base">Refunds</CardTitle></CardHeader>
            <CardContent>
              {data.refunds.length === 0 ? <p className="text-sm text-muted-foreground">No refunds in these dates.</p> : (
                <Table className="table-stack">
                  <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Student</TableHead><TableHead>Reference</TableHead><TableHead className="text-right">Amount</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {data.refunds.map((r, i) => (
                      <TableRow key={`${r.paymentId}-${i}`}>
                        <TableCell>{format(new Date(r.at), "MMM d, yyyy")}</TableCell>
                        <TableCell data-label="Student">{r.studentName ?? "Unknown"}</TableCell>
                        <TableCell className="font-mono text-xs" data-label="Reference">{r.reference ?? `#${r.paymentId}`}</TableCell>
                        <TableCell className="text-right tabular-nums" data-label="Amount">{money(r.amountCents)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
              <p className="text-xs text-muted-foreground mt-3">To refund an enrollment, open it from <Link href="/admin/enrollments" className="underline">Enrollments</Link>. Every payment, including refunded ones, is on <Link href="/admin/payments" className="underline">Payments</Link>.</p>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

export function MoneyBalancesPage() {
  // Balances are as of now; the date range does not apply.
  const { data, isLoading } = useMoney("2000-01-01", day(new Date()));
  const rows = data?.balances ?? [];
  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-2xl font-bold" data-testid="text-balances-heading">Balances owed</h1>
        <LocationFilterIndicator appliesHere />
      </div>
      {isLoading ? <Skeleton className="h-40" /> : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="text-owed-total">
            {rows.length === 0 ? "Nobody owes anything." : `${rows.length} student${rows.length === 1 ? " owes" : "s owe"} ${money(data!.owedCents)} in total: program price not yet paid, plus fees.`}
          </p>
          {rows.length > 0 && (
            <Card><CardContent className="p-0">
              <Table className="table-stack">
                <TableHeader><TableRow><TableHead>Student</TableHead><TableHead>Contact</TableHead><TableHead className="text-right">Owed</TableHead><TableHead className="w-0"><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
                <TableBody>
                  {rows.map((b) => (
                    <TableRow key={b.key} data-testid={`row-balance-${b.key}`}>
                      <TableCell><Link href={`/admin/students/${encodeURIComponent(b.key)}`} className="font-medium hover:underline">{b.name}</Link></TableCell>
                      <TableCell className="text-sm text-muted-foreground [overflow-wrap:anywhere]" data-label="Contact">{[b.email, b.phone].filter(Boolean).join(" · ")}</TableCell>
                      <TableCell className="text-right tabular-nums font-medium" data-label="Owed">{money(b.balanceCents)}</TableCell>
                      <TableCell className="text-right stack-full">
                        <Button asChild size="sm" variant="outline" className="w-full sm:w-auto" data-testid={`button-balance-pay-${b.key}`}>
                          <Link href={`/admin/students/${encodeURIComponent(b.key)}?tab=payments`}>Take payment</Link>
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent></Card>
          )}
        </>
      )}
    </div>
  );
}
