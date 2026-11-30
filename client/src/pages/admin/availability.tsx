import { useTenant } from "@/lib/tenant-context";
import { EmptyState } from "@/components/empty-state";
import { InstructorTabBar } from "@/components/instructor-tab-bar";
import { useAuth } from "@/hooks/use-auth";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Clock, Plus, Pencil, Trash2, MapPin, User, XCircle, Check, CalendarOff } from "lucide-react";
import { useState, useEffect } from "react";
import PublishedSlotsPage from "@/pages/admin/published-slots";
import type { InstructorAvailability, InstructorTimeOff, Location } from "@shared/schema";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// Monday first, the way schools plan a week.
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const TYPE_LABELS: Record<string, string> = { CLASSROOM: "Classes only", DRIVE: "Lessons only", BOTH: "Lessons and classes" };

// "8a", "5:30p": compact enough for a week grid on a phone.
function shortTime(time: string): string {
  const [h, m] = time.split(":").map((x) => parseInt(x, 10));
  const suffix = h >= 12 ? "p" : "a";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hour}:${String(m).padStart(2, "0")}${suffix}` : `${hour}${suffix}`;
}

function formatTime(time: string): string {
  const [hourStr, minute] = time.split(":");
  let hour = parseInt(hourStr, 10);
  const ampm = hour >= 12 ? "PM" : "AM";
  if (hour === 0) hour = 12;
  else if (hour > 12) hour -= 12;
  return `${hour}:${minute} ${ampm}`;
}

const availabilitySchema = z.object({
  instructorId: z.string().min(1, "Instructor is required"),
  locationId: z.string().optional().or(z.literal("")),
  dayOfWeek: z.string().min(1, "Day is required"),
  startTime: z.string().min(1, "Start time is required"),
  endTime: z.string().min(1, "End time is required"),
  type: z.enum(["CLASSROOM", "DRIVE", "BOTH"]),
});

type AvailabilityFormValues = z.infer<typeof availabilitySchema>;

const defaultFormValues: AvailabilityFormValues = {
  instructorId: "",
  locationId: "",
  dayOfWeek: "",
  startTime: "",
  endTime: "",
  type: "BOTH",
};

interface Instructor {
  id: string;
  name: string;
  email: string;
}

function AvailabilityFormFields({
  form,
  instructors,
  locations,
}: {
  form: ReturnType<typeof useForm<AvailabilityFormValues>>;
  instructors: Instructor[];
  locations: Location[];
}) {
  return (
    <div className="space-y-4">
      <FormField
        control={form.control}
        name="instructorId"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Instructor</FormLabel>
            <Select onValueChange={field.onChange} value={field.value || ""}>
              <FormControl>
                <SelectTrigger data-testid="select-availability-instructor">
                  <SelectValue placeholder="Select instructor" />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {instructors.map((inst) => (
                  <SelectItem key={inst.id} value={inst.id}>
                    {inst.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="locationId"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Location</FormLabel>
            <Select onValueChange={field.onChange} value={field.value || ""}>
              <FormControl>
                <SelectTrigger data-testid="select-availability-location">
                  <SelectValue placeholder="No location (optional)" />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                <SelectItem value="none">No location</SelectItem>
                {locations.map((loc) => (
                  <SelectItem key={loc.id} value={String(loc.id)}>
                    {loc.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="dayOfWeek"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Day of Week</FormLabel>
            <Select onValueChange={field.onChange} value={field.value || ""}>
              <FormControl>
                <SelectTrigger data-testid="select-availability-day">
                  <SelectValue placeholder="Select day" />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {DAY_NAMES.map((day, index) => (
                  <SelectItem key={index} value={String(index)}>
                    {day}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
      <div className="grid grid-cols-2 gap-4">
        <FormField
          control={form.control}
          name="startTime"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Start Time</FormLabel>
              <FormControl>
                <Input {...field} type="time" data-testid="input-availability-start" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="endTime"
          render={({ field }) => (
            <FormItem>
              <FormLabel>End Time</FormLabel>
              <FormControl>
                <Input {...field} type="time" data-testid="input-availability-end" />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
      <FormField
        control={form.control}
        name="type"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Can teach</FormLabel>
            <Select onValueChange={field.onChange} value={field.value}>
              <FormControl>
                <SelectTrigger data-testid="select-availability-type">
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                <SelectItem value="BOTH">Lessons and classes</SelectItem>
                <SelectItem value="DRIVE">Driving lessons only</SelectItem>
                <SelectItem value="CLASSROOM">Classes only</SelectItem>
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}

export default function AvailabilityPage() {
  const { currentTenant, hasAnyRole } = useTenant();
  const { user } = useAuth();
  const { toast } = useToast();
  const tenantId = currentTenant?.tenant.id;
  // FIX-2: an instructor (with no admin role) manages only their own blocks.
  const canManageAll = hasAnyRole("platform_admin", "tenant_admin", "office_manager");
  const instructorOnly = !canManageAll && hasAnyRole("instructor");
  const selfId = (user as any)?.id as string | undefined;
  // SCH-6: "Students can book" (open slots) is a tab of this page for the office.
  const [tab, setTabState] = useState<"hours" | "book">(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "book" ? "book" : "hours");
  const setTab = (t: "hours" | "book") => {
    setTabState(t);
    const url = new URL(window.location.href);
    if (t === "book") url.searchParams.set("tab", "book"); else url.searchParams.delete("tab");
    window.history.replaceState(null, "", url.pathname + url.search);
  };
  const [timeOffOpen, setTimeOffOpen] = useState(false);
  const [timeOffDraft, setTimeOffDraft] = useState({ instructorId: "", startAt: "", endAt: "", reason: "" });
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editingBlock, setEditingBlock] = useState<InstructorAvailability | null>(null);
  const [filterInstructorId, setFilterInstructorId] = useState<string>("all");
  const [filterLocationId, setFilterLocationId] = useState<string>("all");
  const [filterType, setFilterType] = useState<string>("all");

  const { data: blocks = [], isLoading } = useQuery<InstructorAvailability[]>({
    queryKey: ["/api/tenants", tenantId, "availability"],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/availability`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    enabled: !!tenantId,
  });

  const { data: allInstructors = [] } = useQuery<Instructor[]>({
    queryKey: ["/api/tenants", tenantId, "instructors"],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/instructors`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    enabled: !!tenantId,
  });

  const instructors: Instructor[] = instructorOnly && selfId
    ? (allInstructors.filter((i) => i.id === selfId).length > 0
        ? allInstructors.filter((i) => i.id === selfId)
        : [{ id: selfId, name: "You", email: "" }])
    : allInstructors;

  const { data: timeOff = [] } = useQuery<InstructorTimeOff[]>({
    queryKey: ["/api/tenants", tenantId, "time-off"],
    queryFn: async () => {
      const from = new Date(Date.now() - 86400000).toISOString();
      const res = await fetch(`/api/tenants/${tenantId}/time-off?from=${encodeURIComponent(from)}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    enabled: !!tenantId,
  });

  const { data: locations = [] } = useQuery<Location[]>({
    queryKey: ["/api/tenants", tenantId, "locations"],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/locations`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed");
      return res.json();
    },
    enabled: !!tenantId,
  });

  const createForm = useForm<AvailabilityFormValues>({
    resolver: zodResolver(availabilitySchema),
    defaultValues: defaultFormValues,
  });

  // The instructor picker is fixed to the instructor themselves.
  useEffect(() => {
    if (instructorOnly && selfId && createDialogOpen) createForm.setValue("instructorId", selfId);
  }, [instructorOnly, selfId, createDialogOpen, createForm]);

  const openCreateFor = (instructorId: string, dayOfWeek: number) => {
    createForm.reset({ ...defaultFormValues, instructorId, dayOfWeek: String(dayOfWeek), startTime: "08:00", endTime: "18:00" });
    setCreateDialogOpen(true);
  };

  const editForm = useForm<AvailabilityFormValues>({
    resolver: zodResolver(availabilitySchema),
    defaultValues: defaultFormValues,
  });

  useEffect(() => {
    if (editingBlock) {
      editForm.reset({
        instructorId: editingBlock.instructorId,
        locationId: editingBlock.locationId ? String(editingBlock.locationId) : "",
        dayOfWeek: String(editingBlock.dayOfWeek),
        startTime: editingBlock.startTime,
        endTime: editingBlock.endTime,
        type: editingBlock.type,
      });
    }
  }, [editingBlock, editForm]);

  const createMutation = useMutation({
    mutationFn: async (data: AvailabilityFormValues) => {
      const payload = {
        tenantId,
        instructorId: data.instructorId,
        locationId: data.locationId && data.locationId !== "none" ? parseInt(data.locationId, 10) : null,
        dayOfWeek: parseInt(data.dayOfWeek, 10),
        startTime: data.startTime,
        endTime: data.endTime,
        type: data.type,
      };
      return apiRequest("POST", `/api/tenants/${tenantId}/availability`, payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "availability"] });
      createForm.reset(defaultFormValues);
      setCreateDialogOpen(false);
      toast({ title: "Hours added", description: "The office can book lessons in these hours now. To let families book online, publish times on the Students can book tab." });
    },
    onError: () => {
      toast({ title: "Couldn't add time block", variant: "destructive" });
    },
  });

  const editMutation = useMutation({
    mutationFn: async (data: AvailabilityFormValues) => {
      if (!editingBlock) return;
      const payload = {
        instructorId: data.instructorId,
        locationId: data.locationId && data.locationId !== "none" ? parseInt(data.locationId, 10) : null,
        dayOfWeek: parseInt(data.dayOfWeek, 10),
        startTime: data.startTime,
        endTime: data.endTime,
        type: data.type,
      };
      return apiRequest("PATCH", `/api/tenants/${tenantId}/availability/${editingBlock.id}`, payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "availability"] });
      setEditingBlock(null);
      toast({ title: "Time block updated" });
    },
    onError: () => {
      toast({ title: "Couldn't update time block", variant: "destructive" });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      return apiRequest("DELETE", `/api/tenants/${tenantId}/availability/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "availability"] });
      toast({ title: "Time block deleted" });
    },
    onError: () => {
      toast({ title: "Couldn't delete time block", variant: "destructive" });
    },
  });

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "availability"] });
    queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "time-off"] });
  };

  const isSchoolAdmin = hasAnyRole("platform_admin", "tenant_admin");
  const needsApproval = !!(currentTenant?.tenant as any)?.instructorChangesNeedApproval;
  const approvalSettingMutation = useMutation({
    mutationFn: async (value: boolean) =>
      apiRequest("PATCH", `/api/tenants/${tenantId}`, { instructorChangesNeedApproval: value }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants"] });
      queryClient.invalidateQueries({ queryKey: ["/api/platform/tenants"] });
      toast({ title: "Setting saved" });
    },
    onError: () => toast({ title: "Couldn't save setting", variant: "destructive" }),
  });

  const approveBlockMutation = useMutation({
    mutationFn: async (id: number) => apiRequest("POST", `/api/tenants/${tenantId}/availability/${id}/approve`),
    onSuccess: () => { invalidateAll(); toast({ title: "Time block approved" }); },
    onError: () => toast({ title: "Couldn't approve", variant: "destructive" }),
  });

  const createTimeOffMutation = useMutation({
    mutationFn: async () => apiRequest("POST", `/api/tenants/${tenantId}/time-off`, {
      instructorId: instructorOnly ? selfId : timeOffDraft.instructorId,
      startAt: new Date(timeOffDraft.startAt).toISOString(),
      endAt: new Date(timeOffDraft.endAt).toISOString(),
      reason: timeOffDraft.reason || null,
    }),
    onSuccess: () => {
      invalidateAll();
      setTimeOffOpen(false);
      setTimeOffDraft({ instructorId: "", startAt: "", endAt: "", reason: "" });
      toast({ title: "Time off added" });
    },
    onError: () => toast({ title: "Couldn't add time off", variant: "destructive" }),
  });

  const deleteTimeOffMutation = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/tenants/${tenantId}/time-off/${id}`),
    onSuccess: () => { invalidateAll(); toast({ title: "Time off deleted" }); },
    onError: () => toast({ title: "Couldn't delete time off", variant: "destructive" }),
  });

  const approveTimeOffMutation = useMutation({
    mutationFn: async (id: number) => apiRequest("POST", `/api/tenants/${tenantId}/time-off/${id}/approve`),
    onSuccess: () => { invalidateAll(); toast({ title: "Time off approved" }); },
    onError: () => toast({ title: "Couldn't approve", variant: "destructive" }),
  });

  if (!currentTenant) {
    return <div className="p-6 text-muted-foreground">Select a school first.</div>;
  }

  const filteredBlocks = blocks.filter((b) => {
    if (filterInstructorId !== "all" && b.instructorId !== filterInstructorId) return false;
    if (filterLocationId !== "all" && String(b.locationId || "") !== filterLocationId) return false;
    if (filterType !== "all" && b.type !== filterType) return false;
    return true;
  });

  const availActiveFilterCount = (filterInstructorId !== "all" ? 1 : 0) + (filterLocationId !== "all" ? 1 : 0) + (filterType !== "all" ? 1 : 0);

  function clearAvailFilters() {
    setFilterInstructorId("all");
    setFilterLocationId("all");
    setFilterType("all");
  }

  const availTypeCounts = blocks.reduce((acc, b) => {
    acc[b.type] = (acc[b.type] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const getInstructorName = (instructorId: string) => {
    const inst = instructors.find((i) => i.id === instructorId);
    return inst?.name || instructorId;
  };

  const getLocationName = (locationId: number | null) => {
    if (!locationId) return null;
    const loc = locations.find((l) => l.id === locationId);
    return loc?.name || null;
  };

  const getTypeBadgeVariant = (type: string): "default" | "secondary" | "outline" => {
    if (type === "CLASSROOM") return "default";
    if (type === "DRIVE") return "secondary";
    return "outline";
  };

  const grouped = filteredBlocks.reduce<Record<string, InstructorAvailability[]>>((acc, block) => {
    const key = block.instructorId;
    if (!acc[key]) acc[key] = [];
    acc[key].push(block);
    return acc;
  }, {});

  const tabBar = canManageAll ? (
    <div className="inline-flex rounded-md border p-0.5 mb-6" role="tablist" data-testid="tabs-availability">
      {([["hours", "Weekly hours and time off"], ["book", "Students can book"]] as const).map(([k, label]) => (
        <Button key={k} size="sm" variant={tab === k ? "secondary" : "ghost"} role="tab" aria-selected={tab === k}
          onClick={() => setTab(k)} data-testid={`tab-availability-${k}`}>{label}</Button>
      ))}
    </div>
  ) : null;

  if (canManageAll && tab === "book") {
    return (
      <div className="p-6">
        <h1 className="text-2xl font-bold mb-4">Availability</h1>
        {tabBar}
        <PublishedSlotsPage embedded />
      </div>
    );
  }

  return (
    <div className={instructorOnly ? "p-4 pb-24 sm:p-6 md:pb-6" : "p-6"}>
      {instructorOnly && <InstructorTabBar active="availability" />}
      {canManageAll && <h1 className="text-2xl font-bold mb-4">Availability</h1>}
      {tabBar}
      <div className="flex items-center justify-between gap-4 flex-wrap mb-6">
        <h1 className={canManageAll ? "text-lg font-semibold" : "text-2xl font-bold"}>{canManageAll ? "Instructor hours" : "My availability"}</h1>
        {isSchoolAdmin && (
          <label className="flex items-center gap-2 text-sm" data-testid="toggle-instructor-approval">
            <Switch
              checked={needsApproval}
              disabled={approvalSettingMutation.isPending}
              onCheckedChange={(v) => approvalSettingMutation.mutate(v)}
            />
            Instructor changes need approval
          </label>
        )}
        <Dialog open={createDialogOpen} onOpenChange={(open) => { setCreateDialogOpen(open); if (!open) createForm.reset(defaultFormValues); }}>
          <DialogTrigger asChild>
            <Button data-testid="button-add-availability">
              <Plus className="h-4 w-4 mr-1" /> Add hours
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Add hours</DialogTitle>
            </DialogHeader>
            <Form {...createForm}>
              <form
                onSubmit={createForm.handleSubmit((data) => createMutation.mutate(data))}
                className="space-y-4"
              >
                <AvailabilityFormFields form={createForm} instructors={instructors} locations={locations} />
                <Button type="submit" disabled={createMutation.isPending} data-testid="button-submit-availability">
                  {createMutation.isPending ? "Adding..." : "Add hours"}
                </Button>
              </form>
            </Form>
          </DialogContent>
        </Dialog>
      </div>

      <div className="flex items-center gap-3 mb-6 flex-wrap">
        {canManageAll && (
        <Select value={filterInstructorId} onValueChange={setFilterInstructorId}>
          <SelectTrigger className="w-[200px]" data-testid="select-filter-instructor">
            <SelectValue placeholder="All Instructors" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Instructors</SelectItem>
            {instructors.map((inst) => (
              <SelectItem key={inst.id} value={inst.id}>
                {inst.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        )}
        <Select value={filterLocationId} onValueChange={setFilterLocationId}>
          <SelectTrigger className="w-[200px]" data-testid="select-filter-location">
            <SelectValue placeholder="All Locations" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Locations</SelectItem>
            {locations.map((loc) => (
              <SelectItem key={loc.id} value={String(loc.id)}>
                {loc.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {availActiveFilterCount > 0 && (
          <Button variant="ghost" size="sm" onClick={clearAvailFilters} data-testid="button-clear-avail-filters">
            <XCircle className="h-4 w-4 mr-1" />
            Clear filters ({availActiveFilterCount})
          </Button>
        )}
      </div>

      <Dialog open={!!editingBlock} onOpenChange={(open) => { if (!open) setEditingBlock(null); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Change hours</DialogTitle>
          </DialogHeader>
          <Form {...editForm}>
            <form
              onSubmit={editForm.handleSubmit((data) => editMutation.mutate(data))}
              className="space-y-4"
            >
              <AvailabilityFormFields form={editForm} instructors={instructors} locations={locations} />
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" disabled={editMutation.isPending} data-testid="button-save-availability">
                  {editMutation.isPending ? "Saving..." : "Save Changes"}
                </Button>
                {editingBlock?.status === "PENDING" && canManageAll && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => { approveBlockMutation.mutate(editingBlock.id); setEditingBlock(null); }}
                    data-testid={`button-approve-availability-${editingBlock.id}`}
                  >
                    <Check className="h-4 w-4 mr-1" /> Approve
                  </Button>
                )}
                {editingBlock && (
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button type="button" variant="ghost" className="ml-auto text-destructive" data-testid={`button-delete-availability-${editingBlock.id}`}>
                        <Trash2 className="h-4 w-4 mr-1" /> Delete
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Delete these hours?</AlertDialogTitle>
                        <AlertDialogDescription>
                          {DAY_NAMES[editingBlock.dayOfWeek]} {formatTime(editingBlock.startTime)} to {formatTime(editingBlock.endTime)} will no longer be bookable.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel data-testid="button-cancel-delete">Cancel</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => { deleteMutation.mutate(editingBlock.id); setEditingBlock(null); }}
                          data-testid="button-confirm-delete"
                        >
                          Delete
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                )}
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2].map((i) => (
            <Skeleton key={i} className="h-40" />
          ))}
        </div>
      ) : filteredBlocks.length === 0 ? (
        <EmptyState
          icon={Clock}
          title="No instructor hours yet"
          why="Lessons can only be booked inside an instructor's weekly hours. Add the days and times each instructor works; then publish the times families may book on the Students can book tab."
          actionLabel="Add hours"
          onAction={() => setCreateDialogOpen(true)}
          article="instructor-hours"
          testId="empty-availability"
        />
      ) : (
        // A1: one card per instructor with the week across (Mon to Sun).
        // Tap a time to change it, or + to add hours on that day.
        <div className="space-y-4">
          {Object.entries(grouped).map(([instructorId, instrBlocks]) => {
            const myTimeOff = timeOff.filter((t) => t.instructorId === instructorId);
            return (
            <Card key={instructorId} data-testid={`card-instructor-week-${instructorId}`}>
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <User className="h-4 w-4" />
                  {getInstructorName(instructorId)}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-7 sm:gap-2">
                  {WEEK_ORDER.map((d) => {
                    const dayBlocks = instrBlocks
                      .filter((b) => b.dayOfWeek === d)
                      .sort((a, b) => a.startTime.localeCompare(b.startTime));
                    return (
                      <div
                        key={d}
                        className="flex items-center gap-2 border-b py-1.5 last:border-b-0 sm:flex-col sm:items-stretch sm:rounded-md sm:border sm:p-2"
                        data-testid={`cell-week-${instructorId}-${d}`}
                      >
                        <div className="w-10 shrink-0 text-xs font-medium text-muted-foreground sm:w-auto">{DAY_NAMES[d].slice(0, 3)}</div>
                        <div className="flex flex-1 flex-wrap gap-1 sm:flex-col">
                          {dayBlocks.map((block) => {
                            const locationName = getLocationName(block.locationId);
                            return (
                              <button
                                key={block.id}
                                type="button"
                                onClick={() => setEditingBlock(block)}
                                className={`rounded-md border px-2 py-1 text-left text-xs leading-tight hover-elevate ${block.status === "PENDING" ? "border-dashed border-amber-500" : "bg-primary/10 border-primary/30"}`}
                                title={[TYPE_LABELS[block.type], locationName, block.status === "PENDING" ? "Pending approval" : ""].filter(Boolean).join(" · ")}
                                data-testid={`card-availability-${block.id}`}
                              >
                                <span className="font-medium">{shortTime(block.startTime)}–{shortTime(block.endTime)}</span>
                                {block.type !== "BOTH" && <span className="block text-muted-foreground">{block.type === "DRIVE" ? "Lessons" : "Classes"}</span>}
                                {locationName && locations.length > 1 && <span className="block text-muted-foreground truncate">{locationName}</span>}
                                {block.status === "PENDING" && <span className="block text-amber-700 dark:text-amber-400" data-testid={`badge-pending-${block.id}`}>Pending</span>}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => openCreateFor(instructorId, d)}
                            className="rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground hover-elevate"
                            aria-label={`Add hours on ${DAY_NAMES[d]}`}
                            data-testid={`button-add-hours-${instructorId}-${d}`}
                          >
                            <Plus className="inline h-3 w-3" />{dayBlocks.length === 0 ? " Add" : ""}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {myTimeOff.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs" data-testid={`list-time-off-${instructorId}`}>
                    <CalendarOff className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="text-muted-foreground">Time off:</span>
                    {myTimeOff.map((t) => (
                      <Badge key={t.id} variant="outline" className="font-normal">
                        {new Date(t.startAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                        {new Date(t.endAt).toDateString() !== new Date(t.startAt).toDateString() && ` – ${new Date(t.endAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`}
                        {t.status === "PENDING" && " (pending)"}
                      </Badge>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
            );
          })}
        </div>
      )}

      <div className="mt-10">
        <div className="flex items-center justify-between gap-4 flex-wrap mb-4">
          <h2 className="text-xl font-semibold flex items-center gap-2">
            <CalendarOff className="h-5 w-5" /> Time Off
          </h2>
          <Dialog open={timeOffOpen} onOpenChange={setTimeOffOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" data-testid="button-add-time-off">
                <Plus className="h-4 w-4 mr-1" /> Add Time Off
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add Time Off</DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                {!instructorOnly && (
                  <div className="space-y-2">
                    <label className="text-sm font-medium">Instructor</label>
                    <Select value={timeOffDraft.instructorId} onValueChange={(v) => setTimeOffDraft((d) => ({ ...d, instructorId: v }))}>
                      <SelectTrigger data-testid="select-time-off-instructor">
                        <SelectValue placeholder="Select instructor" />
                      </SelectTrigger>
                      <SelectContent>
                        {instructors.map((inst) => (
                          <SelectItem key={inst.id} value={inst.id}>{inst.name}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
                <div className="space-y-2">
                  <label className="text-sm font-medium">Starts</label>
                  <Input type="datetime-local" value={timeOffDraft.startAt} onChange={(e) => setTimeOffDraft((d) => ({ ...d, startAt: e.target.value }))} data-testid="input-time-off-start" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Ends</label>
                  <Input type="datetime-local" value={timeOffDraft.endAt} onChange={(e) => setTimeOffDraft((d) => ({ ...d, endAt: e.target.value }))} data-testid="input-time-off-end" />
                </div>
                <div className="space-y-2">
                  <label className="text-sm font-medium">Reason (optional)</label>
                  <Input value={timeOffDraft.reason} onChange={(e) => setTimeOffDraft((d) => ({ ...d, reason: e.target.value }))} data-testid="input-time-off-reason" />
                </div>
                <Button
                  onClick={() => createTimeOffMutation.mutate()}
                  disabled={
                    createTimeOffMutation.isPending || !timeOffDraft.startAt || !timeOffDraft.endAt ||
                    (!instructorOnly && !timeOffDraft.instructorId)
                  }
                  data-testid="button-submit-time-off"
                >
                  {createTimeOffMutation.isPending ? "Adding..." : "Add Time Off"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </div>
        {timeOff.length === 0 ? (
          <p className="text-sm text-muted-foreground">No upcoming time off.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {timeOff.map((t) => (
              <Card key={t.id} data-testid={`card-time-off-${t.id}`}>
                <CardContent className="pt-4 space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-medium">{getInstructorName(t.instructorId)}</p>
                      <p className="text-sm text-muted-foreground">
                        {new Date(t.startAt).toLocaleString()} – {new Date(t.endAt).toLocaleString()}
                      </p>
                      {t.reason && <p className="text-sm text-muted-foreground">{t.reason}</p>}
                    </div>
                    <div className="flex items-center gap-1">
                      {t.status === "PENDING" && <Badge variant="outline">Pending approval</Badge>}
                      {t.status === "PENDING" && canManageAll && (
                        <Button size="icon" variant="ghost" title="Approve" onClick={() => approveTimeOffMutation.mutate(t.id)} data-testid={`button-approve-time-off-${t.id}`}>
                          <Check className="h-4 w-4" />
                        </Button>
                      )}
                      <Button size="icon" variant="ghost" onClick={() => deleteTimeOffMutation.mutate(t.id)} data-testid={`button-delete-time-off-${t.id}`}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
