import { useState, useEffect, useRef } from "react";
import { ObjectUploader } from "@/components/ObjectUploader";
import { OwnerNotificationSettingsCard } from "@/components/admin/owner-notification-settings";
import { useTenant } from "@/lib/tenant-context";
import { SimpleModeCard } from "@/components/simple-mode-card";
import { PracticeSchoolCard } from "@/components/practice-school";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { DEFAULT_STEPS } from "@shared/journey";
import type { JourneyConfig, JourneyAudience } from "@shared/schema";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
} from "@/components/ui/form";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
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
import { Skeleton } from "@/components/ui/skeleton";
import {
  Globe,
  CheckCircle,
  AlertCircle,
  Copy,
  RefreshCw,
  Clock,
  XCircle,
  Search,
  CreditCard,
  Shield,
  Loader2,
  Trash2,
  Banknote,
  PenLine,
  Key,
  Plus,
  Check,
  AlertTriangle,
  ExternalLink,
} from "lucide-react";

// ─── Schemas ─────────────────────────────────────────────────────────────────

const generalSchema = z.object({
  name: z.string().min(1, "Name is required"),
  slug: z.string().min(1, "Slug is required").regex(/^[a-z0-9-]+$/, "Only lowercase letters, numbers, and hyphens allowed"),
  phone: z.string().optional(),
  email: z.string().email().optional().or(z.literal("")),
  logoUrl: z.string().optional(),
  showPendingInterest: z.boolean().default(false),
  requireEnrollmentApproval: z.boolean().default(false),
});

const domainSchema = z.object({
  customDomain: z.string().min(1, "Domain is required"),
});

const paymentSettingsSchema = z.object({
  stripeEnabled: z.boolean(),
  stripeSecretKey: z.string().optional().default(""),
  stripePublishableKey: z.string().optional().default(""),
  stripeWebhookSecret: z.string().optional().default(""),
  paypalEnabled: z.boolean(),
  paypalClientId: z.string().optional().default(""),
  paypalClientSecret: z.string().optional().default(""),
  paypalMode: z.enum(["sandbox", "production"]).default("sandbox"),
  cashEnabled: z.boolean(),
  cashRequireSignature: z.boolean(),
  autoExpireEnabled: z.boolean(),
  expireAfterHours: z.number().min(1).max(168),
  // Captured as a percentage (e.g. 3.00) and converted to integer basis points
  // on submit. Server cap is 10% (1000 bps) — see shared/service-fee.ts.
  serviceFeePct: z.number().min(0).max(10),
  // Flat per-transaction admin fee in dollars. Converted to integer cents on
  // submit. Server cap is $100 (10000 cents) — see shared/service-fee.ts.
  serviceFeeFlat: z.number().min(0).max(100),
});

const fontOptions = [
  "Inter", "Poppins", "Roboto", "Open Sans", "Montserrat",
  "Plus Jakarta Sans", "DM Sans", "Outfit", "Space Grotesk",
  "Lora", "Playfair Display", "Merriweather",
];

// ─── Types ────────────────────────────────────────────────────────────────────

type DnsCheckResult = {
  status: "verified" | "not_found" | "error";
  domain: string;
  txtRecordFound: boolean;
  verified: boolean;
  lastChecked: string;
  message: string;
};

interface ApiKey {
  id: number;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

interface NewApiKeyResponse extends ApiKey {
  plainTextKey: string;
}

// ─── General Tab ─────────────────────────────────────────────────────────────

type SlugStatus = "idle" | "checking" | "available" | "taken";

function GeneralTab({ tenantId }: { tenantId: number }) {
  const { toast } = useToast();
  const [slugStatus, setSlugStatus] = useState<SlugStatus>("idle");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [slugConfirmOpen, setSlugConfirmOpen] = useState(false);
  const [pendingFormData, setPendingFormData] = useState<z.infer<typeof generalSchema> | null>(null);
  const [slugSafetyWarnings, setSlugSafetyWarnings] = useState<string[]>([]);

  const { data: tenant, isLoading } = useQuery({
    queryKey: ["/api/tenants", tenantId],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
  });

  const form = useForm({
    resolver: zodResolver(generalSchema),
    values: tenant
      ? { name: tenant.name || "", slug: tenant.slug || "", phone: tenant.phone || "", email: tenant.email || "", logoUrl: tenant.logoUrl || "", showPendingInterest: !!tenant.showPendingInterest, requireEnrollmentApproval: !!tenant.requireEnrollmentApproval }
      : { name: "", slug: "", phone: "", email: "", logoUrl: "", showPendingInterest: false, requireEnrollmentApproval: false },
  });

  const watchedSlug = form.watch("slug");

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const trimmed = watchedSlug?.trim();
    if (!trimmed || trimmed === tenant?.slug) {
      setSlugStatus("idle");
      return;
    }
    if (!/^[a-z0-9-]+$/.test(trimmed)) {
      setSlugStatus("idle");
      return;
    }
    setSlugStatus("checking");
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/tenants/check-slug?slug=${encodeURIComponent(trimmed)}&excludeId=${tenantId}`,
          { credentials: "include" }
        );
        if (!res.ok) { setSlugStatus("idle"); return; }
        const data = await res.json();
        setSlugStatus(data.available ? "available" : "taken");
      } catch {
        setSlugStatus("idle");
      }
    }, 500);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [watchedSlug, tenant?.slug, tenantId]);

  const mutation = useMutation({
    mutationFn: async (data: z.infer<typeof generalSchema> & { confirmSlugChange?: boolean }) =>
      apiRequest("PATCH", `/api/tenants/${tenantId}`, data),
    onSuccess: (_res, variables) => {
      const slugChanged = variables.slug !== tenant?.slug;
      queryClient.invalidateQueries({ queryKey: ["/api/tenants"] });
      if (slugChanged) {
        queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] });
        queryClient.invalidateQueries({ queryKey: ["/api/platform/tenants"] });
        queryClient.invalidateQueries({ queryKey: ["/api/platform/tenants", tenantId] });
      }
      setSlugStatus("idle");
      toast({ title: "Settings saved", description: slugChanged ? "URL slug has been updated. Bookmarked links using the old slug will no longer work." : undefined });
    },
    onError: (error: any, variables) => {
      const msg = error?.message || "";
      // Handle 422 requiresConfirmation — server detected active payments / API keys
      if (msg.startsWith("422:")) {
        try {
          const body = JSON.parse(msg.slice(4).trim());
          if (body.requiresConfirmation) {
            setPendingFormData(variables);
            setSlugSafetyWarnings(body.warnings || []);
            setSlugConfirmOpen(true);
            return;
          }
        } catch {}
      }
      if (msg.includes("409") || msg.toLowerCase().includes("slug")) {
        setSlugStatus("taken");
        toast({ title: "Slug already taken", description: "This URL slug is already in use. Please choose a different one.", variant: "destructive" });
      } else {
        toast({ title: "Couldn't save settings", variant: "destructive" });
      }
    },
  });

  const handleFormSubmit = (data: z.infer<typeof generalSchema>) => {
    mutation.mutate(data);
  };

  const confirmSlugChange = () => {
    if (pendingFormData) {
      mutation.mutate({ ...pendingFormData, confirmSlugChange: true });
    }
    setSlugConfirmOpen(false);
    setPendingFormData(null);
  };

  if (isLoading) return <TabSkeleton />;

  const slugStatusEl = (() => {
    if (slugStatus === "checking") return (
      <p className="text-xs text-muted-foreground flex items-center gap-1 mt-1" data-testid="text-slug-checking">
        <Loader2 className="h-3 w-3 animate-spin" /> Checking availability...
      </p>
    );
    if (slugStatus === "available") return (
      <p className="text-xs text-green-600 dark:text-green-400 flex items-center gap-1 mt-1" data-testid="text-slug-available">
        <CheckCircle className="h-3 w-3" /> Available
      </p>
    );
    if (slugStatus === "taken") return (
      <p className="text-xs text-destructive flex items-center gap-1 mt-1" data-testid="text-slug-taken">
        <XCircle className="h-3 w-3" /> Already taken — choose a different slug
      </p>
    );
    return null;
  })();

  return (
    <div className="max-w-2xl">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">General Information</CardTitle>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit(handleFormSubmit)} className="space-y-4">
              <FormField control={form.control} name="name" render={({ field }) => (
                <FormItem>
                  <FormLabel>School Name</FormLabel>
                  <FormControl><Input {...field} data-testid="input-school-name" /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="slug" render={({ field }) => (
                <FormItem>
                  <FormLabel>URL Slug</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      data-testid="input-slug"
                      onChange={(e) => {
                        const sanitized = e.target.value
                          .toLowerCase()
                          .replace(/\s+/g, "-")
                          .replace(/[^a-z0-9-]/g, "");
                        field.onChange(sanitized);
                      }}
                    />
                  </FormControl>
                  <FormDescription>Used in your school's URL (e.g. {import.meta.env.VITE_PLATFORM_DOMAIN || "drivorata.com"}/site/<strong>{watchedSlug || "your-slug"}</strong>). Only lowercase letters, numbers, and hyphens.</FormDescription>
                  {slugStatusEl}
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="email" render={({ field }) => (
                <FormItem>
                  <FormLabel>Contact Email</FormLabel>
                  <FormControl><Input {...field} type="email" data-testid="input-email" /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="phone" render={({ field }) => (
                <FormItem>
                  <FormLabel>Phone</FormLabel>
                  <FormControl><Input {...field} data-testid="input-phone" /></FormControl>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="logoUrl" render={({ field }) => (
                <FormItem>
                  <FormLabel>Logo</FormLabel>
                  {/* ST3: upload with a preview; the link box stays for a logo hosted elsewhere. */}
                  <div className="flex items-center gap-3 flex-wrap">
                    {field.value ? (
                      <img src={field.value} alt="School logo" className="h-14 w-auto max-w-[180px] rounded border bg-background object-contain p-1" data-testid="img-logo-preview" />
                    ) : (
                      <div className="flex h-14 w-24 items-center justify-center rounded border border-dashed text-xs text-muted-foreground">No logo</div>
                    )}
                    <ObjectUploader onUploaded={(url: string) => field.onChange(url)} buttonClassName="shrink-0">
                      <span data-testid="button-upload-logo">{field.value ? "Replace" : "Upload logo"}</span>
                    </ObjectUploader>
                  </div>
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer">Use a link instead</summary>
                    <FormControl><Input {...field} className="mt-2" placeholder="https://..." data-testid="input-logo-url" /></FormControl>
                  </details>
                  <FormMessage />
                </FormItem>
              )} />
              <FormField control={form.control} name="showPendingInterest" render={({ field }) => (
                <FormItem className="flex items-center justify-between rounded-md border p-3">
                  <div className="pr-4">
                    <FormLabel className="m-0">Show "considering" hint on class group picker</FormLabel>
                    <FormDescription>
                      Displays a soft social-proof indicator (e.g. "3 considering") next to scheduled classes on your public site when shoppers have started checkout for a class group. Capacity and seat availability are unaffected.
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      checked={!!field.value}
                      onCheckedChange={field.onChange}
                      data-testid="switch-show-pending-interest"
                    />
                  </FormControl>
                </FormItem>
              )} />
              <FormField control={form.control} name="requireEnrollmentApproval" render={({ field }) => (
                <FormItem className="flex items-center justify-between rounded-md border p-3">
                  <div className="pr-4">
                    <FormLabel className="m-0">Approve each new enrollment</FormLabel>
                    <FormDescription>
                      After a card payment, the enrollment waits on the Enrollments page under "Paid, needs approval". The student gets their hours but can't book lessons until you approve, and approving emails them their next step. Cash payments you confirm in person don't need a second approval.
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch
                      checked={!!field.value}
                      onCheckedChange={field.onChange}
                      data-testid="switch-require-enrollment-approval"
                    />
                  </FormControl>
                </FormItem>
              )} />
              <Button
                type="submit"
                disabled={mutation.isPending || slugStatus === "taken" || slugStatus === "checking"}
                data-testid="button-save-settings"
              >
                {mutation.isPending ? "Saving..." : "Save Settings"}
              </Button>
            </form>
          </Form>
        </CardContent>
      </Card>

      <AlertDialog open={slugConfirmOpen} onOpenChange={setSlugConfirmOpen}>
        <AlertDialogContent data-testid="dialog-slug-change-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-500" />
              Confirm URL Slug Change
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                <p>
                  You are changing your URL slug from <strong className="text-foreground">{tenant?.slug}</strong> to <strong className="text-foreground">{pendingFormData?.slug}</strong>. This will affect:
                </p>
                <ul className="list-disc pl-5 space-y-1 text-sm">
                  <li>All bookmarked links using the current slug will stop working</li>
                  <li>The public site URL will change immediately</li>
                  <li>External websites using your API will need to update their URLs</li>
                </ul>
                {slugSafetyWarnings.length > 0 && (
                  <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-md p-3 space-y-1">
                    <p className="text-sm font-medium text-amber-800 dark:text-amber-300 flex items-center gap-1">
                      <AlertTriangle className="h-4 w-4" /> Active Integrations Detected
                    </p>
                    {slugSafetyWarnings.map((w, i) => (
                      <p key={i} className="text-xs text-amber-700 dark:text-amber-400">• {w}</p>
                    ))}
                  </div>
                )}
                <p className="text-sm font-medium">Are you sure you want to proceed?</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-slug-change-cancel">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmSlugChange}
              className="bg-amber-600 hover:bg-amber-700"
              data-testid="button-slug-change-confirm"
            >
              Yes, change anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** SET-1: the school's rules, one group per tab. Shares the tenant query with GeneralTab. */
function RulesTab({ tenantId, group }: { tenantId: number; group: "scheduling" | "journey" | "fees" }) {
  const { data: tenant, isLoading } = useQuery<any>({
    queryKey: ["/api/tenants", tenantId],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
  });
  if (isLoading || !tenant) return <TabSkeleton rows={2} />;
  return (
    <div className="max-w-2xl">
      {group === "scheduling" && <>
        <PairLessonCard tenantId={tenantId} minutes={tenant.pairLessonMinutes ?? 120} />
        <SelfBookingCard tenantId={tenantId} tenant={tenant} />
      </>}
      {group === "journey" && <>
        <JourneyCardSettings tenantId={tenantId} config={tenant.journeyConfig ?? null} emails={!!tenant.journeyEmails} />
        <RoadTestRulesCard tenantId={tenantId} rules={tenant.roadTestRules ?? null} />
      </>}
      {group === "fees" && <FeesCard tenantId={tenantId} tenant={tenant} />}
    </div>
  );
}

const SETTINGS_TABS = ["general", "scheduling", "journey", "fees", "communications", "domain", "theme"] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number];

/** SCH-3: how long a paired teen lesson runs (half driving, half observing). */
function PairLessonCard({ tenantId, minutes }: { tenantId: number; minutes: number }) {
  const { toast } = useToast();
  const [value, setValue] = useState(String(minutes));
  useEffect(() => setValue(String(minutes)), [minutes]);
  const save = useMutation({
    mutationFn: async () => apiRequest("PATCH", `/api/tenants/${tenantId}`, { pairLessonMinutes: Number(value) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] });
      toast({ title: "Pair lesson length saved" });
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-lg">Pair lessons</CardTitle>
        <CardDescription>
          Two teen students share one car. Each drives for half the lesson and observes for the other half.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="pair-minutes">Lesson length (minutes)</Label>
          <Input id="pair-minutes" type="number" min={30} max={480} step={15} value={value}
            onChange={(e) => setValue(e.target.value)} className="w-32" data-testid="input-pair-lesson-minutes" />
        </div>
        <Button onClick={() => save.mutate()} disabled={save.isPending || Number(value) === minutes} data-testid="button-save-pair-minutes">
          Save
        </Button>
      </CardContent>
    </Card>
  );
}

/** STU-3: when a student may take the road test. Blank stored rules = Texas defaults. */
const ROAD_TEST_DEFAULTS = { enforce: true, requireHours: true, minAge: 16, permitDaysUnder18: 180, permitDaysAdult: 0, blockOnOwed: true };
function RoadTestRulesCard({ tenantId, rules }: { tenantId: number; rules: Partial<typeof ROAD_TEST_DEFAULTS> | null }) {
  const { toast } = useToast();
  const initial = () => ({ ...ROAD_TEST_DEFAULTS, ...(rules ?? {}) });
  const [v, setV] = useState(initial);
  useEffect(() => setV(initial()), [rules]);
  const save = useMutation({
    mutationFn: async () => apiRequest("PATCH", `/api/tenants/${tenantId}`, { roadTestRules: v }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] });
      toast({ title: "Road test rules saved" });
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  const num = (k: "minAge" | "permitDaysUnder18" | "permitDaysAdult", label: string) => (
    <div className="space-y-1">
      <Label htmlFor={`rt-${k}`}>{label}</Label>
      <Input id={`rt-${k}`} type="number" min={0} value={v[k]} onChange={(e) => setV({ ...v, [k]: Math.max(0, parseInt(e.target.value || "0", 10)) })} data-testid={`input-road-test-${k}`} />
    </div>
  );
  const toggle = (k: "enforce" | "requireHours" | "blockOnOwed", label: string, help: string) => (
    <div className="flex items-center justify-between gap-4">
      <div>
        <Label>{label}</Label>
        <p className="text-xs text-muted-foreground">{help}</p>
      </div>
      <Switch checked={v[k]} onCheckedChange={(c) => setV({ ...v, [k]: c })} data-testid={`switch-road-test-${k}`} />
    </div>
  );
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-lg">Road test eligibility</CardTitle>
        <CardDescription>
          Shown on each student's profile. The defaults follow Texas rules; change them to match your school.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {num("minAge", "Minimum age")}
          {num("permitDaysUnder18", "Permit held (days), under 18")}
          {num("permitDaysAdult", "Permit held (days), 18 and over")}
        </div>
        {toggle("requireHours", "All program hours attended", "Classroom, driving practice and observation.")}
        {toggle("blockOnOwed", "Nothing owed", "Unpaid fees make the student not eligible.")}
        {toggle("enforce", "Refuse road test bookings when not eligible", "Admins can still book with a reason, which is logged.")}
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-road-test">Save rules</Button>
      </CardContent>
    </Card>
  );
}

/** SCH-4: limits on students booking published slots themselves. */
function SelfBookingCard({ tenantId, tenant }: { tenantId: number; tenant: any }) {
  const { toast } = useToast();
  const initial = () => ({
    ahead: String(tenant.studentBookAheadDays ?? 14),
    notice: String(tenant.studentMinNoticeHours ?? 24),
    max: String(tenant.studentMaxFutureBookings ?? 3),
  });
  const [v, setV] = useState(initial);
  useEffect(() => setV(initial()), [tenant.studentBookAheadDays, tenant.studentMinNoticeHours, tenant.studentMaxFutureBookings]);
  const save = useMutation({
    mutationFn: async () => apiRequest("PATCH", `/api/tenants/${tenantId}`, {
      studentBookAheadDays: Number(v.ahead), studentMinNoticeHours: Number(v.notice), studentMaxFutureBookings: Number(v.max),
    }),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] }); toast({ title: "Booking limits saved" }); },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  const field = (k: "ahead" | "notice" | "max", label: string) => (
    <div className="space-y-1">
      <Label htmlFor={`sb-${k}`}>{label}</Label>
      <Input id={`sb-${k}`} type="number" min={0} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} data-testid={`input-self-booking-${k}`} />
    </div>
  );
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-lg">Students booking online</CardTitle>
        <CardDescription>Students book only the slots you publish under Open slots. These limits apply to them, not to the office.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {field("ahead", "Book up to (days ahead)")}
          {field("notice", "Minimum notice (hours)")}
          {field("max", "Upcoming lessons at a time")}
        </div>
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-self-booking">Save limits</Button>
      </CardContent>
    </Card>
  );
}

/** STU-2: reword or hide journey steps; email students when a step completes. */
function JourneyCardSettings({ tenantId, config, emails }: { tenantId: number; config: JourneyConfig | null; emails: boolean }) {
  const { toast } = useToast();
  const [aud, setAud] = useState<JourneyAudience>("TEEN");
  const [v, setV] = useState<JourneyConfig>(config ?? {});
  const [mail, setMail] = useState(emails);
  useEffect(() => { setV(config ?? {}); setMail(emails); }, [config, emails]);
  const save = useMutation({
    mutationFn: async () => {
      // Drop empty entries so defaults keep applying.
      const clean: JourneyConfig = {};
      for (const a of ["TEEN", "ADULT"] as const) {
        const steps = Object.fromEntries(Object.entries(v[a] ?? {})
          .map(([k, t]) => [k, { ...(t.label?.trim() ? { label: t.label.trim() } : {}), ...(t.action?.trim() ? { action: t.action.trim() } : {}), ...(t.hidden ? { hidden: true } : {}) }])
          .filter(([, t]) => Object.keys(t as object).length > 0));
        if (Object.keys(steps).length) clean[a] = steps;
      }
      return apiRequest("PATCH", `/api/tenants/${tenantId}`, { journeyConfig: clean, journeyEmails: mail });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] });
      toast({ title: "Journey saved" });
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  const set = (key: string, patch: { label?: string; action?: string; hidden?: boolean }) =>
    setV({ ...v, [aud]: { ...(v[aud] ?? {}), [key]: { ...(v[aud]?.[key] ?? {}), ...patch } } });
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-lg">Student journey</CardTitle>
        <CardDescription>
          Students and parents see "Step N of M" and what to do next. Steps complete from your records; leave a box empty to keep the default wording.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label>Email when a step is done</Label>
            <p className="text-xs text-muted-foreground">Payment and approval already send their own emails.</p>
          </div>
          <Switch checked={mail} onCheckedChange={setMail} data-testid="switch-journey-emails" />
        </div>
        <div className="flex gap-2">
          {(["TEEN", "ADULT"] as const).map((a) => (
            <Button key={a} size="sm" variant={aud === a ? "default" : "outline"} onClick={() => setAud(a)} data-testid={`button-journey-${a}`}>
              {a === "TEEN" ? "Teen" : "Adult"}
            </Button>
          ))}
        </div>
        <div className="space-y-2">
          {DEFAULT_STEPS[aud].map((d, i) => {
            const t = v[aud]?.[d.key] ?? {};
            return (
              <div key={d.key} className="grid gap-2 sm:grid-cols-[24px_1fr_1.5fr_auto] items-center" data-testid={`journey-setting-${aud}-${d.key}`}>
                <span className="text-sm text-muted-foreground">{i + 1}.</span>
                <Input className="h-8" placeholder={d.label} value={t.label ?? ""} onChange={(e) => set(d.key, { label: e.target.value })} />
                <Input className="h-8" placeholder={d.action ?? "No action"} value={t.action ?? ""} disabled={!d.action}
                  onChange={(e) => set(d.key, { action: e.target.value })} />
                <label className="flex items-center gap-1.5 text-xs whitespace-nowrap">
                  <Switch checked={!t.hidden} onCheckedChange={(c) => set(d.key, { hidden: !c })} /> Show
                </label>
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">Steps for things a program doesn't include are skipped automatically, as is office approval when you don't require it.</p>
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-journey">Save journey</Button>
      </CardContent>
    </Card>
  );
}

/** FEE-1: no-show and late-change fees. */
function FeesCard({ tenantId, tenant }: { tenantId: number; tenant: any }) {
  const { toast } = useToast();
  const dollars = (c: number | null | undefined) => ((c ?? 0) / 100).toFixed(2);
  const initial = () => ({
    noShow: dollars(tenant.noShowFeeCents),
    late: dollars(tenant.lateChangeFeeCents),
    window: tenant.lateChangeWindowHours == null ? "" : String(tenant.lateChangeWindowHours),
    forfeit: tenant.noShowForfeitsHours ?? true,
    block: tenant.feesBlockBooking ?? true,
  });
  const [v, setV] = useState(initial);
  useEffect(() => setV(initial()), [tenant]);
  const save = useMutation({
    mutationFn: async () => apiRequest("PATCH", `/api/tenants/${tenantId}`, {
      noShowFeeCents: Math.round(Number(v.noShow || 0) * 100),
      lateChangeFeeCents: Math.round(Number(v.late || 0) * 100),
      lateChangeWindowHours: v.window === "" ? null : Number(v.window),
      noShowForfeitsHours: v.forfeit,
      feesBlockBooking: v.block,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] });
      toast({ title: "Fee settings saved" });
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });
  return (
    <Card className="mt-4">
      <CardHeader>
        <CardTitle className="text-lg">No-show and late-change fees</CardTitle>
        <CardDescription>
          Set a fee to $0 to turn it off. The student and parent are emailed when a fee applies, and can pay it from their account or at the office.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1">
            <Label htmlFor="fee-noshow">No-show fee ($)</Label>
            <Input id="fee-noshow" type="number" min={0} step="0.01" value={v.noShow} onChange={(e) => setV({ ...v, noShow: e.target.value })} data-testid="input-fee-noshow" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="fee-late">Late cancel or reschedule fee ($)</Label>
            <Input id="fee-late" type="number" min={0} step="0.01" value={v.late} onChange={(e) => setV({ ...v, late: e.target.value })} data-testid="input-fee-late" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="fee-window">"Late" means within (hours)</Label>
            <Input id="fee-window" type="number" min={0} max={336} placeholder={String(tenant.cancellationWindowHours ?? 24)} value={v.window}
              onChange={(e) => setV({ ...v, window: e.target.value })} data-testid="input-fee-window" />
          </div>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label>No-shows lose the lesson's hours</Label>
            <p className="text-xs text-muted-foreground">When off, the student keeps the hours and only pays the fee.</p>
          </div>
          <Switch checked={v.forfeit} onCheckedChange={(c) => setV({ ...v, forfeit: c })} data-testid="switch-fee-forfeit" />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label>Fees must be paid before the next booking</Label>
            <p className="text-xs text-muted-foreground">Waiving a fee also lifts the block.</p>
          </div>
          <Switch checked={v.block} onCheckedChange={(c) => setV({ ...v, block: c })} data-testid="switch-fee-block" />
        </div>
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-fees">Save fees</Button>
      </CardContent>
    </Card>
  );
}

// ─── Domain Tab ──────────────────────────────────────────────────────────────

function DomainTab({ tenantId }: { tenantId: number }) {
  const { toast } = useToast();
  const [verificationToken, setVerificationToken] = useState<string | null>(null);
  const [dnsCheckResult, setDnsCheckResult] = useState<DnsCheckResult | null>(null);

  const { data: tenant, isLoading } = useQuery({
    queryKey: ["/api/tenants", tenantId],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
  });

  const form = useForm({
    resolver: zodResolver(domainSchema),
    values: { customDomain: tenant?.customDomain || "" },
  });

  const saveDomainMutation = useMutation({
    mutationFn: async (data: z.infer<typeof domainSchema>) =>
      apiRequest("PATCH", `/api/tenants/${tenantId}`, { customDomain: data.customDomain, domainVerified: false }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] });
      setVerificationToken(null);
      setDnsCheckResult(null);
      toast({ title: "Domain saved" });
    },
    onError: () => toast({ title: "Couldn't save domain", variant: "destructive" }),
  });

  const verifyMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/tenants/${tenantId}/domain/verify`);
      return res.json();
    },
    onSuccess: (data) => {
      setVerificationToken(data.token);
      setDnsCheckResult(null);
      toast({ title: "Verification token generated" });
    },
    onError: () => toast({ title: "Couldn't start the domain check", variant: "destructive" }),
  });

  const checkDnsMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/tenants/${tenantId}/domain/check`);
      return res.json() as Promise<DnsCheckResult>;
    },
    onSuccess: (data) => {
      setDnsCheckResult(data);
      if (data.verified) {
        queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId] });
        toast({ title: "Domain verified", description: "DNS TXT record found and domain is now verified." });
      } else {
        toast({ title: "DNS record not found yet", description: "Propagation can take up to 48 hours." });
      }
    },
    onError: () => toast({ title: "Couldn't check your domain", variant: "destructive" }),
  });

  if (isLoading) return <TabSkeleton />;

  const getStatusBadge = () => {
    if (tenant?.domainVerified) return (
      <Badge variant="default" className="bg-green-600" data-testid="badge-domain-verified">
        <CheckCircle className="h-3 w-3 mr-1" /> Verified
      </Badge>
    );
    if (tenant?.customDomain && tenant?.domainVerificationToken) return (
      <Badge variant="secondary" data-testid="badge-pending-verification">
        <Clock className="h-3 w-3 mr-1" /> Pending Verification
      </Badge>
    );
    if (tenant?.customDomain) return (
      <Badge variant="secondary" data-testid="badge-unverified">
        <AlertCircle className="h-3 w-3 mr-1" /> Unverified
      </Badge>
    );
    return null;
  };

  const tokenToDisplay = verificationToken || tenant?.domainVerificationToken;

  return (
    <div className="max-w-2xl space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-lg flex items-center gap-2">
            <Globe className="h-5 w-5" /> Domain Configuration
          </CardTitle>
          {getStatusBadge()}
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit((data) => saveDomainMutation.mutate(data))} className="space-y-4">
              <FormField control={form.control} name="customDomain" render={({ field }) => (
                <FormItem>
                  <FormLabel>Custom Domain</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder="www.yourdrivingschool.com" data-testid="input-custom-domain" />
                  </FormControl>
                  <FormDescription>
                    Enter your custom domain. You'll need to configure DNS to point to this platform.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )} />
              <Button type="submit" disabled={saveDomainMutation.isPending} data-testid="button-save-domain">
                {saveDomainMutation.isPending ? "Saving..." : "Save Domain"}
              </Button>
            </form>
          </Form>
        </CardContent>
      </Card>

      {tenant?.customDomain && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Domain Verification</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {!tokenToDisplay ? (
              <>
                <p className="text-sm text-muted-foreground">
                  To verify ownership of your domain, generate a verification token and add it as a DNS TXT record.
                </p>
                <Button onClick={() => verifyMutation.mutate()} disabled={verifyMutation.isPending} variant="outline" data-testid="button-generate-token">
                  Generate Verification Token
                </Button>
              </>
            ) : (
              <div className="space-y-4">
                <div className="p-3 bg-muted rounded-md">
                  <p className="text-xs text-muted-foreground mb-1">DNS TXT Record Value:</p>
                  <div className="flex items-center gap-2">
                    <code className="text-sm flex-1 break-all" data-testid="text-verification-token">
                      driveSchool-verify={tokenToDisplay}
                    </code>
                    <Button size="icon" variant="ghost" onClick={() => {
                      navigator.clipboard.writeText(`driveSchool-verify=${tokenToDisplay}`);
                      toast({ title: "Copied to clipboard" });
                    }} data-testid="button-copy-token">
                      <Copy className="h-4 w-4" />
                    </Button>
                  </div>
                </div>

                {!tenant.domainVerified && (
                  <div className="p-3 bg-muted rounded-md space-y-2">
                    <p className="text-xs font-medium">Instructions:</p>
                    <ol className="text-xs text-muted-foreground list-decimal list-inside space-y-1">
                      <li>Log in to your domain registrar (GoDaddy, Namecheap, etc.)</li>
                      <li>Navigate to DNS settings for <strong>{tenant.customDomain}</strong></li>
                      <li>Add a new TXT record with the value shown above</li>
                      <li>Wait for DNS propagation (can take up to 48 hours)</li>
                      <li>Use "Check DNS Status" below to verify — it will automatically confirm once found</li>
                    </ol>
                  </div>
                )}

                <Button onClick={() => verifyMutation.mutate()} disabled={verifyMutation.isPending} variant="outline" size="sm" data-testid="button-regenerate-token">
                  <RefreshCw className="h-4 w-4 mr-1" /> Regenerate Token
                </Button>

                <div className="border-t pt-4 space-y-3">
                  <p className="text-sm font-medium">DNS Propagation Status</p>
                  {dnsCheckResult && (
                    <div className={`p-3 rounded-md flex items-start gap-2 ${
                      dnsCheckResult.verified
                        ? "bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800"
                        : dnsCheckResult.status === "error"
                          ? "bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800"
                          : "bg-yellow-50 dark:bg-yellow-950/30 border border-yellow-200 dark:border-yellow-800"
                    }`} data-testid="dns-check-result">
                      {dnsCheckResult.verified
                        ? <CheckCircle className="h-4 w-4 text-green-600 dark:text-green-400 mt-0.5 shrink-0" />
                        : dnsCheckResult.status === "error"
                          ? <XCircle className="h-4 w-4 text-red-600 dark:text-red-400 mt-0.5 shrink-0" />
                          : <Clock className="h-4 w-4 text-yellow-600 dark:text-yellow-400 mt-0.5 shrink-0" />}
                      <div>
                        <p className={`text-sm font-medium ${
                          dnsCheckResult.verified ? "text-green-800 dark:text-green-300"
                            : dnsCheckResult.status === "error" ? "text-red-800 dark:text-red-300"
                              : "text-yellow-800 dark:text-yellow-300"
                        }`} data-testid="text-dns-status">
                          {dnsCheckResult.verified ? "Verified — TXT Record Detected"
                            : dnsCheckResult.status === "error" ? "DNS Lookup Error"
                              : "TXT Record Not Found"}
                        </p>
                        <p className="text-xs text-muted-foreground mt-1" data-testid="text-dns-message">{dnsCheckResult.message}</p>
                      </div>
                    </div>
                  )}
                  <div className="flex items-center gap-2 flex-wrap">
                    <Button onClick={() => checkDnsMutation.mutate()} disabled={checkDnsMutation.isPending} variant="outline" data-testid="button-check-dns">
                      {checkDnsMutation.isPending
                        ? <><RefreshCw className="h-4 w-4 mr-1 animate-spin" />Checking...</>
                        : <><Search className="h-4 w-4 mr-1" />Check DNS Status</>}
                    </Button>
                  </div>
                  {(tenant.lastDomainCheck || dnsCheckResult?.lastChecked) && (
                    <p className="text-xs text-muted-foreground" data-testid="text-last-checked">
                      Last checked: {new Date(dnsCheckResult?.lastChecked || tenant.lastDomainCheck).toLocaleString()}
                    </p>
                  )}
                  {!tenant.domainVerified && !dnsCheckResult?.verified && (
                    <p className="text-xs text-muted-foreground">
                      Click "Check DNS Status" to look up your TXT record. Once found, your domain will be verified automatically.
                    </p>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {tenant?.domainVerified && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <CheckCircle className="h-5 w-5 text-green-600" /> Domain Verified
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            <p className="text-sm text-muted-foreground">
              Your domain <strong>{tenant.customDomain}</strong> has been verified. Your site is accessible at this domain once DNS A/CNAME records are properly configured to point to this platform.
            </p>
            <p className="text-xs text-muted-foreground">
              To change your domain, enter a new domain above and save. This will reset the verification status.
            </p>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ─── Theme Tab ───────────────────────────────────────────────────────────────

function ThemeTab({ tenantId, tenantName }: { tenantId: number; tenantName: string }) {
  const { toast } = useToast();

  const { data: theme, isLoading } = useQuery({
    queryKey: ["/api/tenants", tenantId, "theme"],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/theme`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
  });

  const form = useForm({
    values: {
      primaryColor: theme?.primaryColor || "#2563eb",
      secondaryColor: theme?.secondaryColor || "#64748b",
      accentColor: theme?.accentColor || "#f59e0b",
      backgroundColor: theme?.backgroundColor || "#ffffff",
      textColor: theme?.textColor || "#1e293b",
      fontFamily: theme?.fontFamily || "Inter",
      headingFont: theme?.headingFont || "Inter",
      borderRadius: theme?.borderRadius || "8px",
    },
  });

  const mutation = useMutation({
    mutationFn: async (data: any) => apiRequest("PUT", `/api/tenants/${tenantId}/theme`, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "theme"] });
      toast({ title: "Theme saved" });
    },
    onError: () => toast({ title: "Couldn't save theme", variant: "destructive" }),
  });

  if (isLoading) return <TabSkeleton />;

  const watchedValues = form.watch();

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Colors & Fonts</CardTitle>
        </CardHeader>
        <CardContent>
          <Form {...form}>
            <form onSubmit={form.handleSubmit((data) => mutation.mutate(data))} className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                {[
                  { name: "primaryColor" as const, label: "Primary Color", testId: "input-primary-color" },
                  { name: "secondaryColor" as const, label: "Secondary Color", testId: "input-secondary-color" },
                  { name: "accentColor" as const, label: "Accent Color", testId: "input-accent-color" },
                  { name: "backgroundColor" as const, label: "Background", testId: "input-bg-color" },
                  { name: "textColor" as const, label: "Text Color", testId: "input-text-color" },
                ].map(({ name, label, testId }) => (
                  <FormField key={name} control={form.control} name={name} render={({ field }) => (
                    <FormItem>
                      <FormLabel>{label}</FormLabel>
                      <FormControl>
                        <div className="flex items-center gap-2">
                          <input type="color" value={field.value} onChange={field.onChange}
                            className="h-9 w-9 rounded-md border cursor-pointer" data-testid={testId} />
                          <Input {...field} className="flex-1" />
                        </div>
                      </FormControl>
                    </FormItem>
                  )} />
                ))}
              </div>
              <FormField control={form.control} name="fontFamily" render={({ field }) => (
                <FormItem>
                  <FormLabel>Body Font</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger data-testid="select-body-font"><SelectValue /></SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {fontOptions.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </FormItem>
              )} />
              <FormField control={form.control} name="headingFont" render={({ field }) => (
                <FormItem>
                  <FormLabel>Heading Font</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger data-testid="select-heading-font"><SelectValue /></SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {fontOptions.map((f) => <SelectItem key={f} value={f}>{f}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </FormItem>
              )} />
              <Button type="submit" disabled={mutation.isPending} data-testid="button-save-theme">
                {mutation.isPending ? "Saving..." : "Save Theme"}
              </Button>
            </form>
          </Form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Preview</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="rounded-md border p-4 space-y-3"
            style={{ backgroundColor: watchedValues.backgroundColor, color: watchedValues.textColor, fontFamily: watchedValues.fontFamily }}>
            <h3 className="text-xl font-bold" style={{ fontFamily: watchedValues.headingFont }}>{tenantName}</h3>
            <p className="text-sm opacity-70">Welcome to our driving school. We offer comprehensive driver education programs.</p>
            <div className="flex items-center gap-2 flex-wrap">
              <button className="px-4 py-2 rounded-md text-sm font-medium text-white" style={{ backgroundColor: watchedValues.primaryColor }}>Primary Button</button>
              <button className="px-4 py-2 rounded-md text-sm font-medium text-white" style={{ backgroundColor: watchedValues.secondaryColor }}>Secondary</button>
              <button className="px-4 py-2 rounded-md text-sm font-medium text-white" style={{ backgroundColor: watchedValues.accentColor }}>Accent</button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ─── Payments Tab ─────────────────────────────────────────────────────────────

interface EmailTemplateItem {
  key: "enrollment_received" | "payment_received";
  label: string;
  description: string;
  defaultSubject: string;
  defaultBody: string;
  placeholders: string[];
  subjectOverride: string | null;
  bodyOverride: string | null;
  updatedAt: string | null;
}

function CommunicationsTab({ tenantId }: { tenantId: number }) {
  const { toast } = useToast();
  const { data, isLoading } = useQuery<{ items: EmailTemplateItem[] }>({
    queryKey: ["/api/tenants", tenantId, "email-templates"],
    queryFn: async () => {
      const res = await apiRequest("GET", `/api/tenants/${tenantId}/email-templates`);
      return res.json();
    },
  });

  if (isLoading) return <TabSkeleton rows={2} />;

  return (
    <div className="space-y-6">
      <OwnerNotificationSettingsCard tenantId={tenantId} />
      <Card>
        <CardHeader>
          <CardTitle>Enrollment & Payment Emails</CardTitle>
          <CardDescription>
            Customize the automatic emails students receive when they enroll and when their payment lands. Leave a field blank to use the default copy.
            Every email also includes the enrollment details (reference, class, dates, location, amount) — use <code>{"{{enrollmentDetails}}"}</code> to place them; otherwise they're added at the end.
          </CardDescription>
        </CardHeader>
      </Card>
      {(data?.items ?? []).map((tpl) => (
        <EmailTemplateCard key={tpl.key} tenantId={tenantId} tpl={tpl} onSaved={() => {
          queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "email-templates"] });
          toast({ title: "Template saved" });
        }} />
      ))}
    </div>
  );
}

function EmailTemplateCard({
  tenantId,
  tpl,
  onSaved,
}: {
  tenantId: number;
  tpl: EmailTemplateItem;
  onSaved: () => void;
}) {
  const [subject, setSubject] = useState(tpl.subjectOverride ?? "");
  const [body, setBody] = useState(tpl.bodyOverride ?? "");
  const isOverridden = !!(tpl.subjectOverride || tpl.bodyOverride);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PUT", `/api/tenants/${tenantId}/email-templates/${tpl.key}`, {
        subjectOverride: subject.trim() || null,
        bodyOverride: body.trim() || null,
      });
      return res.json();
    },
    onSuccess: () => onSaved(),
  });

  const resetMutation = useMutation({
    mutationFn: async () => {
      await apiRequest("PUT", `/api/tenants/${tenantId}/email-templates/${tpl.key}`, {
        subjectOverride: null,
        bodyOverride: null,
      });
    },
    onSuccess: () => {
      setSubject("");
      setBody("");
      onSaved();
    },
  });

  return (
    <Card data-testid={`email-template-${tpl.key}`}>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle>{tpl.label}</CardTitle>
            <CardDescription>{tpl.description}</CardDescription>
          </div>
          {isOverridden && (
            <Badge variant="outline" data-testid={`badge-customized-${tpl.key}`}>Customized</Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <Label htmlFor={`subject-${tpl.key}`}>Subject line</Label>
          <Input
            id={`subject-${tpl.key}`}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder={tpl.defaultSubject}
            data-testid={`input-subject-${tpl.key}`}
          />
          <p className="text-xs text-muted-foreground mt-1">
            Default: <span className="font-mono">{tpl.defaultSubject}</span>
          </p>
        </div>
        <div>
          <Label htmlFor={`body-${tpl.key}`}>Body</Label>
          <textarea
            id={`body-${tpl.key}`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={tpl.defaultBody}
            rows={10}
            className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
            data-testid={`textarea-body-${tpl.key}`}
          />
          <details className="mt-2">
            <summary className="text-xs text-muted-foreground cursor-pointer">View default body</summary>
            <pre className="text-xs bg-muted/50 rounded p-3 mt-2 whitespace-pre-wrap">{tpl.defaultBody}</pre>
          </details>
        </div>
        <div>
          <p className="text-xs font-medium mb-1">Available placeholders</p>
          <div className="flex flex-wrap gap-1">
            {tpl.placeholders.map(ph => (
              <code key={ph} className="text-xs bg-muted rounded px-1.5 py-0.5">{ph}</code>
            ))}
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          {isOverridden && (
            <Button
              variant="outline"
              onClick={() => resetMutation.mutate()}
              disabled={resetMutation.isPending}
              data-testid={`button-reset-${tpl.key}`}
            >
              Reset to default
            </Button>
          )}
          <Button
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
            data-testid={`button-save-${tpl.key}`}
          >
            {saveMutation.isPending ? "Saving…" : "Save"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function TabSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="space-y-4">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-64 w-full" />
      ))}
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const { currentTenant } = useTenant();
  const [tab, setTabState] = useState<SettingsTab>(() => {
    const t = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("tab") : null;
    return (SETTINGS_TABS as readonly string[]).includes(t ?? "") ? (t as SettingsTab) : "general";
  });
  // Payment providers have their own Settings tab now.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("tab") === "payments") window.location.replace("/admin/payment-settings");
  }, []);

  if (!currentTenant) {
    return <div className="p-6 text-muted-foreground">Select a school first.</div>;
  }

  const tenantId = currentTenant.tenant.id;
  const tenantName = currentTenant.tenant.name || "";
  // A6: Simple mode hides the Domain and Theme tabs (a link straight to one still opens it).
  const simple = !!currentTenant.tenant.simpleMode;

  // SET-1: the open tab is kept in ?tab= so other screens can link straight to a group.
  const setTab = (t: string) => {
    setTabState(t as SettingsTab);
    const url = new URL(window.location.href);
    if (t === "general") url.searchParams.delete("tab"); else url.searchParams.set("tab", t);
    window.history.replaceState(null, "", url.pathname + url.search);
  };

  return (
    <div className="p-6">
      <h1 className="text-2xl font-bold mb-6">School settings</h1>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-6 h-auto flex-wrap justify-start" data-testid="settings-tabs">
          <TabsTrigger value="general" data-testid="tab-general">Details</TabsTrigger>
          <TabsTrigger value="scheduling" data-testid="tab-scheduling">Scheduling rules</TabsTrigger>
          <TabsTrigger value="journey" data-testid="tab-journey">Journey and road test</TabsTrigger>
          <TabsTrigger value="fees" data-testid="tab-fees">Fees and policies</TabsTrigger>
          <TabsTrigger value="communications" data-testid="tab-communications">Emails</TabsTrigger>
          {(!simple || tab === "domain") && <TabsTrigger value="domain" data-testid="tab-domain">Domain</TabsTrigger>}
          {(!simple || tab === "theme") && <TabsTrigger value="theme" data-testid="tab-theme">Theme</TabsTrigger>}
        </TabsList>
        <TabsContent value="scheduling"><RulesTab tenantId={tenantId} group="scheduling" /></TabsContent>
        <TabsContent value="journey"><RulesTab tenantId={tenantId} group="journey" /></TabsContent>
        <TabsContent value="fees"><RulesTab tenantId={tenantId} group="fees" /></TabsContent>

        <TabsContent value="general">
          <GeneralTab tenantId={tenantId} />
          <div className="mt-6"><SimpleModeCard tenantId={tenantId} /></div>
          <div className="mt-6"><PracticeSchoolCard tenantId={tenantId} /></div>
        </TabsContent>
        <TabsContent value="domain">
          <DomainTab tenantId={tenantId} />
        </TabsContent>
        <TabsContent value="theme">
          <ThemeTab tenantId={tenantId} tenantName={tenantName} />
        </TabsContent>
        <TabsContent value="communications">
          <CommunicationsTab tenantId={tenantId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
