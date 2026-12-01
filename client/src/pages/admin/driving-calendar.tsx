// SCH-1: drag-and-drop driving lesson calendar.
//
// One column per instructor at the location, 15-minute rows in the
// location's time zone. Availability is shaded and time off is hatched.
// Drag a student from the side panel onto a slot to book a lesson; drag a
// lesson to move it (the student gets the change email); drag its bottom
// edge to change its length. Every hover asks the server whether the drop
// would be accepted, so a refusal shows its reason before the drop.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ToastAction } from "@/components/ui/toast";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { ChevronLeft, ChevronRight, GripVertical, Car, AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { useTenant } from "@/lib/tenant-context";
import { useLocationFilter } from "@/lib/location-filter-context";
import { LocationFilterIndicator } from "@/components/admin/location-filter-indicator";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

// ------------------------------------------------------------------ types

type Component = "BTW_PRACTICE" | "BTW_OBSERVATION" | "BTW_PAIR";

interface Window { startAt: string; endAt: string }
interface BoardInstructor { id: string; name: string; windows: Window[]; timeOff: Window[] }
interface BoardLesson {
  id: number;
  instructorId: string;
  startAt: string;
  endAt: string;
  type: string;
  componentType: string | null;
  atThisLocation: boolean;
  vehicleId: number | null;
  vehicleName: string | null;
  capacity: number;
  students: Array<{ bookingId: number; enrollmentId: number; status: string; name: string | null; practiceMinutes?: number | null; observationMinutes?: number | null }>;
}
interface Board {
  timeZone: string;
  instructors: BoardInstructor[];
  vehicles: Array<{ id: number; name: string }>;
  lessons: BoardLesson[];
}
interface QueueStudent {
  enrollmentId: number;
  studentKey: string;
  name: string;
  packageName: string | null;
  remaining: Record<Component, number>;
  inClassGate: boolean;
  defaultComponentType: Component;
  defaultDurationMin: number;
  pairEligible?: boolean;
}
interface DropCheck {
  ok: boolean;
  problems: Array<{ code: string; message: string }>;
  vehicleId: number | null;
  vehicleName: string | null;
  freeVehicleIds: number[];
  hours: number;
}

/** What a drag would do, before it is confirmed. */
interface Proposal {
  kind: "create" | "move" | "resize" | "join";
  enrollmentId: number | null;
  studentName: string;
  sessionId: number | null;
  instructorId: string;
  startAt: Date;
  endAt: Date;
  vehicleId: number | null;
  componentType: Component;
  /** A7: where a moved or stretched lesson was, so the office can undo it. */
  original?: { startAt: Date; endAt: Date; instructorId: string; vehicleId: number | null };
}

const originalOf = (l: BoardLesson): Proposal["original"] => ({
  startAt: new Date(l.startAt), endAt: new Date(l.endAt), instructorId: l.instructorId, vehicleId: l.vehicleId,
});

function lessonComponent(l: BoardLesson): Component {
  return l.type === "BTW_PAIR" ? "BTW_PAIR" : l.componentType === "BTW_OBSERVATION" ? "BTW_OBSERVATION" : "BTW_PRACTICE";
}

// ------------------------------------------------------------------ time grid

const SLOT_MIN = 15;
const SLOT_PX = 16; // 1 hour = 64px

function ymdToday(tz: string) {
  return formatInTimeZone(new Date(), tz, "yyyy-MM-dd");
}
function addDays(ymd: string, n: number) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const pad = (n: number) => String(n).padStart(2, "0");
/** The instant of minute `m` after local midnight on `ymd` in `tz`. */
function at(ymd: string, m: number, tz: string): Date {
  return fromZonedTime(`${ymd}T${pad(Math.floor(m / 60))}:${pad(m % 60)}:00`, tz);
}
/** Minutes after local midnight on `ymd`, clipped to the day. */
function minuteOf(iso: string | Date, ymd: string, tz: string): number {
  const d = new Date(iso);
  const day = formatInTimeZone(d, tz, "yyyy-MM-dd");
  if (day < ymd) return 0;
  if (day > ymd) return 24 * 60;
  const [h, m] = formatInTimeZone(d, tz, "HH:mm").split(":").map(Number);
  return h * 60 + m;
}
const fmtTime = (d: Date | string, tz: string) => formatInTimeZone(new Date(d), tz, "h:mm a");

const COMPONENT_LABEL: Record<string, string> = {
  BTW_PRACTICE: "Practice",
  BTW_OBSERVATION: "Observation",
  BTW_PAIR: "Pair lesson",
  ROAD_TEST: "Road test",
  CLASSROOM: "Classroom",
};

// ------------------------------------------------------------------ dnd bits

function StudentCard({ s, onlyOverlay, picked, onPick }: { s: QueueStudent; onlyOverlay?: boolean; picked?: boolean; onPick?: (s: QueueStudent) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `student:${s.enrollmentId}`,
    data: { type: "student", student: s },
    disabled: onlyOverlay || s.inClassGate,
  });
  return (
    <div
      ref={onlyOverlay ? undefined : setNodeRef}
      {...(onlyOverlay ? {} : listeners)}
      {...(onlyOverlay ? {} : attributes)}
      onClick={onPick && !s.inClassGate ? () => onPick(s) : undefined}
      aria-pressed={onPick ? !!picked : undefined}
      className={`rounded-md border bg-card px-2 py-1.5 text-sm flex items-start gap-1.5 select-none ${
        s.inClassGate ? "opacity-50 cursor-not-allowed" : "cursor-grab active:cursor-grabbing"
      } ${isDragging ? "opacity-40" : ""} ${picked ? "ring-2 ring-primary border-primary" : ""}`}
      title={s.inClassGate ? "Finish classroom hours first" : "Tap, then tap a free time (or drag onto a time slot)"}
      data-testid={`queue-student-${s.enrollmentId}`}
    >
      <GripVertical className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
      <div className="min-w-0">
        <div className="font-medium truncate">{s.name}</div>
        <div className="text-xs text-muted-foreground truncate">
          {s.remaining.BTW_PRACTICE > 0 && `${s.remaining.BTW_PRACTICE}h practice`}
          {s.remaining.BTW_PRACTICE > 0 && s.remaining.BTW_OBSERVATION > 0 && " · "}
          {s.remaining.BTW_OBSERVATION > 0 && `${s.remaining.BTW_OBSERVATION}h observation`}
          {s.packageName && ` · ${s.packageName}`}
        </div>
      </div>
    </div>
  );
}

function Cell({ id, top, onTap }: { id: string; top: number; onTap?: () => void }) {
  const { setNodeRef } = useDroppable({ id });
  return (
    <div
      ref={setNodeRef}
      onClick={onTap}
      className={`absolute left-0 right-0 ${onTap ? "cursor-pointer hover:bg-primary/10" : ""}`}
      style={{ top, height: SLOT_PX }}
      data-testid={onTap ? `cell-${id}` : undefined}
    />
  );
}

function LessonBlock({
  lesson,
  top,
  height,
  tz,
  onResizeStart,
  onMakeSolo,
  picked,
  onTap,
}: {
  lesson: BoardLesson;
  top: number;
  height: number;
  tz: string;
  onResizeStart: (lesson: BoardLesson, e: React.PointerEvent) => void;
  onMakeSolo: (lesson: BoardLesson) => void;
  picked?: boolean;
  onTap?: (lesson: BoardLesson, movable: boolean, seatFree: boolean) => void;
}) {
  const movable = lesson.atThisLocation && lesson.students.every((s) => s.status === "BOOKED");
  const isPair = lesson.type === "BTW_PAIR";
  const booked = lesson.students.filter((s) => s.status === "BOOKED").length;
  const seatFree = isPair && lesson.atThisLocation && booked < (lesson.capacity ?? 2);
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `lesson:${lesson.id}`,
    data: { type: "lesson", lesson },
    disabled: !movable,
  });
  // SCH-3: drop a second teen onto a pair lesson's free seat.
  const { setNodeRef: setDropRef } = useDroppable({ id: `join:${lesson.id}`, disabled: !seatFree });
  const names = lesson.students.map((s) => s.name).filter(Boolean).join(", ");
  return (
    <div
      ref={(el) => { setNodeRef(el); setDropRef(el); }}
      {...listeners}
      {...attributes}
      onClick={onTap ? () => onTap(lesson, movable, seatFree) : undefined}
      className={`absolute left-1 right-1 rounded-md border text-xs px-1.5 py-1 overflow-hidden select-none ${picked ? "ring-2 ring-primary z-20 " : ""}${
        lesson.atThisLocation
          ? "bg-primary/15 border-primary/40 text-foreground"
          : "bg-muted border-dashed text-muted-foreground"
      } ${movable ? "cursor-grab active:cursor-grabbing" : ""} ${isDragging ? "opacity-40" : ""}`}
      style={{ top, height: Math.max(height, SLOT_PX) }}
      title={`${fmtTime(lesson.startAt, tz)}–${fmtTime(lesson.endAt, tz)} ${names}`}
      data-testid={`lesson-${lesson.id}`}
    >
      <div className="font-medium truncate">
        {!lesson.atThisLocation ? "Busy elsewhere" : `${isPair ? "Pair: " : ""}${names || COMPONENT_LABEL[lesson.type] || lesson.type}`}
      </div>
      {seatFree && (
        <div className="truncate text-primary">
          1 seat free
          {booked === 1 && (
            <button
              type="button"
              className="ml-1 underline"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => { e.stopPropagation(); onMakeSolo(lesson); }}
              data-testid={`button-make-solo-${lesson.id}`}
            >
              make solo
            </button>
          )}
        </div>
      )}
      {height >= SLOT_PX * 3 && (
        <div className="truncate text-muted-foreground">
          {fmtTime(lesson.startAt, tz)}–{fmtTime(lesson.endAt, tz)}
          {lesson.vehicleName && ` · ${lesson.vehicleName}`}
        </div>
      )}
      {movable && !isPair && (
        <div
          className="absolute left-0 right-0 bottom-0 h-2 cursor-ns-resize hover:bg-primary/30"
          onPointerDown={(e) => { e.stopPropagation(); onResizeStart(lesson, e); }}
          data-testid={`lesson-resize-${lesson.id}`}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ page

export default function DrivingCalendarPage() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const { locations, selectedLocationId, setSelectedLocationId } = useLocationFilter();
  const { toast } = useToast();
  const activeLocations = locations.filter((l) => l.active !== false);
  // TODAY-1: Today links here with ?enrollmentId=&locationId= to book one student.
  const [focus] = useState(() => {
    const q = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
    const n = (k: string) => { const v = parseInt(q.get(k) ?? ""); return Number.isInteger(v) && v > 0 ? v : null; };
    return { enrollmentId: n("enrollmentId"), locationId: n("locationId") };
  });
  const [focusEnrollmentId, setFocusEnrollmentId] = useState<number | null>(focus.enrollmentId);
  const [locationId, setLocationId] = useState<number | null>(focus.locationId);
  // L3: the board shows one location, so the header filter names it too and
  // there is only ever one location picker on screen.
  useEffect(() => {
    if (selectedLocationId) { setLocationId(selectedLocationId); return; }
    const pick = locationId ?? focus.locationId ?? activeLocations[0]?.id ?? null;
    if (pick == null) return;
    setLocationId(pick);
    if (activeLocations.length > 1) setSelectedLocationId(pick);
  }, [selectedLocationId, activeLocations.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const location = activeLocations.find((l) => l.id === locationId);
  const tz = (location as any)?.timezone || "America/Chicago";
  const [day, setDay] = useState<string>(() => ymdToday("America/Chicago"));
  const [search, setSearch] = useState("");

  const dayStart = useMemo(() => at(day, 0, tz), [day, tz]);
  const dayEnd = useMemo(() => at(addDays(day, 1), 0, tz), [day, tz]);
  const boardKey = ["/api/tenants", tenantId, "scheduling", "driving-board", locationId, day];
  const { data: board, isLoading } = useQuery<Board>({
    queryKey: boardKey,
    queryFn: async () => {
      const qs = new URLSearchParams({ locationId: String(locationId), from: dayStart.toISOString(), to: dayEnd.toISOString() });
      const res = await fetch(`/api/tenants/${tenantId}/scheduling/driving-board?${qs}`, { credentials: "include" });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.message || "Couldn't load this page");
      return res.json();
    },
    enabled: !!tenantId && !!locationId,
  });
  const queueKey = ["/api/tenants", tenantId, "scheduling", "driving-queue", locationId];
  const { data: queue } = useQuery<{ students: QueueStudent[]; pairLessonMinutes?: number }>({
    queryKey: queueKey,
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/scheduling/driving-queue?locationId=${locationId}`, { credentials: "include" });
      if (!res.ok) throw new Error("Couldn't load students");
      return res.json();
    },
    enabled: !!tenantId && !!locationId,
  });
  const focused = focusEnrollmentId ? (queue?.students ?? []).find((s) => s.enrollmentId === focusEnrollmentId) : undefined;
  const students = (queue?.students ?? [])
    .filter((s) => !focusEnrollmentId || s.enrollmentId === focusEnrollmentId)
    .filter((s) => !search || s.name.toLowerCase().includes(search.toLowerCase()));

  // Visible hours: the day's availability, padded, at least 8:00–18:00.
  const [gridStart, gridEnd] = useMemo(() => {
    let lo = 8 * 60;
    let hi = 18 * 60;
    for (const i of board?.instructors ?? []) {
      for (const w of i.windows) {
        lo = Math.min(lo, Math.floor(minuteOf(w.startAt, day, tz) / 60) * 60);
        hi = Math.max(hi, Math.ceil(minuteOf(w.endAt, day, tz) / 60) * 60);
      }
    }
    return [Math.max(0, lo), Math.min(24 * 60, hi)];
  }, [board, day, tz]);
  const slots = useMemo(() => {
    const out: number[] = [];
    for (let m = gridStart; m < gridEnd; m += SLOT_MIN) out.push(m);
    return out;
  }, [gridStart, gridEnd]);
  const y = (minute: number) => ((minute - gridStart) / SLOT_MIN) * SLOT_PX;

  // ---------------------------------------------------------------- checks

  const [hover, setHover] = useState<{ proposal: Proposal; result: DropCheck | null } | null>(null);
  const [pending, setPending] = useState<{ proposal: Proposal; result: DropCheck } | null>(null);
  const [emailStudent, setEmailStudent] = useState(true);
  const cache = useRef(new Map<string, Promise<DropCheck>>());
  useEffect(() => cache.current.clear(), [board]);

  const rawCheck = useCallback((p: Proposal): Promise<DropCheck> => {
    const key = JSON.stringify([p.kind, p.enrollmentId, p.sessionId, p.instructorId, p.startAt.getTime(), p.endAt.getTime(), p.vehicleId, p.componentType]);
    let hit = cache.current.get(key);
    if (!hit) {
      const body = p.kind === "join"
        ? { locationId, enrollmentId: p.enrollmentId, joinSessionId: p.sessionId, componentType: "BTW_PAIR" }
        : {
        locationId,
        instructorId: p.instructorId,
        startAt: p.startAt.toISOString(),
        endAt: p.endAt.toISOString(),
        vehicleId: p.vehicleId,
        enrollmentId: p.enrollmentId,
        sessionId: p.sessionId,
        componentType: p.componentType,
      };
      hit = apiRequest("POST", `/api/tenants/${tenantId}/scheduling/check`, body).then((r) => r.json());
      cache.current.set(key, hit);
      hit.catch(() => cache.current.delete(key));
    }
    return hit;
  }, [tenantId, locationId]);

  // A moved lesson keeps its car when that car is free; otherwise let the
  // server pick a free one.
  const runCheck = useCallback(async (p: Proposal): Promise<DropCheck> => {
    const r = await rawCheck(p);
    if (!r.ok && p.kind !== "create" && p.vehicleId && r.problems.every((x) => x.code === "VEHICLE_BUSY")) {
      const again = await rawCheck({ ...p, vehicleId: null });
      if (again.ok) return again;
    }
    return r;
  }, [rawCheck]);

  const showHover = useCallback((p: Proposal | null) => {
    if (!p) { setHover(null); return; }
    setHover({ proposal: p, result: null });
    runCheck(p).then((result) => {
      setHover((h) => (h && h.proposal.startAt.getTime() === p.startAt.getTime() && h.proposal.instructorId === p.instructorId
        && h.proposal.endAt.getTime() === p.endAt.getTime() ? { proposal: p, result } : h));
    }).catch(() => undefined);
  }, [runCheck]);

  const propose = async (p: Proposal) => {
    try {
      const result = await runCheck(p);
      if (!result.ok) {
        toast({ title: "Can't book that slot", description: result.problems.map((x) => x.message).join(" "), variant: "destructive" });
        return;
      }
      setPending({ proposal: { ...p, vehicleId: result.vehicleId ?? p.vehicleId }, result });
    } catch (e: any) {
      toast({ title: e?.message || "Check failed", variant: "destructive" });
    }
  };

  // ---------------------------------------------------------------- drag

  // L1: a mouse drags after 4px; a finger drags only after a press-and-hold,
  // so a tap picks and a swipe scrolls the page.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 300, tolerance: 8 } }),
  );

  // L1: tap to book or move, for phones (and anyone who'd rather not drag).
  // Tap a student or a lesson, then tap a free time.
  const [picked, setPicked] = useState<{ type: "student"; student: QueueStudent } | { type: "lesson"; lesson: BoardLesson } | null>(null);
  useEffect(() => {
    if (focused && !picked) setPicked({ type: "student", student: focused });
  }, [focused?.enrollmentId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setPicked(null), [day, locationId]);
  const pickStudent = (st: QueueStudent) => {
    setPending(null);
    setPicked((p) => (p?.type === "student" && p.student.enrollmentId === st.enrollmentId ? null : { type: "student", student: st }));
  };
  const tapLesson = (l: BoardLesson, movable: boolean, seatFree: boolean) => {
    if (picked?.type === "student" && seatFree) {
      const st = picked.student;
      setPicked(null);
      void propose({
        kind: "join", enrollmentId: st.enrollmentId, studentName: st.name, sessionId: l.id, instructorId: l.instructorId,
        startAt: new Date(l.startAt), endAt: new Date(l.endAt), vehicleId: l.vehicleId, componentType: "BTW_PAIR",
      });
      return;
    }
    if (!movable) return;
    setPending(null);
    setPicked((p) => (p?.type === "lesson" && p.lesson.id === l.id ? null : { type: "lesson", lesson: l }));
  };
  const tapCell = (instructorId: string, minute: number) => {
    if (!picked) return;
    const startAt = at(day, minute, tz);
    if (picked.type === "student") {
      const st = picked.student;
      void propose({
        kind: "create", enrollmentId: st.enrollmentId, studentName: st.name, sessionId: null, instructorId,
        startAt, endAt: new Date(startAt.getTime() + st.defaultDurationMin * 60000), vehicleId: null,
        componentType: st.defaultComponentType,
      });
    } else {
      const l = picked.lesson;
      const len = new Date(l.endAt).getTime() - new Date(l.startAt).getTime();
      void propose({
        kind: "move", enrollmentId: l.students[0]?.enrollmentId ?? null, studentName: l.students.map((s) => s.name).join(", "),
        sessionId: l.id, instructorId, startAt, endAt: new Date(startAt.getTime() + len), vehicleId: l.vehicleId,
        componentType: lessonComponent(l), original: originalOf(l),
      });
    }
    setPicked(null);
  };
  // Where in a lesson block the user grabbed it, in slots, so the lesson
  // keeps that offset under the pointer.
  const grabSlots = useRef(0);
  const [dragging, setDragging] = useState<{ type: "student"; student: QueueStudent } | { type: "lesson"; lesson: BoardLesson } | null>(null);

  const proposalFor = (active: DragStartEvent["active"] | DragOverEvent["active"], overId: string | null): Proposal | null => {
    if (overId?.startsWith("join:")) {
      const data = active.data.current as any;
      const l = board?.lessons.find((x) => x.id === Number(overId.slice(5)));
      if (data?.type !== "student" || !l) return null;
      const st: QueueStudent = data.student;
      return {
        kind: "join", enrollmentId: st.enrollmentId, studentName: st.name, sessionId: l.id, instructorId: l.instructorId,
        startAt: new Date(l.startAt), endAt: new Date(l.endAt), vehicleId: l.vehicleId, componentType: "BTW_PAIR",
      };
    }
    if (!overId?.startsWith("cell:")) return null;
    const [, instructorId, minuteStr] = overId.split("|");
    const minute = Number(minuteStr);
    const data = active.data.current as any;
    if (data?.type === "student") {
      const st: QueueStudent = data.student;
      const startAt = at(day, minute, tz);
      return {
        kind: "create", enrollmentId: st.enrollmentId, studentName: st.name, sessionId: null, instructorId,
        startAt, endAt: new Date(startAt.getTime() + st.defaultDurationMin * 60000), vehicleId: null,
        componentType: st.defaultComponentType,
      };
    }
    if (data?.type === "lesson") {
      const l: BoardLesson = data.lesson;
      const len = new Date(l.endAt).getTime() - new Date(l.startAt).getTime();
      const startAt = at(day, Math.max(0, minute - grabSlots.current * SLOT_MIN), tz);
      return {
        kind: "move", enrollmentId: l.students[0]?.enrollmentId ?? null, studentName: l.students.map((s) => s.name).join(", "),
        sessionId: l.id, instructorId, startAt, endAt: new Date(startAt.getTime() + len),
        // Keep the car when it's free; otherwise the check picks one.
        vehicleId: l.vehicleId,
        componentType: lessonComponent(l), original: originalOf(l),
      };
    }
    return null;
  };

  const onDragStart = (e: DragStartEvent) => {
    setPending(null);
    setPicked(null);
    const lessonId = (e.active.data.current as any)?.lesson?.id;
    const el = lessonId ? document.querySelector(`[data-testid="lesson-${lessonId}"]`) : null;
    const top = el?.getBoundingClientRect().top;
    const y0 = (e.activatorEvent as PointerEvent | undefined)?.clientY;
    grabSlots.current = top != null && y0 != null ? Math.max(0, Math.floor((y0 - top) / SLOT_PX)) : 0;
    setDragging((e.active.data.current as any) ?? null);
  };
  // A free pair seat sits on top of the grid cells; prefer it when a student is over it.
  const overTarget = (e: DragOverEvent | DragEndEvent): string | null => {
    const join = e.collisions?.find((c) => String(c.id).startsWith("join:"));
    return join ? String(join.id) : ((e.over?.id as string) ?? null);
  };
  const onDragOver = (e: DragOverEvent) => showHover(proposalFor(e.active, overTarget(e)));
  const onDragEnd = (e: DragEndEvent) => {
    const p = proposalFor(e.active, overTarget(e));
    setDragging(null);
    setHover(null);
    if (p) void propose(p);
  };

  // Resize: drag a lesson's bottom edge; snaps to 15 minutes.
  const resize = useRef<{ lesson: BoardLesson; startY: number; startEnd: number } | null>(null);
  const [resizePreview, setResizePreview] = useState<{ id: number; endMinute: number } | null>(null);
  const resizeEnd = useRef<number | null>(null);
  const onResizeStart = (lesson: BoardLesson, e: React.PointerEvent) => {
    setPending(null);
    resize.current = { lesson, startY: e.clientY, startEnd: minuteOf(lesson.endAt, day, tz) };
    const move = (ev: PointerEvent) => {
      const r = resize.current;
      if (!r) return;
      const startMin = minuteOf(r.lesson.startAt, day, tz);
      const delta = Math.round((ev.clientY - r.startY) / SLOT_PX) * SLOT_MIN;
      const endMinute = Math.min(Math.max(r.startEnd + delta, startMin + SLOT_MIN), gridEnd);
      resizeEnd.current = endMinute;
      setResizePreview({ id: r.lesson.id, endMinute });
      const l = r.lesson;
      showHover({
        kind: "resize", enrollmentId: l.students[0]?.enrollmentId ?? null, studentName: l.students.map((s) => s.name).join(", "),
        sessionId: l.id, instructorId: l.instructorId, startAt: new Date(l.startAt), endAt: at(day, endMinute, tz),
        vehicleId: l.vehicleId, componentType: lessonComponent(l),
      });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const r = resize.current;
      const endMinute = resizeEnd.current;
      resize.current = null;
      resizeEnd.current = null;
      setHover(null);
      setResizePreview(null);
      if (r && endMinute != null && endMinute !== r.startEnd) {
        const l = r.lesson;
        void propose({
          kind: "resize", enrollmentId: l.students[0]?.enrollmentId ?? null, studentName: l.students.map((s) => s.name).join(", "),
          sessionId: l.id, instructorId: l.instructorId, startAt: new Date(l.startAt), endAt: at(day, endMinute, tz),
          vehicleId: l.vehicleId, componentType: lessonComponent(l), original: originalOf(l),
        });
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // ---------------------------------------------------------------- confirm

  const confirm = useMutation({
    mutationFn: async ({ proposal: p }: { proposal: Proposal }) => {
      if (p.kind === "join") {
        const res = await apiRequest("POST", `/api/tenants/${tenantId}/sessions/${p.sessionId}/pair-join`, {
          enrollmentId: p.enrollmentId,
          sendConfirmationEmail: emailStudent,
        });
        return res.json();
      }
      if (p.kind === "create" && p.componentType === "BTW_PAIR") {
        const res = await apiRequest("POST", `/api/tenants/${tenantId}/enrollments/${p.enrollmentId}/pair-sessions`, {
          instructorId: p.instructorId,
          locationId,
          vehicleId: p.vehicleId,
          startAt: p.startAt.toISOString(),
          sendConfirmationEmail: emailStudent,
        });
        return res.json();
      }
      if (p.kind === "create") {
        const res = await apiRequest("POST", `/api/tenants/${tenantId}/enrollments/${p.enrollmentId}/btw-sessions`, {
          componentType: p.componentType,
          instructorId: p.instructorId,
          locationId,
          vehicleId: p.vehicleId,
          startAt: p.startAt.toISOString(),
          endAt: p.endAt.toISOString(),
          sendConfirmationEmail: emailStudent,
        });
        return res.json();
      }
      const res = await apiRequest("POST", `/api/tenants/${tenantId}/sessions/${p.sessionId}/cancel-and-reschedule`, {
        newStartAt: p.startAt.toISOString(),
        newEndAt: p.endAt.toISOString(),
        newInstructorId: p.instructorId,
        newVehicleId: p.vehicleId,
      });
      return res.json();
    },
    onSuccess: (r: any, { proposal: p }) => {
      setPending(null);
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "scheduling"] });
      // A7: a moved or stretched lesson can be put back for a few seconds.
      const back = p.original;
      const newId: number | undefined = r?.newSession?.id;
      if ((p.kind === "move" || p.kind === "resize") && back && newId) {
        const when = formatInTimeZone(back.startAt, tz, "EEE MMM d 'at' h:mm a");
        toast({
          title: p.kind === "move" ? "Lesson moved" : "Lesson length changed",
          description: "The students have been emailed the new time.",
          duration: 10000,
          action: (
            <ToastAction altText="Undo the change" data-testid="button-undo-lesson-change" onClick={() => undo.mutate({ sessionId: newId, back, when })}>Undo</ToastAction>
          ),
        });
        return;
      }
      toast({
        title: p.kind === "join" ? "Added to pair lesson" : p.kind === "create" ? (p.componentType === "BTW_PAIR" ? "Pair lesson booked" : "Lesson booked") : p.kind === "move" ? "Lesson moved" : "Lesson length changed",
        description: p.kind === "create" || p.kind === "join" ? "It shows on the instructor's My day and in the student's lessons." : "The students have been emailed the new time.",
      });
    },
    onError: (e: any) => toast({ title: "Not saved", description: e?.message, variant: "destructive" }),
  });

  const undo = useMutation({
    mutationFn: async ({ sessionId, back, when }: { sessionId: number; back: NonNullable<Proposal["original"]>; when: string }) =>
      (await apiRequest("POST", `/api/tenants/${tenantId}/sessions/${sessionId}/cancel-and-reschedule`, {
        newStartAt: back.startAt.toISOString(),
        newEndAt: back.endAt.toISOString(),
        newInstructorId: back.instructorId,
        newVehicleId: back.vehicleId,
        emailSubject: "Your lesson time has not changed",
        emailBody: `Please ignore our last email. Your lesson stays on ${when}.`,
      })).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "scheduling"] });
      toast({ title: "Change undone", description: "The lesson is back where it was. The students got a short email saying to ignore the last one." });
    },
    onError: (e: Error) => toast({ title: "Couldn't undo", description: e.message, variant: "destructive" }),
  });

  const makeSolo = useMutation({
    mutationFn: async (lesson: BoardLesson) => (await apiRequest("POST", `/api/tenants/${tenantId}/sessions/${lesson.id}/make-solo`, {})).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "scheduling"] });
      toast({ title: "Now a solo lesson", description: "The student gets the full lesson as practice." });
    },
    onError: (e: any) => toast({ title: "Not changed", description: e?.message, variant: "destructive" }),
  });

  // Changing the car or lesson type re-checks before confirming.
  const updatePending = async (patch: Partial<Proposal>) => {
    if (!pending) return;
    const next = { ...pending.proposal, ...patch };
    // A pair lesson has a fixed length; switching back restores the student's usual length.
    if (patch.componentType && next.kind === "create") {
      const st = queue?.students.find((x) => x.enrollmentId === next.enrollmentId);
      const mins = patch.componentType === "BTW_PAIR" ? (queue?.pairLessonMinutes ?? 120) : (st?.defaultDurationMin ?? 60);
      next.endAt = new Date(next.startAt.getTime() + mins * 60000);
    }
    const result = await runCheck(next);
    setPending({ proposal: next, result });
  };

  // ---------------------------------------------------------------- render

  if (!tenantId) return <div className="p-6 text-muted-foreground">Select a school first.</div>;
  if (activeLocations.length === 0) return <div className="p-6 text-muted-foreground">Add a location first.</div>;

  const instructorName = (id: string) => board?.instructors.find((i) => i.id === id)?.name ?? "";
  const vehicleName = (id: number | null) => board?.vehicles.find((v) => v.id === id)?.name ?? "No car";
  const highlight = hover ?? (pending ? { proposal: pending.proposal, result: pending.result } : null);
  const draggedStudent = dragging?.type === "student" ? dragging.student : null;

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div className="flex items-center gap-2 flex-wrap">
        <h1 className="text-2xl font-bold">Driving lessons</h1>
        <div className="mr-auto"><LocationFilterIndicator appliesHere /></div>
        {/* NAV-3: the board shows one location. With the header on "All locations",
            picking one here sets the header filter, so there is still one filter. */}
        {activeLocations.length > 1 && !selectedLocationId && (
          <Select value={locationId ? String(locationId) : undefined} onValueChange={(v) => { setLocationId(Number(v)); setSelectedLocationId(Number(v)); }}>
            <SelectTrigger className="w-[180px] h-9" data-testid="select-driving-location"><SelectValue placeholder="Location" /></SelectTrigger>
            <SelectContent>
              {activeLocations.map((l) => <SelectItem key={l.id} value={String(l.id)}>{l.name}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Button variant="outline" size="icon" onClick={() => setDay(addDays(day, -1))} data-testid="button-day-prev"><ChevronLeft className="h-4 w-4" /></Button>
        <Button variant="outline" onClick={() => setDay(ymdToday(tz))} data-testid="button-day-today">Today</Button>
        <Button variant="outline" size="icon" onClick={() => setDay(addDays(day, 1))} data-testid="button-day-next"><ChevronRight className="h-4 w-4" /></Button>
        <Input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} className="w-[160px] h-9" data-testid="input-driving-day" />
      </div>
      <p className="text-sm text-muted-foreground">
        {formatInTimeZone(at(day, 12 * 60, tz), tz, "EEEE, MMMM d")} · times in {tz.replace("_", " ")}.{" "}
        <span className="hidden md:inline">Drag a student onto a free slot to book, drag a lesson to move it, or drag its bottom edge to change its length. You can also click a student or lesson, then click a time.</span>
        <span className="md:hidden">Tap a student, then tap a free time to book. Tap a lesson, then tap a new time to move it.</span>
      </p>

      {pending && (
        <Card className={`sticky top-0 z-30 ${pending.result.ok ? "border-primary" : "border-destructive"}`} data-testid="bar-confirm">
          <CardContent className="p-3 flex items-center gap-3 flex-wrap text-sm">
            {pending.result.ok ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : <AlertTriangle className="h-4 w-4 text-destructive" />}
            <span className="font-medium">
              {pending.proposal.kind === "create" ? "Book" : pending.proposal.kind === "join" ? "Add to pair lesson:" : pending.proposal.kind === "move" ? "Move" : "Change"} {pending.proposal.studentName}
            </span>
            <span>
              {fmtTime(pending.proposal.startAt, tz)}–{fmtTime(pending.proposal.endAt, tz)} with {instructorName(pending.proposal.instructorId)}
            </span>
            <Select
              value={pending.proposal.vehicleId ? String(pending.proposal.vehicleId) : undefined}
              onValueChange={(v) => updatePending({ vehicleId: Number(v) })}
            >
              <SelectTrigger className="w-[150px] h-8" data-testid="select-confirm-vehicle">
                <Car className="h-3.5 w-3.5 mr-1" /><SelectValue placeholder="Car" />
              </SelectTrigger>
              <SelectContent>
                {(board?.vehicles ?? []).map((v) => (
                  <SelectItem key={v.id} value={String(v.id)} disabled={!pending.result.freeVehicleIds.includes(v.id) && v.id !== pending.proposal.vehicleId}>
                    {v.name}{!pending.result.freeVehicleIds.includes(v.id) ? " (busy)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {pending.proposal.kind === "join" && (
              <label className="flex items-center gap-1.5">
                <Checkbox checked={emailStudent} onCheckedChange={(v) => setEmailStudent(!!v)} data-testid="checkbox-confirm-email" />
                Email student
              </label>
            )}
            {pending.proposal.kind === "create" && (
              <>
                <Select value={pending.proposal.componentType} onValueChange={(v) => updatePending({ componentType: v as Component })}>
                  <SelectTrigger className="w-[140px] h-8" data-testid="select-confirm-component"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="BTW_PRACTICE">Practice</SelectItem>
                    <SelectItem value="BTW_OBSERVATION">Observation</SelectItem>
                    {queue?.students.find((x) => x.enrollmentId === pending.proposal.enrollmentId)?.pairEligible && (
                      <SelectItem value="BTW_PAIR">Pair lesson</SelectItem>
                    )}
                  </SelectContent>
                </Select>
                <label className="flex items-center gap-1.5">
                  <Checkbox checked={emailStudent} onCheckedChange={(v) => setEmailStudent(!!v)} data-testid="checkbox-confirm-email" />
                  Email student
                </label>
              </>
            )}
            <span className="text-muted-foreground">{pending.result.hours}h</span>
            {!pending.result.ok && (
              <span className="text-destructive">{pending.result.problems.map((x) => x.message).join(" ")}</span>
            )}
            <div className="ml-auto flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => setPending(null)} data-testid="button-confirm-cancel">Cancel</Button>
              <Button
                size="sm"
                onClick={() => confirm.mutate({ proposal: pending.proposal })}
                disabled={!pending.result.ok || confirm.isPending}
                data-testid="button-confirm-lesson"
              >
                {confirm.isPending && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
                Confirm
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {picked && !pending && (
        <div className="sticky top-0 z-30 flex items-center gap-2 rounded-md border border-primary bg-primary/10 px-3 py-2 text-sm" data-testid="bar-picked">
          <span className="min-w-0">
            {picked.type === "student"
              ? <>Booking <b>{picked.student.name}</b>: tap a free time.</>
              : <>Moving <b>{picked.lesson.students.map((s) => s.name).join(", ") || "lesson"}</b>: tap a new time.</>}
          </span>
          <Button size="sm" variant="ghost" className="ml-auto shrink-0" onClick={() => setPicked(null)} data-testid="button-picked-cancel">Cancel</Button>
        </div>
      )}

      <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setDragging(null); setHover(null); }}>
        {/* L1: on phones the student list sits above the board as a row to tap. */}
        <div className="md:hidden space-y-2" data-testid="panel-driving-queue-phone">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium shrink-0">Needs lessons ({queue?.students.length ?? 0})</p>
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a student" className="h-9" data-testid="input-queue-search-phone" />
          </div>
          {focusEnrollmentId && !focused && (
            <p className="text-xs text-muted-foreground">This student has no driving hours left here. <button className="underline" onClick={() => setFocusEnrollmentId(null)}>Show all</button></p>
          )}
          <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1 snap-x">
            {students.map((st) => (
              <div key={st.enrollmentId} className="w-48 shrink-0 snap-start">
                <StudentCard s={st} picked={picked?.type === "student" && picked.student.enrollmentId === st.enrollmentId} onPick={pickStudent} />
              </div>
            ))}
            {queue && students.length === 0 && <p className="text-sm text-muted-foreground">Nobody needs lessons here.</p>}
          </div>
        </div>
        <div className="flex gap-4 items-start">
          <aside className="w-64 shrink-0 space-y-2 hidden md:block" data-testid="panel-driving-queue">
            <p className="text-sm font-medium">Students needing lessons ({queue?.students.length ?? 0})</p>
            {focusEnrollmentId && (
              <div className="flex items-center justify-between gap-2 rounded-md bg-muted px-2 py-1 text-xs" data-testid="chip-queue-focus">
                <span className="truncate">{focused ? `Booking ${focused.name}: drag or click a free time` : "This student has no driving hours left here"}</span>
                <button className="underline shrink-0" onClick={() => setFocusEnrollmentId(null)} data-testid="button-queue-show-all">Show all</button>
              </div>
            )}
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Find a student" className="h-8" data-testid="input-queue-search" />
            <div className="space-y-1.5 max-h-[70vh] overflow-y-auto pr-1">
              {students.map((st) => (
                <StudentCard key={st.enrollmentId} s={st} picked={picked?.type === "student" && picked.student.enrollmentId === st.enrollmentId} onPick={pickStudent} />
              ))}
              {queue && students.length === 0 && <p className="text-sm text-muted-foreground">Nobody needs lessons here.</p>}
            </div>
          </aside>

          <div className="flex-1 min-w-0 overflow-x-auto border rounded-md">
            {isLoading || !board ? (
              <Skeleton className="h-96 w-full" />
            ) : board.instructors.length === 0 ? (
              <div className="p-8 text-center text-sm text-muted-foreground">
                No instructors teach driving here on this day. Set availability on the <Link href="/admin/instructor-availability" className="underline">Instructors</Link> page.
              </div>
            ) : (
              <div className="flex w-max min-w-full">
                <div className="w-14 sm:w-16 shrink-0 border-r">
                  <div className="h-10 border-b" />
                  <div className="relative" style={{ height: slots.length * SLOT_PX }}>
                    {slots.filter((m) => m % 60 === 0).map((m) => (
                      <div key={m} className="absolute right-1 text-[10px] text-muted-foreground -translate-y-1/2" style={{ top: y(m) }}>
                        {fmtTime(at(day, m, tz), tz)}
                      </div>
                    ))}
                  </div>
                </div>
                {board.instructors.map((inst) => {
                  const hl = highlight && highlight.proposal.instructorId === inst.id ? highlight : null;
                  return (
                    <div key={inst.id} className="flex-1 min-w-[9rem] border-r last:border-r-0" data-testid={`column-instructor-${inst.id}`}>
                      <div className="h-10 border-b px-2 flex items-center text-sm font-medium truncate">{inst.name}</div>
                      <div className="relative" style={{ height: slots.length * SLOT_PX }}>
                        {slots.map((m) => (
                          <div key={m} className={`absolute left-0 right-0 ${m % 60 === 0 ? "border-t" : "border-t border-dashed border-muted/50"}`} style={{ top: y(m), height: SLOT_PX }} />
                        ))}
                        {inst.windows.map((w, i) => (
                          <div key={`w${i}`} className="absolute left-0 right-0 bg-green-500/10 pointer-events-none" style={{ top: y(minuteOf(w.startAt, day, tz)), height: y(minuteOf(w.endAt, day, tz)) - y(minuteOf(w.startAt, day, tz)) }} />
                        ))}
                        {inst.timeOff.map((w, i) => (
                          <div
                            key={`t${i}`}
                            className="absolute left-0 right-0 pointer-events-none bg-[repeating-linear-gradient(45deg,transparent,transparent_4px,hsl(var(--muted))_4px,hsl(var(--muted))_8px)]"
                            style={{ top: y(minuteOf(w.startAt, day, tz)), height: y(minuteOf(w.endAt, day, tz)) - y(minuteOf(w.startAt, day, tz)) }}
                            title="Time off"
                          />
                        ))}
                        {slots.map((m) => <Cell key={m} id={`cell:|${inst.id}|${m}`} top={y(m)} onTap={picked ? () => tapCell(inst.id, m) : undefined} />)}
                        {board.lessons.filter((l) => l.instructorId === inst.id).map((l) => {
                          const s0 = minuteOf(l.startAt, day, tz);
                          const e0 = resizePreview?.id === l.id ? resizePreview.endMinute : minuteOf(l.endAt, day, tz);
                          return (
                            <LessonBlock
                              key={l.id} lesson={l} top={y(s0)} height={y(e0) - y(s0)} tz={tz}
                              onResizeStart={onResizeStart} onMakeSolo={(l) => makeSolo.mutate(l)}
                              picked={picked?.type === "lesson" && picked.lesson.id === l.id} onTap={tapLesson}
                            />
                          );
                        })}
                        {hl && (
                          <div
                            className={`absolute left-0.5 right-0.5 rounded-md border-2 pointer-events-none z-10 ${
                              hl.result == null ? "border-muted-foreground/50" : hl.result.ok ? "border-green-600 bg-green-500/10" : "border-destructive bg-destructive/10"
                            }`}
                            style={{ top: y(minuteOf(hl.proposal.startAt, day, tz)), height: y(minuteOf(hl.proposal.endAt, day, tz)) - y(minuteOf(hl.proposal.startAt, day, tz)) }}
                            data-testid="drop-highlight"
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <DragOverlay dropAnimation={null}>
          {draggedStudent ? <div className="w-56"><StudentCard s={draggedStudent} onlyOverlay /></div> : null}
        </DragOverlay>
      </DndContext>

      {hover && (
        <div
          className={`fixed bottom-4 left-1/2 -translate-x-1/2 z-50 rounded-md border shadow-md px-3 py-2 text-sm bg-popover max-w-[90vw] ${
            hover.result && !hover.result.ok ? "border-destructive" : ""
          }`}
          data-testid="drop-status"
        >
          <span className="font-medium">{hover.proposal.studentName}</span>{" "}
          {fmtTime(hover.proposal.startAt, tz)}–{fmtTime(hover.proposal.endAt, tz)} · {instructorName(hover.proposal.instructorId)}
          {hover.result == null ? (
            <span className="text-muted-foreground"> · checking…</span>
          ) : hover.result.ok ? (
            <span className="text-green-700 dark:text-green-400"> · {vehicleName(hover.proposal.vehicleId ?? hover.result.vehicleId)} · OK</span>
          ) : (
            <span className="text-destructive"> · {hover.result.problems.map((x) => x.message).join(" ")}</span>
          )}
        </div>
      )}

      <div className="flex gap-3 text-xs text-muted-foreground flex-wrap">
        <span className="flex items-center gap-1"><span className="inline-block h-3 w-3 bg-green-500/20 border" /> Available</span>
        <span className="flex items-center gap-1"><span className="inline-block h-3 w-3 bg-muted border" /> Time off</span>
        <span className="flex items-center gap-1"><span className="inline-block h-3 w-3 bg-primary/15 border border-primary/40" /> Lesson</span>
        <span className="flex items-center gap-1"><span className="inline-block h-3 w-3 bg-muted border border-dashed" /> Busy elsewhere</span>
        <Badge variant="outline" className="text-[10px]">Times shown in the location's time zone</Badge>
      </div>
    </div>
  );
}
