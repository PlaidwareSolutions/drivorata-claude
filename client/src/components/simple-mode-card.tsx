// A6: Simple mode keeps the menu short for a new owner. "Show every feature"
// brings back Promotions, Forms, Domain and Theme.
import { useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useTenant } from "@/lib/tenant-context";

export function SimpleModeCard({ tenantId }: { tenantId: number }) {
  const { currentTenant } = useTenant();
  const { toast } = useToast();
  const showAll = !currentTenant?.tenant.simpleMode;
  const save = useMutation({
    mutationFn: async (simpleMode: boolean) => (await apiRequest("PATCH", `/api/tenants/${tenantId}`, { simpleMode })).json(),
    onSuccess: (_d, simpleMode) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants"] });
      queryClient.invalidateQueries({ queryKey: ["/api/platform/tenants"] });
      toast({
        title: simpleMode ? "Simple menu on" : "Every feature showing",
        description: simpleMode
          ? "Promotions, Forms, Domain and Theme are hidden from the menu. Nothing in them is lost."
          : "Promotions, Forms, Domain and Theme are back in the menu.",
      });
    },
    onError: (e: Error) => toast({ title: "Not saved", description: e.message, variant: "destructive" }),
  });
  return (
    <Card data-testid="card-simple-mode">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Menu</CardTitle>
        <CardDescription>A short menu is easier while you learn. Turn on more when you need them.</CardDescription>
      </CardHeader>
      <CardContent>
        <label className="flex items-center justify-between gap-4 rounded-md border p-3 cursor-pointer">
          <span>
            <span className="font-medium text-sm block">Show every feature</span>
            <span className="text-sm text-muted-foreground">Adds Promotions (discount codes), Forms, Domain and Theme to the menu.</span>
          </span>
          <Switch
            checked={showAll}
            disabled={save.isPending}
            onCheckedChange={(on) => save.mutate(!on)}
            data-testid="switch-show-every-feature"
          />
        </label>
      </CardContent>
    </Card>
  );
}
