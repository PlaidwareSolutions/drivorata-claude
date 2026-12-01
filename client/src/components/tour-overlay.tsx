// B3: plays a guided tour over the real screen. Start one with startTour(key)
// from anywhere, or open a page with ?tour=<key>.
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useLocation } from "wouter";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tourByKey, type Tour } from "@/lib/tours";

const EVENT = "drivorata:tour";

export function startTour(key: string) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: key }));
}

function findTarget(selectors: string[]): HTMLElement | null {
  for (const sel of selectors) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}

export function TourOverlay() {
  const [location, navigate] = useLocation();
  const [tour, setTour] = useState<Tour | null>(null);
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [searched, setSearched] = useState(false);

  const begin = useCallback((key: string) => {
    const t = tourByKey(key);
    if (!t) return;
    setTour(t); setI(0); setRect(null); setSearched(false);
    const here = window.location.pathname + window.location.search;
    if (here !== t.page && window.location.pathname !== t.page.split("?")[0]) navigate(t.page);
  }, [navigate]);

  useEffect(() => {
    const on = (e: Event) => begin((e as CustomEvent<string>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [begin]);

  // ?tour=<key> starts a tour (from a help article's "Show me").
  useEffect(() => {
    const key = new URLSearchParams(window.location.search).get("tour");
    if (!key) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("tour");
    window.history.replaceState(null, "", url.pathname + url.search);
    begin(key);
  }, [location, begin]);

  // Find the step's target, waiting up to 3 seconds for the page to load.
  useLayoutEffect(() => {
    if (!tour) return;
    let cancelled = false;
    setSearched(false);
    setRect(null);
    const step = tour.steps[i];
    const started = Date.now();
    const tick = () => {
      if (cancelled) return;
      const el = findTarget(step.target);
      if (el) {
        el.scrollIntoView({ block: "center", inline: "nearest" });
        requestAnimationFrame(() => { if (!cancelled) { setRect(el.getBoundingClientRect()); setSearched(true); } });
        return;
      }
      // The first step waits for the page to load; later steps are on a loaded page.
      if (Date.now() - started > (i === 0 ? 3000 : 600)) { setRect(null); setSearched(true); return; }
      setTimeout(tick, 150);
    };
    tick();
    const remeasure = () => { const el = findTarget(step.target); setRect(el ? el.getBoundingClientRect() : null); };
    window.addEventListener("resize", remeasure);
    window.addEventListener("scroll", remeasure, true);
    return () => { cancelled = true; window.removeEventListener("resize", remeasure); window.removeEventListener("scroll", remeasure, true); };
  }, [tour, i, location]);

  useEffect(() => {
    if (!tour) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTour(null);
      if (e.key === "ArrowRight") setI((n) => Math.min(n + 1, tour.steps.length - 1));
      if (e.key === "ArrowLeft") setI((n) => Math.max(n - 1, 0));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [tour]);

  if (!tour || (!searched && i === 0)) return null;
  const step = tour.steps[i];
  const last = i === tour.steps.length - 1;
  const pad = 6;
  const vw = window.innerWidth, vh = window.innerHeight;
  const phone = vw < 640;
  // The card sits below the highlight, or above it when there's no room; on a phone it docks at the bottom.
  const cardW = Math.min(340, vw - 32);
  let cardStyle: React.CSSProperties;
  if (phone || !rect) {
    cardStyle = phone ? { left: 16, right: 16, bottom: 16 } : { left: (vw - cardW) / 2, top: vh / 3, width: cardW };
  } else {
    const below = rect.bottom + pad + 12;
    const top = below + 180 < vh ? below : Math.max(16, rect.top - pad - 12 - 180);
    cardStyle = { top, left: Math.min(Math.max(16, rect.left), vw - cardW - 16), width: cardW };
  }
  return (
    <div className="fixed inset-0 z-[100]" role="dialog" aria-modal="true" aria-label={tour.title} data-testid="tour-overlay">
      {rect ? (
        <div
          className="absolute rounded-md ring-2 ring-primary transition-all duration-200 pointer-events-none"
          style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, boxShadow: "0 0 0 9999px rgba(0,0,0,0.55)" }}
          data-testid="tour-highlight"
        />
      ) : (
        <div className="absolute inset-0 bg-black/55" />
      )}
      <div className="absolute rounded-lg border bg-background p-4 shadow-xl space-y-2" style={cardStyle} data-testid="tour-card">
        <div className="flex items-start justify-between gap-2">
          <p className="text-xs text-muted-foreground">{tour.title} · {i + 1} of {tour.steps.length}</p>
          <button type="button" onClick={() => setTour(null)} aria-label="Close the tour" className="text-muted-foreground hover:text-foreground" data-testid="button-tour-close"><X className="h-4 w-4" /></button>
        </div>
        <p className="font-semibold">{step.title}</p>
        <p className="text-sm text-muted-foreground">{step.text}</p>
        <div className="flex justify-between gap-2 pt-1">
          <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => setI(i - 1)} data-testid="button-tour-back">Back</Button>
          <Button size="sm" onClick={() => (last ? setTour(null) : setI(i + 1))} data-testid="button-tour-next">{last ? "Done" : "Next"}</Button>
        </div>
      </div>
    </div>
  );
}
