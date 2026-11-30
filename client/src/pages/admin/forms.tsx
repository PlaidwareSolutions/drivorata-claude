import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTenant } from "@/lib/tenant-context";
import { apiErrorMessage, apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { ObjectUploader } from "@/components/ObjectUploader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { FileText, Plus, Trash2 } from "lucide-react";

// DOC-1: the school's own PDF forms. Upload one, then map each of its fields
// (or, for a flat PDF, a page position) to student data. Students' profiles
// then print them filled.

interface Mapping { pdfField?: string; page?: number; x?: number; y?: number; size?: number; maxWidth?: number; source: string }
interface Template {
  id: number; name: string; description: string | null; fileUrl: string; fields: Mapping[]; packageIds: number[];
  journeyStep: string | null; active: boolean;
  inspection?: { pages: Array<{ width: number; height: number }>; fields: Array<{ name: string; type: string; page: number | null }> } | null;
  fileProblem?: string | null;
}
interface Source { key: string; label: string; group: string }

const NONE = "__none__";

export default function FormsPage() {
  const { currentTenant } = useTenant();
  const tenantId = currentTenant?.tenant.id;
  const { toast } = useToast();
  const [selected, setSelected] = useState<number | null>(null);
  const listKey = ["/api/tenants", tenantId, "form-templates"];
  const { data: templates = [], isLoading } = useQuery<Template[]>({
    queryKey: listKey,
    queryFn: async () => (await fetch(`/api/tenants/${tenantId}/form-templates?all=1`, { credentials: "include" })).json(),
    enabled: !!tenantId,
  });
  const create = useMutation({
    mutationFn: async (fileUrl: string) => (await apiRequest("POST", `/api/tenants/${tenantId}/form-templates`, { name: "New form", fileUrl })).json(),
    onSuccess: (t: Template) => { queryClient.invalidateQueries({ queryKey: listKey }); setSelected(t.id); toast({ title: "Form uploaded", description: "Now map its fields." }); },
    onError: (e) => toast({ title: "Not added", description: apiErrorMessage(e), variant: "destructive" }),
  });

  if (!tenantId) return null;
  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-4">
      <div className="flex items-center gap-3 flex-wrap">
        <h1 className="text-2xl font-bold mr-auto">Forms</h1>
        <ObjectUploader onUploaded={(u: string) => create.mutate(u)}>
          <span className="flex items-center gap-1" data-testid="button-upload-form"><Plus className="h-4 w-4" /> Upload a PDF form</span>
        </ObjectUploader>
      </div>
      <p className="text-sm text-muted-foreground">
        Upload the forms you fill by hand today. Map each field to student data once, then print them filled from any student's profile.
      </p>
      {!isLoading && templates.length === 0 ? (
        <div data-testid="card-forms-empty">
          <EmptyState
            icon={FileText}
            title="No forms yet"
            why="Upload a PDF form you fill by hand today, such as a parent consent form, with the button above. After that you can print it already filled in from any student's profile."
            article="forms"
            testId="empty-forms"
          />
        </div>
      ) : (
      <div className="grid gap-4 md:grid-cols-[260px_1fr]">
        <div className="space-y-2">
          {isLoading ? <Skeleton className="h-24" /> : templates.length === 0 ? (
            <p className="text-sm text-muted-foreground">No forms yet.</p>
          ) : templates.map((t) => (
            <button key={t.id} onClick={() => setSelected(t.id)} data-testid={`form-template-${t.id}`}
              className={`w-full text-left rounded-md border p-3 text-sm hover:bg-muted ${selected === t.id ? "border-primary" : ""}`}>
              <div className="flex items-center gap-2"><FileText className="h-4 w-4 text-muted-foreground" /><span className="font-medium">{t.name}</span></div>
              <div className="text-xs text-muted-foreground mt-1">{t.fields.length} mapped{!t.active && " · hidden"}</div>
            </button>
          ))}
        </div>
        {selected ? <TemplateEditor key={selected} tenantId={tenantId} id={selected} /> : (
          <Card><CardContent className="p-8 text-center text-sm text-muted-foreground">Pick a form on the left to map its fields.</CardContent></Card>
        )}
      </div>
      )}
    </div>
  );
}

function SourceSelect({ sources, value, onChange, testId }: { sources: Source[]; value: string; onChange: (v: string) => void; testId: string }) {
  const groups = useMemo(() => Array.from(new Set(sources.map((s) => s.group))), [sources]);
  return (
    <Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger className="h-8" data-testid={testId}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>Leave blank</SelectItem>
        {groups.map((g) => (
          <SelectGroup key={g}>
            <SelectLabel>{g}</SelectLabel>
            {sources.filter((s) => s.group === g).map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}
          </SelectGroup>
        ))}
      </SelectContent>
    </Select>
  );
}

function TemplateEditor({ tenantId, id }: { tenantId: number; id: number }) {
  const { toast } = useToast();
  const key = ["/api/tenants", tenantId, "form-templates", id];
  const { data: t } = useQuery<Template>({ queryKey: key, queryFn: async () => (await fetch(`/api/tenants/${tenantId}/form-templates/${id}`, { credentials: "include" })).json() });
  const { data: srcs } = useQuery<{ sources: Source[] }>({ queryKey: ["/api/tenants", tenantId, "form-sources"] });
  const { data: packages = [] } = useQuery<Array<{ id: number; name: string }>>({ queryKey: ["/api/tenants", tenantId, "packages"] });
  const [name, setName] = useState("");
  const [byField, setByField] = useState<Record<string, string>>({});
  const [placed, setPlaced] = useState<Mapping[]>([]);
  const [pkgIds, setPkgIds] = useState<number[]>([]);
  const [active, setActive] = useState(true);
  useEffect(() => {
    if (!t) return;
    setName(t.name);
    setByField(Object.fromEntries(t.fields.filter((f) => f.pdfField).map((f) => [f.pdfField!, f.source])));
    setPlaced(t.fields.filter((f) => !f.pdfField));
    setPkgIds(t.packageIds);
    setActive(t.active);
  }, [t]);
  const save = useMutation({
    mutationFn: async () => apiRequest("PATCH", `/api/tenants/${tenantId}/form-templates/${id}`, {
      name, active, packageIds: pkgIds,
      fields: [
        ...Object.entries(byField).filter(([, s]) => s).map(([pdfField, source]) => ({ pdfField, source })),
        ...placed.filter((p) => p.source && p.x != null && p.y != null),
      ],
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/tenants", tenantId, "form-templates"] });
      toast({ title: "Form saved" });
    },
    onError: (e) => toast({ title: "Not saved", description: apiErrorMessage(e), variant: "destructive" }),
  });
  if (!t || !srcs) return <Skeleton className="h-64" />;
  const sources = srcs.sources;
  const pdfFields = t.inspection?.fields ?? [];
  const page = t.inspection?.pages[0];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2 flex-wrap">
          <Input value={name} onChange={(e) => setName(e.target.value)} className="max-w-sm" data-testid="input-form-name" />
          <a href={t.fileUrl} target="_blank" rel="noreferrer" className="text-sm font-normal underline">Open the blank PDF</a>
        </CardTitle>
        <CardDescription>
          {t.fileProblem ?? `${t.inspection?.pages.length ?? 0} page(s)${page ? `, ${Math.round(page.width)}×${Math.round(page.height)} pt` : ""}. ${pdfFields.length ? `${pdfFields.length} fillable fields found.` : "No fillable fields: place text by position below."}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {pdfFields.length > 0 && (
          <section className="space-y-2">
            <h3 className="font-medium text-sm">Fields in the PDF</h3>
            <div className="grid gap-2">
              {pdfFields.map((f) => (
                <div key={f.name} className="grid grid-cols-[1fr_1fr] gap-2 items-center text-sm">
                  <span className="truncate" title={f.name}>
                    {f.name} <Badge variant="outline" className="ml-1">{f.type}</Badge>{f.page != null && <span className="text-xs text-muted-foreground"> p.{f.page + 1}</span>}
                  </span>
                  <SourceSelect sources={sources} value={byField[f.name] ?? ""} onChange={(v) => setByField({ ...byField, [f.name]: v })} testId={`select-field-${f.name}`} />
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="font-medium text-sm mr-auto">Text placed by position</h3>
            <Button size="sm" variant="outline" onClick={() => setPlaced([...placed, { page: 0, x: 72, y: 700, size: 10, source: "" }])} data-testid="button-add-placement">
              <Plus className="h-3.5 w-3.5 mr-1" /> Add
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">For flat PDFs. Positions are in points from the bottom-left corner (letter paper is 612 wide and 792 tall); text shrinks to fit the page.</p>
          {placed.map((p, i) => {
            const set = (patch: Partial<Mapping>) => setPlaced(placed.map((x, j) => (j === i ? { ...x, ...patch } : x)));
            const num = (k: "page" | "x" | "y" | "size", label: string, offset = 0) => (
              <div className="space-y-0.5">
                <Label className="text-xs">{label}</Label>
                <Input type="number" className="h-8" value={(p[k] ?? 0) + offset} onChange={(e) => set({ [k]: Number(e.target.value) - offset } as any)} />
              </div>
            );
            return (
              <div key={i} className="grid grid-cols-[60px_70px_70px_60px_1fr_auto] gap-2 items-end" data-testid={`placement-${i}`}>
                {num("page", "Page", 1)}{num("x", "X")}{num("y", "Y")}{num("size", "Size")}
                <SourceSelect sources={sources} value={p.source} onChange={(v) => set({ source: v })} testId={`select-placement-${i}`} />
                <Button size="icon" variant="ghost" onClick={() => setPlaced(placed.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
              </div>
            );
          })}
        </section>

        <section className="space-y-2">
          <h3 className="font-medium text-sm">Offer for</h3>
          <p className="text-xs text-muted-foreground">Leave all unticked to offer it for every program.</p>
          <div className="flex flex-wrap gap-3">
            {packages.map((p) => (
              <label key={p.id} className="flex items-center gap-1.5 text-sm">
                <input type="checkbox" checked={pkgIds.includes(p.id)} onChange={(e) => setPkgIds(e.target.checked ? [...pkgIds, p.id] : pkgIds.filter((x) => x !== p.id))} />
                {p.name}
              </label>
            ))}
          </div>
        </section>

        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-sm mr-auto">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} data-testid="checkbox-form-active" /> Show on student profiles
          </label>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !name.trim()} data-testid="button-save-form">Save form</Button>
        </div>
      </CardContent>
    </Card>
  );
}
