// I4: the instructor app's phone navigation. A bottom tab bar (thumb reach)
// below md; on wider screens the pages keep their inline tabs.
import { useLocation } from "wouter";
import { CalendarClock, CalendarDays, Users } from "lucide-react";
import { cn } from "@/lib/utils";

export type InstructorTab = "day" | "availability" | "students";

const ITEMS: { key: InstructorTab; label: string; href: string; Icon: typeof CalendarDays }[] = [
  { key: "day", label: "My day", href: "/admin/my-day", Icon: CalendarDays },
  { key: "availability", label: "Availability", href: "/admin/instructor-availability", Icon: CalendarClock },
  { key: "students", label: "Students", href: "/admin/my-day?tab=students", Icon: Users },
];

export function InstructorTabBar({ active, onSelect }: { active: InstructorTab; onSelect?: (t: InstructorTab) => boolean | void }) {
  const [, setLocation] = useLocation();
  return (
    <nav
      className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-3 border-t bg-background/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
      aria-label="Instructor"
      data-testid="nav-instructor-bottom"
    >
      {ITEMS.map(({ key, label, href, Icon }) => (
        <button
          key={key}
          type="button"
          aria-current={active === key ? "page" : undefined}
          className={cn(
            "flex h-14 flex-col items-center justify-center gap-0.5 text-xs font-medium",
            active === key ? "text-primary" : "text-muted-foreground",
          )}
          onClick={() => {
            // onSelect returns true when the page handled the switch itself.
            if (onSelect?.(key)) return;
            setLocation(href);
          }}
          data-testid={`nav-instructor-${key}`}
        >
          <Icon className="h-5 w-5" />
          {label}
        </button>
      ))}
    </nav>
  );
}
