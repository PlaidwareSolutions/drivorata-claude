// NAV-1: every page of the old 17-item office menu has a home in one of the
// seven hubs, reachable in two clicks (hub, then tab).
import { test } from "node:test";
import assert from "node:assert/strict";
import { OFFICE_HUBS, findHubPage, visibleHubs } from "../../client/src/lib/office-nav";

const OLD_MENU = [
  "/admin", "/admin/packages", "/admin/calendar", "/admin/driving", "/admin/online-courses",
  "/admin/enrollments", "/admin/payments", "/admin/forms", "/admin/instructor-availability", "/admin/vehicles",
  "/admin/members", "/admin/promotions", "/admin/announcement", "/admin/locations", "/admin/testimonials",
  "/admin/faqs", "/admin/settings",
];

test("seven hubs in the agreed order", () => {
  assert.deepEqual(OFFICE_HUBS.map((h) => h.title), ["Today", "Schedule", "Students", "Programs", "Money", "Website", "Settings"]);
});

test("every old menu page is a tab of exactly one hub", () => {
  for (const url of OLD_MENU) {
    if (url === "/admin/online-courses") continue; // PRG-1: a type inside Programs, below
    const homes = OFFICE_HUBS.filter((h) => h.pages.some((p) => p.url === url));
    assert.equal(homes.length, 1, url);
    assert.equal(findHubPage(url)?.page.url, url);
  }
  const all = OFFICE_HUBS.flatMap((h) => h.pages.map((p) => p.url));
  assert.equal(new Set(all).size, all.length, "no page in two hubs");
});

test("SCH-6: open slots live under Availability", () => {
  assert.equal(findHubPage("/admin/slots")?.page.url, "/admin/instructor-availability");
  assert.deepEqual(OFFICE_HUBS.find((h) => h.key === "schedule")?.pages.map((p) => p.title), ["Lessons", "Classes", "Availability"]);
});

test("MNY-1: the Money hub has payments, balances owed and revenue", () => {
  assert.deepEqual(OFFICE_HUBS.find((h) => h.key === "money")?.pages.map((p) => p.url), ["/admin/payments", "/admin/money/balances", "/admin/money/revenue"]);
});

test("PRG-1: online courses live inside Programs", () => {
  assert.equal(findHubPage("/admin/online-courses")?.page.url, "/admin/packages");
  assert.deepEqual(OFFICE_HUBS.find((h) => h.key === "programs")?.pages.map((p) => p.title), ["Programs", "Promotions"]);
});

test("HLP-1: every tab of the daily hubs carries a short tip", () => {
  for (const h of OFFICE_HUBS.filter((x) => ["today", "schedule", "students", "programs", "money"].includes(x.key))) {
    for (const p of h.pages) {
      assert.ok(p.tip && p.tip.length <= 200, `${p.url} has a tip under 200 characters`);
    }
  }
});

test("detail pages light up their hub", () => {
  assert.equal(findHubPage("/admin/students/student:12")?.page.url, "/admin/students");
  assert.equal(findHubPage("/admin/students")?.hub.pages[0].title, "Students", "the Students hub opens on the list");
  assert.equal(findHubPage("/admin/packages/4/cohorts/9")?.hub.key, "programs");
  assert.equal(findHubPage("/admin/enrollments?tab=x")?.hub.key, "students");
  assert.equal(findHubPage("/admin/")?.hub.key, "today");
  // ST4: the contact-form inbox is a Website tab.
  assert.equal(findHubPage("/admin/messages/3")?.hub.key, "website");
});

test("Website only for schools with a storefront", () => {
  assert.ok(visibleHubs(true).some((h) => h.key === "website"));
  assert.ok(!visibleHubs(false).some((h) => h.key === "website"));
  assert.equal(visibleHubs(false).length, 6);
});
