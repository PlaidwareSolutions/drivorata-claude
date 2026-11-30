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
  return (
    <nav
      className="flex items-center gap-1 px-6 pt-3 border-b overflow-x-auto"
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
