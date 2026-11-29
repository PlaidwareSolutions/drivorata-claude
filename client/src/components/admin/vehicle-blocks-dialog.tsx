// SCH-2: date ranges a vehicle can't be used (servicing, inspection).
// Slot suggestions and booking checks treat these as busy.
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Trash2 } from "lucide-react";
import type { Vehicle, VehicleBlock } from "@shared/schema";

function fmt(at: string | Date) {
  return new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function VehicleBlocksDialog({
  tenantId,
  vehicle,
  onOpenChange,
}: {
  tenantId: number;
  vehicle: Vehicle | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { toast } = useToast();
  const [startAt, setStartAt] = useState("");
  const [endAt, setEndAt] = useState("");
  const [reason, setReason] = useState("");
  const key = ["/api/tenants", tenantId, "vehicles", vehicle?.id, "blocks"];

  const { data: blocks = [], isLoading } = useQuery<VehicleBlock[]>({
    queryKey: key,
    queryFn: async () => {
      const from = new Date(Date.now() - 86400000).toISOString();
      const res = await fetch(`/api/tenants/${tenantId}/vehicles/${vehicle!.id}/blocks?from=${encodeURIComponent(from)}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load blocks");
      return res.json();
    },
    enabled: !!vehicle,
  });

  const create = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/tenants/${tenantId}/vehicles/${vehicle!.id}/blocks`, {
        startAt: new Date(startAt).toISOString(),
        endAt: new Date(endAt).toISOString(),
        reason: reason || null,
      });
      return res.json() as Promise<{ block: VehicleBlock; clashingSessions: Array<{ id: number; startAt: string }> }>;
    },
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: key });
      setStartAt("");
      setEndAt("");
      setReason("");
      const n = r.clashingSessions.length;
      toast({
        title: "Vehicle blocked",
        description: n > 0 ? `${n} lesson${n === 1 ? "" : "s"} already booked in this car during the block. Move ${n === 1 ? "it" : "them"} to another car.` : undefined,
        variant: n > 0 ? "destructive" : undefined,
      });
    },
    onError: (e: any) => toast({ title: e?.message || "Failed to block vehicle", variant: "destructive" }),
  });

  const remove = useMutation({
    mutationFn: async (blockId: number) => {
      await apiRequest("DELETE", `/api/tenants/${tenantId}/vehicles/${vehicle!.id}/blocks/${blockId}`);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
    onError: (e: any) => toast({ title: e?.message || "Failed to remove block", variant: "destructive" }),
  });

  const valid = !!startAt && !!endAt && new Date(endAt) > new Date(startAt);

  return (
    <Dialog open={!!vehicle} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Unavailable times: {vehicle?.name}</DialogTitle>
          <DialogDescription>
            Block this car for servicing or inspection. It won't be offered or bookable during these times.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          {isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : blocks.length === 0 ? (
            <p className="text-sm text-muted-foreground">No upcoming blocks.</p>
          ) : (
            <div className="border rounded-md divide-y">
              {blocks.map((b) => (
                <div key={b.id} className="flex items-center gap-2 px-3 py-2" data-testid={`row-vehicle-block-${b.id}`}>
                  <div className="flex-1 text-sm">
                    <div>{fmt(b.startAt)} – {fmt(b.endAt)}</div>
                    {b.reason && <div className="text-muted-foreground">{b.reason}</div>}
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => remove.mutate(b.id)}
                    disabled={remove.isPending}
                    data-testid={`button-delete-vehicle-block-${b.id}`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
          <div className="space-y-1">
            <Label htmlFor="block-start">From</Label>
            <Input id="block-start" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} data-testid="input-block-start" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="block-end">Until</Label>
            <Input id="block-end" type="datetime-local" value={endAt} onChange={(e) => setEndAt(e.target.value)} data-testid="input-block-end" />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="block-reason">Reason (optional)</Label>
            <Input id="block-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Oil change" data-testid="input-block-reason" />
          </div>
        </div>
        <Button onClick={() => create.mutate()} disabled={!valid || create.isPending} data-testid="button-add-vehicle-block">
          {create.isPending ? "Saving…" : "Block this time"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
