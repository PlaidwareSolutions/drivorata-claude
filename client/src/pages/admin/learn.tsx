// C: the Learn library. Short courses per role; each lesson is a clip (when
// there is one), the how-to steps, and "Try it in your practice school".
// Each person ticks lessons off; the owner sees the team's progress.
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { BookOpen, CheckCircle2, ChevronDown, ChevronRight, Circle, FlaskConical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { VideoClip } from "@/components/video-clip";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useTenant } from "@/lib/tenant-context";
import { articleBySlug } from "@/lib/help-articles";
import { clipFor } from "@/lib/videos";
import { COURSES, coursesFor, type Course } from "@shared/courses";
import { cn } from "@/lib/utils";

interface LearnData { done: string[]; practiceTenantId: number | null; inPractice: boolean }
interface TeamRow { userId: string; name: string; roles: string[]; done: string[] }

const ROLE_NAMES: Record<string, string> = { tenant_admin: "Owner", office_manager: "Office", instructor: "Instructor" };

export default function LearnPage() {
  const { currentTenant, hasAnyRole, setCurrentTenantId } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const isOffice = hasAnyRole("platform_admin", "tenant_admin", "office_manager");
  const teaches = hasAnyRole("instructor");
  const key = ["/api/tenants", tenantId, "learn"];
  const { data } = useQuery<LearnData>({ queryKey: key, enabled: !!tenantId });
  const courses = [...(isOffice ? coursesFor("office") : []), ...(teaches || !isOffice ? coursesFor("instructor") : [])];
  const done = new Set(data?.done ?? []);
  const [, navigate] = useLocation();
  const { toast } = useToast();

  const mark = useMutation({
    mutationFn: async (v: { lessonKey: string; done: boolean }) => (await apiRequest("POST", `/api/tenants/${tenantId}/learn`, v)).json(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "learn", "team"] });
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });

  const tryIt = (path: string) => {
    if (data?.inPractice) { navigate(path); return; }
    if (data?.practiceTenantId) {
      try { localStorage.setItem("currentTenantId", String(data.practiceTenantId)); } catch { /* the state below still switches */ }
      setCurrentTenantId(data.practiceTenantId);
      window.location.assign(path);
      return;
    }
    toast({
      title: "No practice school yet",
      description: isOffice ? "Make one under Settings > School > Practice school, then come back." : "Ask your school's owner to make a practice school and add you to it.",
    });
  };

  if (!tenantId) return <div className="p-6 text-muted-foreground">Select a school first.</div>;

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-5" data-testid="page-learn">
      <div>
        <h1 className="text-2xl font-bold">Learn</h1>
        <p className="text-muted-foreground mt-1">Short lessons, a few minutes each. Read or watch, then try it in your practice school, where nothing touches real students or money.</p>
        {data?.inPractice && <p className="text-sm mt-2 inline-flex items-center gap-1 text-primary" data-testid="text-in-practice"><FlaskConical className="h-4 w-4" />You're in the practice school. Try anything.</p>}
      </div>

      {courses.map((c) => (
        <CourseCard key={c.key} course={c} done={done} busy={mark.isPending}
          onMark={(lessonKey, d) => mark.mutate({ lessonKey, done: d })} onTry={tryIt} />
      ))}

      {isOffice && <TeamProgress tenantId={tenantId} />}
    </div>
  );
}

function CourseCard({ course, done, busy, onMark, onTry }: {
  course: Course; done: Set<string>; busy: boolean;
  onMark: (lessonKey: string, done: boolean) => void; onTry: (path: string) => void;
}) {
  const finished = course.lessons.filter((l) => done.has(l)).length;
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card data-testid={`course-${course.key}`}>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="text-lg">{course.title}</CardTitle>
            <CardDescription>{course.who} · {course.lessons.length} lessons</CardDescription>
          </div>
          <span className="text-sm text-muted-foreground whitespace-nowrap" data-testid={`text-course-progress-${course.key}`}>{finished} of {course.lessons.length} done</span>
        </div>
        <Progress value={(finished / course.lessons.length) * 100} className="h-1.5 mt-2" />
      </CardHeader>
      <CardContent className="divide-y p-0">
        {course.lessons.map((slug, i) => {
          const a = articleBySlug(slug);
          if (!a) return null;
          const isOpen = open === slug;
          const isDone = done.has(slug);
          return (
            <div key={slug} data-testid={`lesson-${slug}`}>
              <button type="button" onClick={() => setOpen(isOpen ? null : slug)} aria-expanded={isOpen}
                className="w-full flex items-center gap-3 px-6 py-3 text-left hover:bg-muted/50" data-testid={`button-lesson-${slug}`}>
                {isDone ? <CheckCircle2 className="h-5 w-5 text-green-600 shrink-0" /> : <Circle className="h-5 w-5 text-muted-foreground shrink-0" />}
                <span className="flex-1">
                  <span className={cn("font-medium text-sm block", isDone && "text-muted-foreground")}>{i + 1}. {a.title}</span>
                  <span className="text-xs text-muted-foreground">{a.summary}{clipFor(slug) ? " · has a video" : ""}</span>
                </span>
                {isOpen ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}
              </button>
              {isOpen && (
                <div className="px-6 pb-5 space-y-4">
                  <VideoClip slug={slug} title={a.title} />
                  <ol className="list-decimal pl-5 space-y-1.5 text-sm">{a.steps.map((st, k) => <li key={k}>{st}</li>)}</ol>
                  {a.notes?.map((n, k) => <p key={k} className="text-sm text-muted-foreground">{n}</p>)}
                  <div className="flex flex-wrap gap-2">
                    {a.pages[0] && (
                      <Button variant="outline" onClick={() => onTry(a.pages[0])} data-testid={`button-try-${slug}`}>
                        <FlaskConical className="h-4 w-4 mr-1" />Try it in your practice school
                      </Button>
                    )}
                    <Button variant={isDone ? "ghost" : "default"} disabled={busy} onClick={() => onMark(slug, !isDone)} data-testid={`button-done-${slug}`}>
                      {isDone ? "Mark as not done" : "I've got it"}
                    </Button>
                    <Button asChild variant="ghost"><Link href={`/admin/guide/${slug}`}><BookOpen className="h-4 w-4 mr-1" />Open the how-to</Link></Button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function TeamProgress({ tenantId }: { tenantId: number }) {
  const { data: team = [] } = useQuery<TeamRow[]>({ queryKey: ["/api/tenants", tenantId, "learn", "team"] });
  if (team.length === 0) return null;
  const office = coursesFor("office");
  const inst = COURSES.find((c) => c.key === "instructor")!;
  const count = (c: Course, done: string[]) => c.lessons.filter((l) => done.includes(l)).length;
  return (
    <Card data-testid="card-team-progress">
      <CardHeader className="pb-2">
        <CardTitle className="text-lg">Your team</CardTitle>
        <CardDescription>Lessons each person has finished. New staff get a link to Learn in their welcome email.</CardDescription>
      </CardHeader>
      <CardContent className="p-0 overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              {office.map((c) => <TableHead key={c.key} className="whitespace-nowrap">{c.title}</TableHead>)}
              <TableHead className="whitespace-nowrap">{inst.title}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {team.map((p) => {
              const isOffice = p.roles.some((r) => r !== "instructor");
              const teaches = p.roles.includes("instructor");
              return (
                <TableRow key={p.userId} data-testid={`team-row-${p.userId}`}>
                  <TableCell><span className="font-medium">{p.name}</span><span className="block text-xs text-muted-foreground">{p.roles.map((r) => ROLE_NAMES[r] ?? r).join(", ")}</span></TableCell>
                  {office.map((c) => <TableCell key={c.key} className="text-sm">{isOffice ? `${count(c, p.done)} of ${c.lessons.length}` : "—"}</TableCell>)}
                  <TableCell className="text-sm">{teaches ? `${count(inst, p.done)} of ${inst.lessons.length}` : "—"}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
