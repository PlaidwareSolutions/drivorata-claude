// NAV-1: the office menu. Seven hubs (plus Help in the footer); every office
// page lives in exactly one hub and shows its hub's tabs. Kept free of React
// and icons so the server tests can check it.

export type HubKey = "today" | "schedule" | "students" | "programs" | "money" | "website" | "settings";

export interface HubPage {
  title: string;
  url: string;
  /** Other paths that belong to this tab (detail pages), matched as prefixes. */
  also?: string[];
}

export interface Hub {
  key: HubKey;
  title: string;
  /** Only for schools with a storefront. */
  websiteOnly?: boolean;
  pages: HubPage[];
}

export const OFFICE_HUBS: Hub[] = [
  { key: "today", title: "Today", pages: [{ title: "Today", url: "/admin" }] },
  {
    key: "schedule",
    title: "Schedule",
    pages: [
      { title: "Lessons", url: "/admin/driving" },
      { title: "Classes", url: "/admin/calendar" },
      // SCH-6: "Students can book" (open slots) is a tab inside Availability.
      { title: "Availability", url: "/admin/instructor-availability", also: ["/admin/slots"] },
    ],
  },
  {
    key: "students",
    title: "Students",
    pages: [
      { title: "Students", url: "/admin/students", also: ["/admin/students/"] },
      { title: "Enrollments", url: "/admin/enrollments" },
      { title: "Forms", url: "/admin/forms" },
    ],
  },
  {
    key: "programs",
    title: "Programs",
    pages: [
      // PRG-1: online courses are a program type inside Programs.
      { title: "Programs", url: "/admin/packages", also: ["/admin/packages/", "/admin/sessions/", "/admin/online-courses"] },
      { title: "Promotions", url: "/admin/promotions" },
    ],
  },
  {
    key: "money",
    title: "Money",
    pages: [
      { title: "Payments", url: "/admin/payments" },
      { title: "Balances owed", url: "/admin/money/balances" },
      { title: "Revenue", url: "/admin/money/revenue" },
    ],
  },
  {
    key: "website",
    title: "Website",
    websiteOnly: true,
    pages: [
      { title: "Announcements", url: "/admin/announcement" },
      { title: "Testimonials", url: "/admin/testimonials" },
      { title: "FAQs", url: "/admin/faqs" },
    ],
  },
  {
    key: "settings",
    title: "Settings",
    pages: [
      { title: "School", url: "/admin/settings" },
      { title: "Locations", url: "/admin/locations" },
      { title: "Team", url: "/admin/members" },
      { title: "Vehicles", url: "/admin/vehicles" },
      { title: "Payment providers", url: "/admin/payment-settings" },
    ],
  },
];

export function visibleHubs(websiteEnabled: boolean): Hub[] {
  return OFFICE_HUBS.filter((h) => !h.websiteOnly || websiteEnabled);
}

function pageMatches(page: HubPage, path: string): boolean {
  return path === page.url || (page.also ?? []).some((p) => path.startsWith(p));
}

/** The hub and tab for a path, or null for pages outside the menu (Help, Messages, My profile). */
export function findHubPage(path: string): { hub: Hub; page: HubPage } | null {
  const clean = path.split("?")[0].replace(/\/+$/, "") || "/admin";
  for (const hub of OFFICE_HUBS) {
    for (const page of hub.pages) if (pageMatches(page, clean)) return { hub, page };
  }
  return null;
}
