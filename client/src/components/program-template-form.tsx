// A2: start a program from a Texas template: pick one, name it, type a price.
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { TX_TEMPLATES, templateBody, type ProgramTemplate } from "@/lib/program-templates";
import { cn } from "@/lib/utils";

export function ProgramTemplateForm({ tenantId, onCreated }: { tenantId: number; onCreated?: (pkg: { id: number; name: string }, t: ProgramTemplate) => void }) {
  const { toast } = useToast();
  const [picked, setPicked] = useState<ProgramTemplate | null>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const priceNum = Number(price);
  const priceOk = price.trim() !== "" && Number.isFinite(priceNum) && priceNum >= 0 && priceNum < 100000;
  const create = useMutation({
    mutationFn: async () => {
      const pkg = await (await apiRequest("POST", `/api/tenants/${tenantId}/packages`, templateBody(picked!, name, priceNum))).json();
      for (const [i, c] of picked!.components.entries()) {
        await apiRequest("POST", `/api/tenants/${tenantId}/packages/${pkg.id}/components`, { ...c, sortOrder: i });
      }
      return pkg;
    },
    onSuccess: (pkg: { id: number; name: string }) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "packages"] });
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "setup"] });
      toast({
        title: `${pkg.name} added`,
        description: picked!.needsClassGroup
          ? "Next: add a class group (its dates) so families can enroll."
          : "Families can buy it on your website now. You can change any detail on the program's page.",
      });
      onCreated?.(pkg, picked!);
      setPicked(null); setName(""); setPrice("");
    },
    onError: (e: Error) => toast({ title: "Program not added", description: e.message, variant: "destructive" }),
  });
  return (
    <div className="space-y-3" data-testid="program-template-form">
      <div className="grid gap-2 sm:grid-cols-2">
        {TX_TEMPLATES.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => { setPicked(t); setName(t.program.name); }}
            className={cn("text-left rounded-md border p-3 hover:bg-muted", picked?.key === t.key && "border-primary ring-1 ring-primary")}
            data-testid={`template-${t.key}`}
            aria-pressed={picked?.key === t.key}
          >
            <span className="font-medium text-sm flex items-center gap-1">{picked?.key === t.key && <Check className="h-4 w-4 text-primary" />}{t.title}</span>
            <span className="text-xs text-muted-foreground block mt-1">{t.text}</span>
          </button>
        ))}
      </div>
      {picked && (
        <div className="grid gap-3 sm:grid-cols-[1fr_10rem] items-end rounded-md border p-3 bg-muted/30">
          <div className="space-y-1">
            <Label htmlFor="tpl-name">Name families see</Label>
            <Input id="tpl-name" value={name} onChange={(e) => setName(e.target.value)} data-testid="input-template-name" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tpl-price">Your price ($)</Label>
            <Input id="tpl-price" inputMode="decimal" placeholder="e.g. 450" value={price} onChange={(e) => setPrice(e.target.value)} data-testid="input-template-price" />
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">
            Hours, ages and wording come from the template. You can change any of it later on the program's page.
          </p>
          <Button className="sm:col-span-2 sm:justify-self-start" disabled={!priceOk || create.isPending} onClick={() => create.mutate()} data-testid="button-create-from-template">
            {create.isPending ? "Adding..." : "Add this program"}
          </Button>
        </div>
      )}
    </div>
  );
}
