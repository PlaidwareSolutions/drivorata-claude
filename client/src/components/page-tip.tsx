// HLP-1: a one-line tip above an office page, from the hub menu
// (office-nav.ts). Dismissed tips stay hidden in this browser.
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { Lightbulb, X } from "lucide-react";
import { findHubPage } from "@/lib/office-nav";

const KEY = "drivorata:tips-dismissed";

function readDismissed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) ?? "[]")); } catch { return new Set(); }
}

export function PageTip() {
  const [location] = useLocation();
  const page = findHubPage(location)?.page;
  const [dismissed, setDismissed] = useState<Set<string>>(() => readDismissed());
  useEffect(() => setDismissed(readDismissed()), [location]);
  if (!page?.tip || dismissed.has(page.url)) return null;
  const hide = () => {
    const next = new Set(dismissed).add(page.url);
    setDismissed(next);
    try { localStorage.setItem(KEY, JSON.stringify(Array.from(next))); } catch { /* storage blocked */ }
  };
  return (
    <div className="mx-6 mt-3 flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground" role="note" data-testid="page-tip">
      <Lightbulb className="h-4 w-4 mt-0.5 shrink-0" />
      <p className="flex-1">{page.tip}</p>
      <button type="button" onClick={hide} aria-label="Hide this tip" className="shrink-0 hover:text-foreground" data-testid="button-hide-tip">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
