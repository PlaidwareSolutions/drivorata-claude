// LOCK-1: what the office shows when a school is suspended.
import { Lock, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useTenant } from "@/lib/tenant-context";

/** True when the current school (or its real school, for a practice school) is suspended. */
export function useSchoolLocked(): boolean {
  const { currentTenant } = useTenant();
  const c = currentTenant as any;
  return !!(c?.schoolLocked || c?.tenant?.schoolLocked || c?.tenant?.subscriptionStatus === "suspended");
}

/** Full-page screen for school staff of a suspended school. */
export function SchoolSuspendedScreen() {
  const { currentTenant, tenants, setCurrentTenantId } = useTenant();
  const { logout } = useAuth();
  const others = tenants.filter((t) => t.tenant.id !== currentTenant?.tenant.id && !(t as any).schoolLocked);
  const isPractice = !!currentTenant?.tenant.practiceOfTenantId;
  return (
    <div className="flex items-center justify-center min-h-screen p-6 bg-background" data-testid="screen-school-suspended">
      <div className="w-full max-w-md text-center">
        <div className="mx-auto w-14 h-14 rounded-full bg-destructive/10 text-destructive flex items-center justify-center mb-4">
          <Lock className="h-6 w-6" />
        </div>
        <h1 className="text-xl font-semibold mb-2">{currentTenant?.tenant.name ?? "This school"} is suspended</h1>
        <p className="text-sm text-muted-foreground mb-6">
          {isPractice
            ? "The school this practice school belongs to is suspended, so the practice school is locked too."
            : "This school's Drivorata account is suspended, so the office, the instructor app and the school's website enrollments are paused."}{" "}
          Please contact Drivorata support to reactivate it.
        </p>
        <div className="flex flex-col gap-2">
          {others.map((t) => (
            <Button key={t.tenant.id} variant="outline" onClick={() => setCurrentTenantId(t.tenant.id)} data-testid={`button-suspended-switch-${t.tenant.id}`}>
              Open {t.tenant.name}
            </Button>
          ))}
          <Button variant="ghost" onClick={() => logout()} data-testid="button-suspended-logout">Sign out</Button>
        </div>
      </div>
    </div>
  );
}

/** Strip for platform staff working inside a suspended school. */
export function SchoolSuspendedBanner() {
  return (
    <div className="flex items-center gap-2 px-4 py-2 bg-destructive/10 border-b border-destructive/30 text-sm" data-testid="banner-school-suspended">
      <ShieldAlert className="h-4 w-4 text-destructive shrink-0" />
      <span>
        <span className="font-semibold">Suspended school.</span> Staff, instructors and the storefront are locked out. You can still get in as platform staff; set the status back in Platform &gt; Tenants to reactivate.
      </span>
    </div>
  );
}
