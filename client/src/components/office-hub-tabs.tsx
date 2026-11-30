import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { cn } from "@/lib/utils";
import { findHubPage, type Hub } from "@/lib/office-nav";

/** NAV-1: the tabs of the current office hub, shown above the page. */
export function OfficeHubTabs({ websiteEnabled }: { websiteEnabled: boolean }) {
  const [location] = useLocation();
  const found = findHubPage(location);
  if (!found || found.hub.pages.length < 2) return null;
  if (found.hub.websiteOnly && !websiteEnabled) return null;
  return <HubTabBar hub={found.hub} activeUrl={found.page.url} />;
}

function HubTabBar({ hub, activeUrl }: { hub: Hub; activeUrl: string }) {
  // G5: on a phone the row can be wider than the screen. Fade the edge that
  // has more tabs behind it, and keep the current tab scrolled into view.
  const ref = useRef<HTMLElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setMore({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
    el.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest", inline: "center" });
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => { el.removeEventListener("scroll", update); window.removeEventListener("resize", update); };
  }, [activeUrl]);
  const fade = more.left && more.right
    ? "[mask-image:linear-gradient(to_right,transparent,black_2rem,black_calc(100%-2rem),transparent)]"
    : more.right ? "[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)]"
    : more.left ? "[mask-image:linear-gradient(to_right,transparent,black_2rem)]" : "";
  return (
    <nav
      ref={ref}
      className={cn("flex items-center gap-1 px-4 sm:px-6 pt-3 border-b overflow-x-auto", fade)}
      data-more-right={more.right || undefined}
      aria-label={`${hub.title} sections`}
      data-testid={`hub-tabs-${hub.key}`}
    >
      {hub.pages.map((p) => {
        const active = p.url === activeUrl;
        return (
          <Link
            key={p.url}
            href={p.url}
            aria-current={active ? "page" : undefined}
            className={cn(
              "whitespace-nowrap px-3 py-2 text-sm font-medium border-b-2 -mb-px transition-colors",
              active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
            data-testid={`hub-tab-${p.url.replace(/^\/admin\/?/, "") || "today"}`}
          >
            {p.title}
          </Link>
        );
      })}
    </nav>
  );
}
