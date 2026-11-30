// A1: "Set up your school" — seven short steps that take a new owner from an
// empty school to one families can book, without hunting through the menu.
// Each step saves on its own and can be skipped; progress comes from the
// server (GET /setup), so the owner can leave and come back.
import { useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, CheckCircle2, Circle, ExternalLink, PartyPopper } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ProgramTemplateForm } from "@/components/program-template-form";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { useTenant } from "@/lib/tenant-context";
import { cn } from "@/lib/utils";

type StepKey = "school" | "location" | "program" | "instructor" | "vehicle" | "payments" | "publish";
interface SetupData { steps: Array<{ key: StepKey; done: boolean }>; needsClassGroup: boolean; slug: string | null }
interface Loc { id: number; name: string }
interface Member { id: number; userId: string | null; role: string; status: string; firstName: string | null; lastName: string | null; emailInvited: string | null; user?: { firstName?: string | null; lastName?: string | null; email?: string | null } | null }

export const SETUP_STEPS: Array<{ key: StepKey; title: string; why: string }> = [
  { key: "school", title: "Your school", why: "Families see this name, phone and email on your website and in every email we send them." },
  { key: "location", title: "Your first location", why: "Where lessons start and classes meet. You can add more branches later." },
  { key: "program", title: "Your first program", why: "What families buy. Start from a Texas template and type your price." },
  { key: "instructor", title: "Who teaches, and when", why: "Lessons can only be booked inside an instructor's weekly hours." },
  { key: "vehicle", title: "Your first car", why: "So the same car is never booked for two lessons at once." },
  { key: "payments", title: "How families pay", why: "Turn on cash at the office now. Card payments need your payment provider's details." },
  { key: "publish", title: "Let families book online", why: "Put your instructors' free hours on your website so families can pick a lesson time." },
];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const personName = (m: Member) => [m.firstName || m.user?.firstName, m.lastName || m.user?.lastName].filter(Boolean).join(" ") || m.user?.email || m.emailInvited || "Instructor";

export default function SetupPage() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const { data, isLoading } = useQuery<SetupData>({ queryKey: ["/api/tenants", tenantId, "setup"], enabled: !!tenantId });
  const [current, setCurrent] = useState<StepKey | "done" | null>(null);

  // Open on the first step not done yet.
  useEffect(() => {
    if (!data || current) return;
    setCurrent(data.steps.find((s) => !s.done)?.key ?? "done");
  }, [data, current]);

  if (!tenantId) return <div className="p-6 text-muted-foreground">Select a school first.</div>;
  if (isLoading || !data || !current) return <div className="p-6 text-muted-foreground">Loading...</div>;

  const doneCount = data.steps.filter((s) => s.done).length;
  const isDone = (k: StepKey) => !!data.steps.find((s) => s.key === k)?.done;
  const next = (from: StepKey) => {
    queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "setup"] });
    queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "today"] });
    const i = SETUP_STEPS.findIndex((s) => s.key === from);
    setCurrent(SETUP_STEPS[i + 1]?.key ?? "done");
    window.scrollTo({ top: 0 });
  };
  const idx = current === "done" ? SETUP_STEPS.length : SETUP_STEPS.findIndex((s) => s.key === current);
  const step = current === "done" ? null : SETUP_STEPS[idx];

  return (
    <div className="p-4 sm:p-6 max-w-5xl mx-auto space-y-4" data-testid="page-setup">
      <div>
        <h1 className="text-2xl font-bold">Set up your school</h1>
        <p className="text-muted-foreground mt-1">Seven short steps. Each one saves on its own; skip any and come back later from Today.</p>
        <div className="flex items-center gap-3 mt-3">
          <Progress value={(doneCount / SETUP_STEPS.length) * 100} className="h-2 flex-1" />
          <span className="text-sm text-muted-foreground whitespace-nowrap" data-testid="text-setup-progress">{doneCount} of {SETUP_STEPS.length} done</span>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-[15rem_1fr]">
        <nav className="space-y-1 hidden md:block" aria-label="Setup steps">
          {SETUP_STEPS.map((s, i) => (
            <button key={s.key} type="button" onClick={() => setCurrent(s.key)} data-testid={`setup-step-${s.key}`}
              className={cn("w-full text-left flex items-center gap-2 rounded-md px-3 py-2 text-sm", current === s.key ? "bg-muted font-medium" : "hover:bg-muted/60")}>
              {isDone(s.key) ? <CheckCircle2 className="h-4 w-4 text-green-600 shrink-0" /> : <Circle className="h-4 w-4 text-muted-foreground shrink-0" />}
              <span>{i + 1}. {s.title}</span>
            </button>
          ))}
        </nav>

        {step ? (
          <Card data-testid={`setup-card-${step.key}`}>
            <CardHeader>
              <p className="text-xs text-muted-foreground">Step {idx + 1} of {SETUP_STEPS.length}</p>
              <CardTitle className="flex items-center gap-2">{step.title}{isDone(step.key) && <span className="text-xs font-normal text-green-700 inline-flex items-center gap-1"><Check className="h-3.5 w-3.5" />Done</span>}</CardTitle>
              <CardDescription>{step.why}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {step.key === "school" && <SchoolStep tenantId={tenantId} onDone={() => next("school")} />}
              {step.key === "location" && <LocationStep tenantId={tenantId} done={isDone("location")} onDone={() => next("location")} />}
              {step.key === "program" && <ProgramStep tenantId={tenantId} done={isDone("program")} needsClassGroup={data.needsClassGroup} onDone={() => next("program")} />}
              {step.key === "instructor" && <InstructorStep tenantId={tenantId} onDone={() => next("instructor")} />}
              {step.key === "vehicle" && <VehicleStep tenantId={tenantId} done={isDone("vehicle")} onDone={() => next("vehicle")} />}
              {step.key === "payments" && <PaymentsStep tenantId={tenantId} onDone={() => next("payments")} />}
              {step.key === "publish" && <PublishStep tenantId={tenantId} onDone={() => next("publish")} />}
              <div className="flex flex-wrap gap-2 pt-2 border-t">
                <Button variant="ghost" onClick={() => next(step.key)} data-testid="button-setup-skip">
                  {isDone(step.key) ? "Next step" : "Skip for now"}<ArrowRight className="h-4 w-4 ml-1" />
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card data-testid="setup-card-done">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><PartyPopper className="h-5 w-5 text-primary" />{doneCount === SETUP_STEPS.length ? "Your school is ready" : "That's the tour"}</CardTitle>
              <CardDescription>
                {doneCount === SETUP_STEPS.length
                  ? "Families can find your programs, pay and book a lesson. New enrollments will show on Today."
                  : `${SETUP_STEPS.length - doneCount} step${SETUP_STEPS.length - doneCount === 1 ? "" : "s"} left. Pick one on the left, or finish later from Today.`}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {data.needsClassGroup && <Button asChild variant="outline"><Link href="/admin/calendar">Add a class group</Link></Button>}
              {currentTenant?.tenant.customDomain && currentTenant.tenant.websiteEnabled !== false && (
                <Button asChild variant="outline"><a href={`https://${currentTenant.tenant.customDomain}`} target="_blank" rel="noopener noreferrer" data-testid="link-preview-site">Open your website<ExternalLink className="h-4 w-4 ml-1" /></a></Button>
              )}
              <Button asChild data-testid="link-setup-today"><Link href="/admin">Go to Today</Link></Button>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function useSave(onDone: () => void, success: string, description?: string) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => fn(),
    onSuccess: () => { toast({ title: success, description }); onDone(); },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
}

function SchoolStep({ tenantId, onDone }: { tenantId: number; onDone: () => void }) {
  const { currentTenant } = useTenant();
  const t = currentTenant!.tenant;
  const [name, setName] = useState(t.name ?? "");
  const [phone, setPhone] = useState(t.phone ?? "");
  const [email, setEmail] = useState(t.email ?? "");
  const save = useSave(() => { queryClient.invalidateQueries({ queryKey: ["/api/tenants"] }); onDone(); }, "School details saved");
  const ok = name.trim() && phone.trim() && /\S+@\S+\.\S+/.test(email);
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label="School name" className="sm:col-span-2"><Input value={name} onChange={(e) => setName(e.target.value)} data-testid="input-setup-name" /></Field>
      <Field label="Phone families call"><Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="(214) 555-0100" data-testid="input-setup-phone" /></Field>
      <Field label="Email families write to"><Input value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" placeholder="office@yourschool.com" data-testid="input-setup-email" /></Field>
      <p className="text-xs text-muted-foreground sm:col-span-2">Your logo and colours are under Settings when you want them.</p>
      <Button className="sm:col-span-2 sm:justify-self-start" disabled={!ok || save.isPending}
        onClick={() => save.mutate(() => apiRequest("PATCH", `/api/tenants/${tenantId}`, { name: name.trim(), phone: phone.trim(), email: email.trim() }))}
        data-testid="button-setup-save">Save and continue</Button>
    </div>
  );
}

function LocationStep({ tenantId, done, onDone }: { tenantId: number; done: boolean; onDone: () => void }) {
  const [f, setF] = useState({ name: "", address: "", city: "", zip: "" });
  const save = useSave(() => { queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "locations"] }); onDone(); }, "Location added");
  const ok = f.name.trim() && f.address.trim() && f.city.trim() && /^\d{5}$/.test(f.zip.trim());
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {done && <p className="text-sm text-muted-foreground sm:col-span-2">You already have a location. Add another here, or go to the next step.</p>}
      <Field label="Name" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Plano office" data-testid="input-setup-loc-name" /></Field>
      <Field label="Street address" className="sm:col-span-2"><Input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} data-testid="input-setup-loc-address" /></Field>
      <Field label="City"><Input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} data-testid="input-setup-loc-city" /></Field>
      <Field label="ZIP"><Input value={f.zip} onChange={(e) => setF({ ...f, zip: e.target.value })} inputMode="numeric" maxLength={5} data-testid="input-setup-loc-zip" /></Field>
      <Button className="sm:col-span-2 sm:justify-self-start" disabled={!ok || save.isPending}
        onClick={() => save.mutate(() => apiRequest("POST", `/api/tenants/${tenantId}/locations`, { name: f.name.trim(), address: f.address.trim(), city: f.city.trim(), state: "TX", zip: f.zip.trim() }))}
        data-testid="button-setup-save">Save and continue</Button>
    </div>
  );
}

function ProgramStep({ tenantId, done, needsClassGroup, onDone }: { tenantId: number; done: boolean; needsClassGroup: boolean; onDone: () => void }) {
  return (
    <div className="space-y-3">
      {done && (
        <p className="text-sm text-muted-foreground">
          You have a program. Add another from a template, or go to the next step.
          {needsClassGroup && <> A classroom program needs a class group (its dates) before families can enroll: <Link href="/admin/calendar" className="underline">add one under Schedule &gt; Classes</Link>.</>}
        </p>
      )}
      <ProgramTemplateForm tenantId={tenantId} onCreated={() => onDone()} />
      <p className="text-xs text-muted-foreground">Selling something different? <Link href="/admin/packages" className="underline">Build your own program</Link>.</p>
    </div>
  );
}

function InstructorStep({ tenantId, onDone }: { tenantId: number; onDone: () => void }) {
  const { user } = useAuth();
  const { toast } = useToast();
  const { data: members = [] } = useQuery<Member[]>({ queryKey: ["/api/tenants", tenantId, "members"] });
  const { data: locs = [] } = useQuery<Loc[]>({ queryKey: ["/api/tenants", tenantId, "locations"] });
  const instructors = useMemo(() => members.filter((m) => m.role === "instructor" && m.userId && m.status !== "DISABLED"), [members]);
  const [who, setWho] = useState<string>("");
  const [adding, setAdding] = useState(false);
  const [inv, setInv] = useState({ firstName: "", lastName: "", email: "" });
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("17:00");
  const [loc, setLoc] = useState<string>("");
  useEffect(() => { if (!who && instructors[0]?.userId) setWho(instructors[0].userId); }, [instructors, who]);
  useEffect(() => { if (!loc && locs[0]) setLoc(String(locs[0].id)); }, [locs, loc]);
  const meIsInstructor = instructors.some((m) => m.userId === user?.id);

  const invite = useMutation({
    mutationFn: async (body: { email: string; firstName?: string; lastName?: string }) =>
      (await apiRequest("POST", `/api/tenants/${tenantId}/members/invite`, { ...body, role: "instructor", locationScope: "ALL", instructorType: "BOTH" })).json(),
    onSuccess: (m: Member, body) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "members"] });
      if (m.userId) setWho(m.userId);
      setAdding(false); setInv({ firstName: "", lastName: "", email: "" });
      toast({
        title: body.email === user?.email ? "You're an instructor too" : "Instructor added",
        description: body.email === user?.email ? "Your lessons will show under My day." : `${body.email} gets an email with a link to set their password. The link works for 7 days.`,
      });
    },
    onError: (e: Error) => toast({ title: "Not added", description: e.message, variant: "destructive" }),
  });
  const save = useSave(onDone, "Weekly hours saved", "The office can book lessons in these hours now.");
  const okHours = who && days.length && from < to && loc;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label>Instructor</Label>
        {instructors.length > 0 && (
          <Select value={who} onValueChange={setWho}>
            <SelectTrigger data-testid="select-setup-instructor"><SelectValue placeholder="Pick an instructor" /></SelectTrigger>
            <SelectContent>{instructors.map((m) => <SelectItem key={m.userId!} value={m.userId!}>{personName(m)}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <div className="flex flex-wrap gap-2">
          {!meIsInstructor && user?.email && (
            <Button variant="outline" size="sm" disabled={invite.isPending} onClick={() => invite.mutate({ email: user.email! })} data-testid="button-setup-teach-myself">I teach lessons myself</Button>
          )}
          <Button variant="outline" size="sm" onClick={() => setAdding((a) => !a)} data-testid="button-setup-add-instructor">Add an instructor</Button>
        </div>
        {adding && (
          <div className="grid gap-2 sm:grid-cols-3 rounded-md border p-3">
            <Input placeholder="First name" value={inv.firstName} onChange={(e) => setInv({ ...inv, firstName: e.target.value })} data-testid="input-setup-inst-first" />
            <Input placeholder="Last name" value={inv.lastName} onChange={(e) => setInv({ ...inv, lastName: e.target.value })} data-testid="input-setup-inst-last" />
            <Input placeholder="Email" inputMode="email" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} data-testid="input-setup-inst-email" />
            <Button size="sm" className="sm:col-span-3 sm:justify-self-start" disabled={!/\S+@\S+\.\S+/.test(inv.email) || invite.isPending}
              onClick={() => invite.mutate({ email: inv.email.trim(), firstName: inv.firstName.trim() || undefined, lastName: inv.lastName.trim() || undefined })}
              data-testid="button-setup-invite">Add and email them</Button>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <Label>Days they work</Label>
        <div className="flex flex-wrap gap-1.5">
          {DAYS.map((d, i) => (
            <button key={d} type="button" aria-pressed={days.includes(i)} onClick={() => setDays((xs) => (xs.includes(i) ? xs.filter((x) => x !== i) : [...xs, i].sort()))}
              className={cn("rounded-md border px-3 py-1.5 text-sm", days.includes(i) ? "bg-primary text-primary-foreground border-primary" : "hover:bg-muted")} data-testid={`button-setup-day-${i}`}>{d}</button>
          ))}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="From"><Input type="time" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="input-setup-from" /></Field>
        <Field label="To"><Input type="time" value={to} onChange={(e) => setTo(e.target.value)} data-testid="input-setup-to" /></Field>
        <Field label="Location">
          <Select value={loc} onValueChange={setLoc}>
            <SelectTrigger data-testid="select-setup-location"><SelectValue placeholder={locs.length ? "Pick one" : "Add a location first"} /></SelectTrigger>
            <SelectContent>{locs.map((l) => <SelectItem key={l.id} value={String(l.id)}>{l.name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      </div>
      <Button disabled={!okHours || save.isPending} data-testid="button-setup-save"
        onClick={() => save.mutate(async () => {
          for (const d of days) {
            await apiRequest("POST", `/api/tenants/${tenantId}/availability`, { instructorId: who, locationId: Number(loc), dayOfWeek: d, startTime: from, endTime: to, type: "BOTH" });
          }
        })}>Save hours and continue</Button>
    </div>
  );
}

function VehicleStep({ tenantId, done, onDone }: { tenantId: number; done: boolean; onDone: () => void }) {
  const { data: locs = [] } = useQuery<Loc[]>({ queryKey: ["/api/tenants", tenantId, "locations"] });
  const [name, setName] = useState("");
  const [plate, setPlate] = useState("");
  const save = useSave(onDone, "Vehicle added", "You can now pick this car when you book a lesson.");
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {done && <p className="text-sm text-muted-foreground sm:col-span-2">You already have a car. Add another here, or go to the next step.</p>}
      <Field label="Car"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. White Corolla" data-testid="input-setup-car" /></Field>
      <Field label="Plate (optional)"><Input value={plate} onChange={(e) => setPlate(e.target.value)} data-testid="input-setup-plate" /></Field>
      <Button className="sm:col-span-2 sm:justify-self-start" disabled={!name.trim() || save.isPending} data-testid="button-setup-save"
        onClick={() => save.mutate(() => apiRequest("POST", `/api/tenants/${tenantId}/vehicles`, { name: name.trim(), plate: plate.trim() || null, locationId: locs[0]?.id ?? null }))}>Save and continue</Button>
    </div>
  );
}

function PaymentsStep({ tenantId, onDone }: { tenantId: number; onDone: () => void }) {
  const { toast } = useToast();
  const { data: settings } = useQuery<{ cashEnabled?: boolean; stripeEnabled?: boolean; paypalEnabled?: boolean; authnetEnabled?: boolean }>({ queryKey: ["/api/tenants", tenantId, "payment-settings"] });
  const cash = useMutation({
    mutationFn: async (on: boolean) => (await apiRequest("PUT", `/api/tenants/${tenantId}/payment-settings`, { cashEnabled: on })).json(),
    onSuccess: (_d, on) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "payment-settings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "setup"] });
      toast({ title: on ? "Cash is on" : "Cash is off", description: on ? "Families can choose to pay at the office. You confirm the cash on Today." : undefined });
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  const card = settings?.stripeEnabled || settings?.authnetEnabled || settings?.paypalEnabled;
  return (
    <div className="space-y-3">
      <label className="flex items-center justify-between gap-4 rounded-md border p-3 cursor-pointer">
        <span><span className="font-medium text-sm block">Cash or check at the office</span><span className="text-sm text-muted-foreground">Families enroll online and pay you in person. You confirm it on Today.</span></span>
        <Switch checked={!!settings?.cashEnabled} disabled={cash.isPending} onCheckedChange={(on) => cash.mutate(on)} data-testid="switch-setup-cash" />
      </label>
      <div className="rounded-md border p-3 text-sm">
        <p className="font-medium">Card payments online {card && <span className="text-green-700 text-xs font-normal ml-1">On</span>}</p>
        <p className="text-muted-foreground">Connect Stripe, Authorize.net or PayPal with the keys from your provider's account.</p>
        <Link href="/admin/payment-settings" className="underline inline-block mt-1" data-testid="link-setup-card">Set up card payments</Link>
      </div>
      <Button onClick={onDone} disabled={!settings?.cashEnabled && !card} data-testid="button-setup-save">Continue</Button>
    </div>
  );
}

function PublishStep({ tenantId, onDone }: { tenantId: number; onDone: () => void }) {
  const { toast } = useToast();
  const { data: locs = [] } = useQuery<Loc[]>({ queryKey: ["/api/tenants", tenantId, "locations"] });
  const [loc, setLoc] = useState("");
  const [preview, setPreview] = useState<number | null>(null);
  useEffect(() => { if (!loc && locs[0]) setLoc(String(locs[0].id)); }, [locs, loc]);
  const body = (dryRun: boolean) => ({
    locationId: Number(loc), componentType: "BTW_PRACTICE",
    fromDate: ymd(new Date(Date.now() + 86400000)), toDate: ymd(new Date(Date.now() + 14 * 86400000)), dryRun,
  });
  const run = useMutation({
    mutationFn: async (dryRun: boolean) => (await apiRequest("POST", `/api/tenants/${tenantId}/slots/publish`, body(dryRun))).json(),
    onSuccess: (r: { created: number; slots: unknown[] }, dryRun) => {
      if (dryRun) { setPreview(r.slots.length); return; }
      toast({ title: r.created ? `${r.created} lesson times published` : "Nothing new to publish", description: r.created ? "Families can book them on your website now." : "Those times are already published or busy." });
      if (r.created) onDone();
    },
    onError: (e: Error) => toast({ title: "Not published", description: e.message, variant: "destructive" }),
  });
  useEffect(() => { if (loc) run.mutate(true); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [loc]);
  return (
    <div className="space-y-3">
      <p className="text-sm">We'll publish 1-hour driving lesson times inside your instructors' hours for the next 2 weeks. Lessons already booked are left out.</p>
      {locs.length > 1 && (
        <Field label="Location">
          <Select value={loc} onValueChange={(v) => { setLoc(v); setPreview(null); }}>
            <SelectTrigger data-testid="select-setup-publish-location"><SelectValue /></SelectTrigger>
            <SelectContent>{locs.map((l) => <SelectItem key={l.id} value={String(l.id)}>{l.name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
      )}
      {preview !== null && (
        <p className="text-sm text-muted-foreground" data-testid="text-setup-publish-preview">
          {preview ? `${preview} lesson times are ready to publish.` : "No free times found. Check the instructor hours in step 4."}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!loc || !preview || run.isPending} onClick={() => run.mutate(false)} data-testid="button-setup-save">Publish lesson times</Button>
        <Button asChild variant="outline"><Link href="/admin/slots">Choose times myself</Link></Button>
      </div>
    </div>
  );
}

function Field({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return <div className={cn("space-y-1", className)}><Label>{label}</Label>{children}</div>;
}
