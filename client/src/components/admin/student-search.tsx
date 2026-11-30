// STU-1: global student search in the admin header. Type a name, email,
// phone or parent name, then pick a result to open the profile. Press "/"
// anywhere to jump to the box.
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Search, User } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { useTenant } from "@/lib/tenant-context";
import { useLocationFilter } from "@/lib/location-filter-context";

interface StudentSearchResult {
  key: string;
  name: string;
  email: string;
  phone: string | null;
  parentName: string | null;
  hasAccount: boolean;
  locationIds: number[];
  enrollmentCount: number;
  studentId?: number | null;
  latestStatus: string;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function StudentSearch({ tenantId, locationNames }: { tenantId: number; locationNames: Map<number, string> }) {
  const [, navigate] = useLocation();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const q = useDebounced(text.trim(), 200);

  const { data, isFetching } = useQuery<{ results: StudentSearchResult[] }>({
    queryKey: ["/api/tenants", tenantId, "students", "search", q],
    queryFn: async () => {
      const res = await fetch(`/api/tenants/${tenantId}/students/search?q=${encodeURIComponent(q)}`, { credentials: "include" });
      if (!res.ok) throw new Error("Search failed");
      return res.json();
    },
    enabled: q.length >= 2,
    staleTime: 30_000,
  });
  const results = q.length >= 2 ? data?.results ?? [] : [];

  useEffect(() => setActive(0), [q]);

  // "/" focuses the search box unless the user is typing somewhere else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const go = (r: StudentSearchResult) => {
    setOpen(false);
    setText("");
    inputRef.current?.blur();
    // MOD-1: open by the student record when there is one.
    navigate(`/admin/students/${encodeURIComponent(r.studentId ? `student:${r.studentId}` : r.key)}`);
  };

  return (
    <div ref={boxRef} className="relative w-full max-w-xs" data-testid="student-search">
      <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
      <Input
        ref={inputRef}
        value={text}
        onChange={(e) => { setText(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") { setOpen(false); inputRef.current?.blur(); }
          if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => Math.min(i + 1, results.length - 1)); }
          if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
          if (e.key === "Enter" && results[active]) { e.preventDefault(); go(results[active]); }
        }}
        placeholder="Search students  /"
        className="h-8 pl-8 text-sm"
        aria-label="Search students"
        data-testid="input-student-search"
      />
      {open && q.length >= 2 && (
        <div
          className="absolute left-0 right-0 sm:right-auto sm:w-96 top-full mt-1 z-50 rounded-md border bg-popover text-popover-foreground shadow-md max-h-96 overflow-y-auto"
          role="listbox"
          data-testid="list-student-search"
        >
          {results.length === 0 ? (
            <p className="px-3 py-3 text-sm text-muted-foreground">{isFetching ? "Searching…" : "No students found."}</p>
          ) : (
            results.map((r, i) => (
              <button
                key={r.key}
                type="button"
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => go(r)}
                className={`w-full text-left px-3 py-2 flex items-start gap-2 ${i === active ? "bg-accent" : ""}`}
                data-testid={`result-student-${i}`}
              >
                <User className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium flex items-center gap-2 flex-wrap">
                    {r.name}
                    {!r.hasAccount && <Badge variant="outline" className="text-[10px] px-1 py-0">Guest</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground truncate">
                    {[r.email, r.phone, r.parentName ? `Parent: ${r.parentName}` : null].filter(Boolean).join(" · ")}
                  </div>
                  {r.locationIds.length > 0 && (
                    <div className="text-xs text-muted-foreground truncate">
                      {r.locationIds.map((id) => locationNames.get(id)).filter(Boolean).join(", ")}
                    </div>
                  )}
                </div>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/** The header box: shown to admins and office managers only. */
export function HeaderStudentSearch() {
  const { currentTenant, hasAnyRole } = useTenant();
  const { locations } = useLocationFilter();
  const tenantId = currentTenant?.tenant.id;
  if (!tenantId || !hasAnyRole("tenant_admin", "office_manager", "platform_admin")) return null;
  return <StudentSearch tenantId={tenantId} locationNames={new Map(locations.map((l) => [l.id, l.name]))} />;
}
