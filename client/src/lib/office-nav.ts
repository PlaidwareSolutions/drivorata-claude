// NAV-1: the office menu. Seven hubs (plus Help in the footer); every office
// page lives in exactly one hub and shows its hub's tabs. Kept free of React
// and icons so the server tests can check it.

export type HubKey = "today" | "schedule" | "students" | "programs" | "money" | "website" | "settings";

export interface HubPage {
  title: string;
  url: string;
  /** Other paths that belong to this tab (detail pages), matched as prefixes. */
  also?: string[];
  /** HLP-1: a one-line tip shown above the page until dismissed. */
  tip?: string;
  /** A6: hidden from the menu while the school is in Simple mode (still reachable by link). */
  advanced?: boolean;
}

export interface Hub {
  key: HubKey;
  title: string;
  /** Only for schools with a storefront. */
  websiteOnly?: boolean;
  pages: HubPage[];
}

export const OFFICE_HUBS: Hub[] = [
  { key: "today", title: "Today", pages: [{ title: "Today", url: "/admin", tip: "Today lists what needs the office: enrollments to approve, cash to collect, no-show fees, students ready for a road test and students who need a lesson." }] },
  {
    key: "schedule",
    title: "Schedule",
    pages: [
      { title: "Lessons", url: "/admin/driving", tip: "Driving lessons by instructor and day. Drag a lesson to move it." },
      { title: "Classes", url: "/admin/calendar", tip: "Classroom sessions. A class group is one dated run of a program, such as the June evening class; add its classes from the Class groups tab." },
      // SCH-6: "Students can book" (open slots) is a tab inside Availability.
      { title: "Availability", url: "/admin/instructor-availability", also: ["/admin/slots"], tip: "Set each instructor's working hours here. The Students can book tab shows the open lesson times students see on your website." },
    ],
  },
  {
    key: "students",
    title: "Students",
    pages: [
      { title: "Students", url: "/admin/students", also: ["/admin/students/"], tip: "One row per student. Filter by step, balance or road test ready, and open a student to see their journey, lessons, payments and parents." },
      { title: "Enrollments", url: "/admin/enrollments", tip: "Every program purchase, grouped by stage. Open one to see its payments, hours and refund options." },
      { title: "Forms", url: "/admin/forms", advanced: true, tip: "Documents your students need, such as consent and permit forms. Upload them once here." },
    ],
  },
  {
    key: "programs",
    title: "Programs",
    pages: [
      // PRG-1: online courses are a program type inside Programs.
      { title: "Programs", url: "/admin/packages", also: ["/admin/packages/", "/admin/sessions/", "/admin/online-courses"], tip: "What students can buy. Classes and lessons programs have class groups; online courses are sold for a partner site." },
      { title: "Promotions", url: "/admin/promotions", advanced: true, tip: "Discount codes for checkout. Limit a code to some programs or to a number of uses." },
    ],
  },
  {
    key: "money",
    title: "Money",
    pages: [
      { title: "Payments", url: "/admin/payments", tip: "Every payment attempt with who paid and for what. Search by reference to match a bank or card line." },
      { title: "Balances owed", url: "/admin/money/balances", tip: "Students who still owe part of a program price or a fee. Open a student to take the payment." },
      { title: "Revenue", url: "/admin/money/revenue", tip: "Money collected, by location and program. Pick a location in the header to see just that location." },
    ],
  },
  {
    key: "website",
    title: "Website",
    websiteOnly: true,
    pages: [
      // ST4: the website's contact form inbox has a home in the menu.
      { title: "Messages", url: "/admin/messages", also: ["/admin/messages/"] },
      { title: "Announcements", url: "/admin/announcement" },
      { title: "Testimonials", url: "/admin/testimonials" },
      { title: "FAQs", url: "/admin/faqs" },
    ],
  },
  {
    key: "settings",
    title: "Settings",
    pages: [
      { title: "School", url: "/admin/settings", tip: "School details and rules. Scheduling rules, journey steps, fees and emails each have their own tab." },
      { title: "Locations", url: "/admin/locations" },
      { title: "Team", url: "/admin/members" },
      { title: "Vehicles", url: "/admin/vehicles" },
      { title: "Payment providers", url: "/admin/payment-settings" },
    ],
  },
];

/** A6: Simple mode hides the advanced pages; a hub keeps at least its first page. */
export function visibleHubs(websiteEnabled: boolean, simple = false): Hub[] {
  return OFFICE_HUBS
    .filter((h) => !h.websiteOnly || websiteEnabled)
    .map((h) => (simple ? { ...h, pages: visiblePages(h, true) } : h));
}

export function visiblePages(hub: Hub, simple: boolean): HubPage[] {
  return simple ? hub.pages.filter((p) => !p.advanced) : hub.pages;
}

/** A6: Settings tabs hidden in Simple mode. */
export const ADVANCED_SETTINGS_TABS = ["domain", "theme"] as const;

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
