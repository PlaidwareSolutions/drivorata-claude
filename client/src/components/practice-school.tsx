// PRACTICE-1: one practice school per school, made and reset by the owner.
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { GraduationCap, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useTenant } from "@/lib/tenant-context";

interface PracticeInfo {
  isPractice: boolean;
  source: { id: number; name: string } | null;
  practice: { id: number; name: string } | null;
}

function usePracticeInfo(tenantId: number | undefined) {
  return useQuery<PracticeInfo>({ queryKey: [`/api/tenants/${tenantId}/practice`], enabled: !!tenantId });
}

/** Switch the office to another school the user belongs to (the choice lives in localStorage). */
function useSwitchTo() {
  const { setCurrentTenantId } = useTenant();
  return (id: number) => {
    try { localStorage.setItem("currentTenantId", String(id)); } catch { /* private mode: the state below still switches */ }
    setCurrentTenantId(id);
    window.location.assign("/admin");
  };
}

function useReset(tenantId: number, onDone: () => void) {
  const { toast } = useToast();
  return useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/tenants/${tenantId}/practice/reset`, {})).json(),
    onSuccess: () => {
      onDone();
      queryClient.invalidateQueries();
      toast({ title: "Practice school started over", description: "Made-up students are back as they were; your own practice changes are gone." });
    },
    onError: (e: Error) => toast({ title: "Not reset", description: e.message, variant: "destructive" }),
  });
}

function ResetDialog({ open, onOpenChange, tenantId }: { open: boolean; onOpenChange: (o: boolean) => void; tenantId: number }) {
  const reset = useReset(tenantId, () => onOpenChange(false));
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent data-testid="dialog-practice-reset">
        <AlertDialogHeader>
          <AlertDialogTitle>Start the practice school over?</AlertDialogTitle>
          <AlertDialogDescription>
            Everything done here since the last start is removed, and the setup is copied again from your real school as it is now.
            The made-up students come back in their starting state. Your API keys, payment settings and staff stay.
            Your real school is not touched.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={(e) => { e.preventDefault(); reset.mutate(); }} disabled={reset.isPending} data-testid="button-practice-reset-confirm">
            {reset.isPending ? "Starting over..." : "Start over"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A strip under the header while working in a practice school. */
export function PracticeBanner() {
  const { currentTenant, hasAnyRole } = useTenant();
  // I2: only school admins may start the practice school over (the server checks too).
  const canReset = hasAnyRole("platform_admin", "tenant_admin", "office_manager");
  const tenantId = currentTenant?.tenant.id;
  const isPractice = !!currentTenant?.tenant.practiceOfTenantId;
  const { data } = usePracticeInfo(isPractice ? tenantId : undefined);
  const switchTo = useSwitchTo();
  const [open, setOpen] = useState(false);
  if (!isPractice || !tenantId) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-4 py-1.5 sm:py-2 bg-sky-50 dark:bg-sky-950/40 border-b border-sky-200 dark:border-sky-800" data-testid="banner-practice">
      <p className="text-sm text-sky-900 dark:text-sky-200 flex items-center gap-2 min-w-0">
        <GraduationCap className="h-4 w-4 shrink-0" />
        {/* G4: one line on phones; the full sentence from tablet width up. */}
        <span><span className="font-semibold">Practice school.</span><span className="hidden sm:inline"> Students here are made up; no real money moves and they get no emails.</span><span className="sm:hidden"> Made-up data.</span></span>
      </p>
      <div className="flex gap-2 shrink-0">
        {data?.source && (
          <Button size="sm" variant="outline" className="h-8" onClick={() => switchTo(data.source!.id)} data-testid="button-practice-back">
            <span className="sm:hidden">Leave</span><span className="hidden sm:inline">Back to {data.source.name}</span>
          </Button>
        )}
        {canReset && (
          <Button size="sm" variant="outline" className="h-8" onClick={() => setOpen(true)} data-testid="button-practice-reset"><RotateCcw className="h-3.5 w-3.5 mr-1.5" />Start over</Button>
        )}
      </div>
      <ResetDialog open={open} onOpenChange={setOpen} tenantId={tenantId} />
    </div>
  );
}

/** Settings > School: make, open or start over the practice school. */
export function PracticeSchoolCard({ tenantId }: { tenantId: number }) {
  const { toast } = useToast();
  const { hasRole } = useTenant();
  const { data } = usePracticeInfo(tenantId);
  const switchTo = useSwitchTo();
  const [open, setOpen] = useState(false);
  const make = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/tenants/${tenantId}/practice`, {})).json(),
    onSuccess: (r: { practice: { id: number; name: string } }) => {
      queryClient.invalidateQueries({ queryKey: [`/api/tenants/${tenantId}/practice`] });
      toast({ title: "Practice school ready", description: `${r.practice.name} has your setup and made-up students.` });
    },
    onError: (e: Error) => toast({ title: "Not made", description: e.message, variant: "destructive" }),
  });
  if (!data) return null;
  const owner = hasRole("tenant_admin");

  return (
    <Card data-testid="card-practice-school">
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><GraduationCap className="h-5 w-5" />Practice school</CardTitle>
        <CardDescription>
          {data.isPractice
            ? `This is the practice copy of ${data.source?.name ?? "your school"}. Try anything here; start over whenever you like.`
            : "A copy of this school's setup with made-up students in every situation the office handles: approvals, cash, permits, no-shows, pair lessons, road tests and balances. Use it to learn the screens and to train staff. Nothing there is real: no money moves and made-up students get no emails."}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        {data.isPractice ? (
          <>
            {data.source && <Button variant="outline" onClick={() => switchTo(data.source!.id)}>Back to {data.source.name}</Button>}
            <Button variant="outline" onClick={() => setOpen(true)}><RotateCcw className="h-4 w-4 mr-1.5" />Start over</Button>
            <ResetDialog open={open} onOpenChange={setOpen} tenantId={tenantId} />
          </>
        ) : data.practice ? (
          <Button onClick={() => switchTo(data.practice!.id)} data-testid="button-practice-open">Open {data.practice.name}</Button>
        ) : owner ? (
          <Button onClick={() => make.mutate()} disabled={make.isPending} data-testid="button-practice-make">
            {make.isPending ? "Making it (about a minute)..." : "Make a practice school"}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">Ask the school's owner to make one.</p>
        )}
      </CardContent>
    </Card>
  );
}
