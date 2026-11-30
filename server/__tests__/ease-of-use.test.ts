// A4 + A6: plain words, tap-to-explain glossary and Simple mode.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OFFICE_HUBS, visibleHubs, ADVANCED_SETTINGS_TABS } from "../../client/src/lib/office-nav";
import { GLOSSARY, lookupTerm, splitTerms } from "../../client/src/lib/glossary";
import { plainToastText } from "../../client/src/lib/plain-error";

test("A6: Simple mode hides Promotions and Forms, keeps every hub", () => {
  const full = visibleHubs(true, false).flatMap((h) => h.pages.map((p) => p.title));
  const simple = visibleHubs(true, true);
  const titles = simple.flatMap((h) => h.pages.map((p) => p.title));
  assert.ok(full.includes("Promotions") && full.includes("Forms"));
  assert.ok(!titles.includes("Promotions") && !titles.includes("Forms"));
  assert.equal(simple.length, 7);
  for (const h of simple) assert.ok(h.pages.length > 0, h.key);
  assert.deepEqual([...ADVANCED_SETTINGS_TABS], ["domain", "theme"]);
  // The full menu is untouched.
  assert.equal(visibleHubs(true).flatMap((h) => h.pages).length, OFFICE_HUBS.flatMap((h) => h.pages).length);
});

test("A4: every glossary word has a one-sentence meaning and no duplicates", () => {
  const words = GLOSSARY.flatMap((g) => [g.term, ...(g.also ?? [])].map((w) => w.toLowerCase()));
  assert.equal(new Set(words).size, words.length);
  for (const g of GLOSSARY) {
    assert.ok(g.meaning.length > 20 && g.meaning.length < 200, g.term);
    assert.match(g.meaning, /\.$/);
  }
  assert.equal(lookupTerm("class groups")?.term, "Class group");
});

test("A4: tips explain the longest word, once", () => {
  const parts = splitTerms("A class group is one dated run of a program; add its classes from the Class groups tab.");
  const terms = parts.filter((p) => typeof p !== "string").map((p) => (p as any).term.term);
  assert.deepEqual(terms, ["Class group", "Program", "Class"]);
  assert.equal(parts.map((p) => (typeof p === "string" ? p : p.text)).join(""), "A class group is one dated run of a program; add its classes from the Class groups tab.");
});

test("A4: every page tip still reads the same after splitting", () => {
  for (const p of OFFICE_HUBS.flatMap((h) => h.pages)) {
    if (!p.tip) continue;
    assert.equal(splitTerms(p.tip).map((x) => (typeof x === "string" ? x : x.text)).join(""), p.tip);
  }
});

test("A4: raw server errors become plain sentences in toasts", () => {
  assert.equal(plainToastText('400: {"message":"Pick a time inside the instructor\'s hours."}'), "Pick a time inside the instructor's hours.");
  assert.equal(plainToastText("500: <html>oops</html>"), "Something went wrong. Please try again.");
  assert.equal(plainToastText('403: {"error":"x"}'), "You don't have access to do that. Try signing in again.");
  assert.equal(plainToastText("409: That time is taken"), "That time is taken");
  assert.equal(plainToastText("Saved"), "Saved");
  assert.equal(plainToastText(undefined), undefined);
});

test("A3: every empty page's how-to article exists", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { articleBySlug } = await import("../../client/src/lib/help-articles");
  const root = path.resolve(import.meta.dirname, "../../client/src");
  const files = ["pages/admin/packages.tsx", "components/admin/cohorts-manager.tsx", "pages/admin/schedule.tsx", "pages/admin/availability.tsx",
    "pages/admin/locations.tsx", "pages/admin/vehicles.tsx", "pages/admin/members.tsx", "pages/admin/students.tsx", "pages/admin/forms.tsx"];
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    const slugs = Array.from(src.matchAll(/<EmptyState[\s\S]*?article="([a-z-]+)"/g)).map((m) => m[1]);
    assert.ok(slugs.length > 0, `${f} has a teaching empty state`);
    for (const s of slugs) assert.ok(articleBySlug(s), `${f}: article ${s}`);
  }
});
