import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { useTenant } from "@/lib/tenant-context";
import { apiErrorMessage, apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";

// SCH-4: the office turns instructors' free driving time into slots students
// can book themselves. Anything not published stays office-only.

const TYPES: Array<{ value: string; label: string }> = [
  { value: "BTW_PRACTICE", label: "Driving practice" },
  { value: "BTW_OBSERVATION", label: "Observation" },
  { value: "BTW_PAIR", label: "Pair lesson (teens)" },
  { value: "ROAD_TEST", label: "Road test" },
];
const typeLabel = (t: string) => TYPES.find((x) => x.value === t)?.label ?? t;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ymd = (d: Date) => format(d, "yyyy-MM-dd");

interface Slot {
  id: number; locationId: number; instructorId: string; instructorName: string; componentType: string;
  startAt: string; endAt: string; status: "OPEN" | "BOOKED" | "WITHDRAWN"; sessionId: number | null;
}

export default function PublishedSlotsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const { toast } = useToast();
  const { data: locations = [] } = useQuery<Array<{ id: number; name: string }>>({ queryKey: ["/api/tenants", tenantId, "locations"], enabled: !!tenantId });
  const { data: members = [] } = useQuery<any[]>({ queryKey: ["/api/tenants", tenantId, "members"], enabled: !!tenantId });
  const instructors = useMemo(() => {
    const seen = new Map<string, string>();
    for (const m of members) {
      if (m.role !== "instructor" || !m.userId || m.status === "DISABLED") continue;
      seen.set(m.userId, [m.firstName || m.user?.firstName, m.lastName || m.user?.lastName].filter(Boolean).join(" ") || m.user?.email || m.userId);
    }
    return Array.from(seen, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [members]);

  const [locationId, setLocationId] = useState<string>("");
  const [componentType, setComponentType] = useState("BTW_PRACTICE");
  const [picked, setPicked] = useState<string[]>([]);
  const [fromDate, setFromDate] = useState(ymd(new Date(Date.now() + 86400000)));
  const [toDate, setToDate] = useState(ymd(new Date(Date.now() + 14 * 86400000)));
  const [days, setDays] = useState<number[]>([]);
  const [earliest, setEarliest] = useState("");
  const [latest, setLatest] = useState("");
  const [duration, setDuration] = useState("");
  const [preview, setPreview] = useState<number | null>(null);

  const listKey = ["/api/tenants", tenantId, "slots"];
  const { data: slots, isLoading } = useQuery<Slot[]>({
    queryKey: [...listKey, locationId],
    queryFn: async () => {
      const to = new Date(Date.now() + 62 * 86400000).toISOString();
      const res = await fetch(`/api/tenants/${tenantId}/slots?to=${encodeURIComponent(to)}${locationId ? `&locationId=${locationId}` : ""}`, { credentials: "include" });
      return res.json();
    },
    enabled: !!tenantId,
  });

  const body = (dryRun: boolean) => ({
    locationId: Number(locationId), componentType, fromDate, toDate, dryRun,
    ...(picked.length ? { instructorIds: picked } : {}),
    ...(days.length ? { days } : {}),
    ...(earliest ? { earliest } : {}),
    ...(latest ? { latest } : {}),
    ...(duration ? { durationMin: Number(duration) } : {}),
  });
  const publish = useMutation({
    mutationFn: async (dryRun: boolean) => (await apiRequest("POST", `/api/tenants/${tenantId}/slots/publish`, body(dryRun))).json(),
    onSuccess: (r: { created: number; slots: unknown[] }, dryRun) => {
      if (dryRun) { setPreview(r.slots.length); return; }
      setPreview(null);
      queryClient.invalidateQueries({ queryKey: listKey });
      toast({ title: r.created ? `${r.created} slot${r.created === 1 ? "" : "s"} published` : "Nothing new to publish", description: r.created ? "Students can book them now." : "Those times are already published or busy." });
    },
    onError: (e) => toast({ title: "Not published", description: apiErrorMessage(e), variant: "destructive" }),
  });
  const withdraw = useMutation({
    mutationFn: async (ids: number[]) => (await apiRequest("POST", `/api/tenants/${tenantId}/slots/withdraw`, { ids })).json(),
    onSuccess: (r: { withdrawn: number }) => { queryClient.invalidateQueries({ queryKey: listKey }); toast({ title: `${r.withdrawn} slot${r.withdrawn === 1 ? "" : "s"} taken back` }); },
    onError: (e) => toast({ title: "Not changed", description: apiErrorMessage(e), variant: "destructive" }),
  });

  const byDay = useMemo(() => {
    const groups = new Map<string, Slot[]>();
    for (const sl of slots ?? []) {
      const k = format(new Date(sl.startAt), "EEE MMM d");
      groups.set(k, [...(groups.get(k) ?? []), sl]);
    }
    return Array.from(groups);
  }, [slots]);
  const locName = (id: number) => locations.find((l) => l.id === id)?.name ?? "";

  if (!tenantId) return null;
  return (
    <div className={embedded ? "max-w-5xl space-y-4" : "p-4 sm:p-6 max-w-5xl mx-auto space-y-4"}>
      {!embedded && <h1 className="text-2xl font-bold">Students can book</h1>}
      <p className="text-sm text-muted-foreground">
        Publish driving time for students to book themselves, online or in their account. Time you don't publish stays for the office to book.
      </p>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Publish slots</CardTitle>
          <CardDescription>Cuts each instructor's free availability into lessons. Times already booked, blocked or published are skipped.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label>Location</Label>
              <Select value={locationId} onValueChange={(v) => { setLocationId(v); setPreview(null); }}>
                <SelectTrigger data-testid="select-slot-location"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>{locations.map((l) => <SelectItem key={l.id} value={String(l.id)}>{l.name}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Lesson type</Label>
              <Select value={componentType} onValueChange={(v) => { setComponentType(v); setPreview(null); }}>
                <SelectTrigger data-testid="select-slot-type"><SelectValue /></SelectTrigger>
                <SelectContent>{TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label>Length (minutes)</Label>
              <Input type="number" min={30} step={15} placeholder={componentType === "BTW_PAIR" ? "School default" : "60"} value={duration} onChange={(e) => { setDuration(e.target.value); setPreview(null); }} />
            </div>
            <div className="space-y-1">
              <Label>From</Label>
              <Input type="date" value={fromDate} onChange={(e) => { setFromDate(e.target.value); setPreview(null); }} data-testid="input-slot-from" />
            </div>
            <div className="space-y-1">
              <Label>To</Label>
              <Input type="date" value={toDate} onChange={(e) => { setToDate(e.target.value); setPreview(null); }} data-testid="input-slot-to" />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label>Earliest</Label><Input type="time" value={earliest} onChange={(e) => { setEarliest(e.target.value); setPreview(null); }} /></div>
              <div className="space-y-1"><Label>Latest end</Label><Input type="time" value={latest} onChange={(e) => { setLatest(e.target.value); setPreview(null); }} /></div>
            </div>
          </div>
          <div className="space-y-1">
            <Label>Days</Label>
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((d, i) => (
                <Button key={d} size="sm" variant={days.includes(i) ? "default" : "outline"} className="h-7 px-2"
                  onClick={() => { setDays(days.includes(i) ? days.filter((x) => x !== i) : [...days, i]); setPreview(null); }}>{d}</Button>
              ))}
              <span className="text-xs text-muted-foreground self-center ml-1">{days.length ? "" : "Every day"}</span>
            </div>
          </div>
          <div className="space-y-1">
            <Label>Instructors</Label>
            <div className="flex flex-wrap gap-3">
              {instructors.map((i) => (
                <label key={i.id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={picked.includes(i.id)} onChange={(e) => { setPicked(e.target.checked ? [...picked, i.id] : picked.filter((x) => x !== i.id)); setPreview(null); }} />
                  {i.name}
                </label>
              ))}
              <span className="text-xs text-muted-foreground self-center">{picked.length ? "" : "All who teach driving here"}</span>
            </div>
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <Button variant="outline" disabled={!locationId || publish.isPending} onClick={() => publish.mutate(true)} data-testid="button-preview-slots">Preview</Button>
            <Button disabled={!locationId || publish.isPending} onClick={() => publish.mutate(false)} data-testid="button-publish-slots">Publish</Button>
            {preview != null && <span className="text-sm" data-testid="text-slot-preview">{preview} slot{preview === 1 ? "" : "s"} would be published.</span>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center gap-2 flex-wrap">
          <CardTitle className="text-lg mr-auto">Published</CardTitle>
          {(slots ?? []).some((x) => x.status === "OPEN") && (
            <Button size="sm" variant="outline" disabled={withdraw.isPending}
              onClick={() => withdraw.mutate((slots ?? []).filter((x) => x.status === "OPEN").map((x) => x.id))} data-testid="button-withdraw-all">
              Take back all open
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {isLoading ? <Skeleton className="h-24" /> : byDay.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing published yet.</p>
          ) : byDay.map(([d, list]) => (
            <div key={d} className="space-y-1">
              <p className="text-sm font-medium">{d}</p>
              {list.map((sl) => (
                <div key={sl.id} className="flex items-center gap-2 flex-wrap text-sm" data-testid={`row-slot-${sl.id}`}>
                  <span className="w-32 tabular-nums">{format(new Date(sl.startAt), "h:mm a")} to {format(new Date(sl.endAt), "h:mm a")}</span>
                  <span className="text-muted-foreground">{typeLabel(sl.componentType)}</span>
                  <span>{sl.instructorName}</span>
                  {!locationId && <span className="text-muted-foreground">{locName(sl.locationId)}</span>}
                  <Badge variant={sl.status === "OPEN" ? "outline" : "secondary"} className="ml-auto">{sl.status === "OPEN" ? "Open" : "Booked"}</Badge>
                  {sl.status === "OPEN" && (
                    <Button size="sm" variant="ghost" className="h-7" onClick={() => withdraw.mutate([sl.id])}>Take back</Button>
                  )}
                </div>
              ))}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
