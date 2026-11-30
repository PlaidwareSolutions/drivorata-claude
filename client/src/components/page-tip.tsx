// HLP-1: a one-line tip above an office page, from the hub menu
// (office-nav.ts). Dismissed tips stay hidden in this browser.
import { useEffect, useState } from "react";
import { Link, useLocation } from "wouter";
import { Lightbulb, X } from "lucide-react";
import { findHubPage } from "@/lib/office-nav";
import { articlesForPage } from "@/lib/help-articles";
import { ExplainedText } from "@/components/term";

const KEY = "drivorata:tips-dismissed";

function readDismissed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(KEY) ?? "[]")); } catch { return new Set(); }
}

export function PageTip() {
  const [location] = useLocation();
  const page = findHubPage(location)?.page;
  const [dismissed, setDismissed] = useState<Set<string>>(() => readDismissed());
  useEffect(() => setDismissed(readDismissed()), [location]);
  // G4: tips belong to the hub page itself, not to the detail pages under it.
  const here = location.split("?")[0].replace(/\/+$/, "") || "/admin";
  if (!page?.tip || dismissed.has(page.url) || here !== page.url) return null;
  // HELP-2: the page's first how-to article.
  const how = articlesForPage(page.url)[0];
  const hide = () => {
    const next = new Set(dismissed).add(page.url);
    setDismissed(next);
    try { localStorage.setItem(KEY, JSON.stringify(Array.from(next))); } catch { /* storage blocked */ }
  };
  return (
    <div className="mx-4 sm:mx-6 mt-3 flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground" role="note" data-testid="page-tip">
      <Lightbulb className="h-4 w-4 mt-0.5 shrink-0" />
      <p className="flex-1">
        <ExplainedText text={page.tip} />
        {how && <> <Link href={`/admin/guide/${how.slug}`} className="underline whitespace-nowrap hover:text-foreground" data-testid="link-tip-howto">How to: {how.title}</Link></>}
      </p>
      <button type="button" onClick={hide} aria-label="Hide this tip" className="shrink-0 hover:text-foreground" data-testid="button-hide-tip">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
