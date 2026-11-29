import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { apiRequest, apiErrorMessage, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

// TEN-1: platform admins create a school here (self-signup never shows to staff).

const slugify = (v: string) =>
  v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

export function NewSchoolDialog({ onCreated }: { onCreated?: (tenant: { id: number }) => void }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [adminEmail, setAdminEmail] = useState("");

  const reset = () => {
    setName(""); setSlug(""); setSlugEdited(false); setEmail(""); setPhone(""); setAdminEmail("");
  };

  const create = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/platform/tenants", { name, slug, email, phone, adminEmail });
      return res.json();
    },
    onSuccess: (tenant) => {
      queryClient.invalidateQueries({ queryKey: ["/api/platform/tenants"] });
      toast({ title: "School created", description: adminEmail ? `${adminEmail} becomes its admin when they sign in.` : undefined });
      setOpen(false);
      reset();
      onCreated?.(tenant);
    },
    onError: (e) => {
      toast({ title: "Couldn't create school", description: apiErrorMessage(e), variant: "destructive" });
    },
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
      <DialogTrigger asChild>
        <Button data-testid="button-new-school">
          <Plus className="h-4 w-4 mr-1" /> New school
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New school</DialogTitle>
          <DialogDescription>Creates an empty school. Add locations, packages and branding from inside it.</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={(e) => { e.preventDefault(); create.mutate(); }}
        >
          <div className="space-y-1">
            <Label htmlFor="ns-name">School name</Label>
            <Input
              id="ns-name"
              value={name}
              required
              onChange={(e) => { setName(e.target.value); if (!slugEdited) setSlug(slugify(e.target.value)); }}
              data-testid="input-new-school-name"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="ns-slug">URL slug</Label>
            <Input
              id="ns-slug"
              value={slug}
              required
              onChange={(e) => { setSlug(slugify(e.target.value)); setSlugEdited(true); }}
              data-testid="input-new-school-slug"
            />
            <p className="text-xs text-muted-foreground">Lowercase letters, numbers and dashes. Can't easily change once a storefront uses it.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="ns-email">Contact email</Label>
              <Input id="ns-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ns-phone">Phone</Label>
              <Input id="ns-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="ns-admin">School admin email (optional)</Label>
            <Input id="ns-admin" type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} data-testid="input-new-school-admin" />
            <p className="text-xs text-muted-foreground">They get admin access the first time they sign in with this email.</p>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={create.isPending || !name.trim() || !slug} data-testid="button-create-school">
              {create.isPending ? "Creating..." : "Create school"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
