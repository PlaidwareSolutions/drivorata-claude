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

test("B3: every tour matches a how-to article and a page that exists", async () => {
  const { TOURS, toursForPath } = await import("../../client/src/lib/tours");
  const { articleBySlug } = await import("../../client/src/lib/help-articles");
  const known = new Set([...OFFICE_HUBS.flatMap((h) => h.pages.map((p) => p.url)), "/admin/my-day"]);
  assert.equal(TOURS.length, 4);
  for (const t of TOURS) {
    assert.ok(articleBySlug(t.key), `tour ${t.key} has an article`);
    assert.ok(known.has(t.page.split("?")[0]), `tour ${t.key} page ${t.page}`);
    assert.ok(t.steps.length >= 3);
    for (const s of t.steps) assert.ok(s.target.length > 0 && s.target.every((x) => x.startsWith("[data-testid")), `${t.key}: ${s.title}`);
  }
  assert.deepEqual(toursForPath("/admin/driving").map((t) => t.key), ["book-by-dragging"]);
  assert.deepEqual(toursForPath("/admin/my-day", true).map((t) => t.key), ["my-day"]);
});

test("B3: every tour target exists in the screen's source", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { TOURS } = await import("../../client/src/lib/tours");
  const root = path.resolve(import.meta.dirname, "../../client/src");
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith(".tsx") ? [path.join(d, e.name)] : []));
  const src = walk(root).filter((f) => !f.endsWith("tour-overlay.tsx")).map((f) => fs.readFileSync(f, "utf8")).join("\n");
  for (const t of TOURS) for (const s of t.steps) {
    const ok = s.target.some((sel) => {
      const m = /\[data-testid(\^?)="([^"]+)"\]/.exec(sel)!;
      const id = m[2];
      if (m[1]) return src.includes(`\`${id}\${`);
      if (src.includes(`"${id}"`)) return true;
      // Built from a prefix and a name, such as section-\${testId} with testId="approvals".
      return Array.from(id.matchAll(/-/g)).some((d) => src.includes(`\`${id.slice(0, d.index! + 1)}\${`) && src.includes(`"${id.slice(d.index! + 1)}"`));
    });
    assert.ok(ok, `${t.key}: ${s.target.join(", ")}`);
  }
});

test("C: every Learn lesson is a how-to article, and each course has one", async () => {
  const { COURSES, ALL_LESSON_KEYS, coursesFor } = await import("@shared/courses");
  const { articleBySlug } = await import("../../client/src/lib/help-articles");
  for (const c of COURSES) {
    assert.ok(c.lessons.length > 0, c.key);
    for (const l of c.lessons) assert.ok(articleBySlug(l), `${c.key}: lesson ${l}`);
    assert.ok(ALL_LESSON_KEYS.every((k) => k.length <= 64));
  }
  assert.equal(new Set(ALL_LESSON_KEYS).size, ALL_LESSON_KEYS.length, "no lesson in two courses");
  assert.deepEqual(coursesFor("instructor").map((c) => c.key), ["instructor"]);
});

test("B2: every clip belongs to a how-to article and embeds with captions on", async () => {
  const { VIDEOS, clipEmbedUrl } = await import("../../client/src/lib/videos");
  const { articleBySlug } = await import("../../client/src/lib/help-articles");
  for (const [slug, c] of Object.entries(VIDEOS)) {
    assert.ok(articleBySlug(slug), `clip ${slug} has an article`);
    assert.match(c.streamId, /^[0-9a-f]{32}$/);
    assert.match(clipEmbedUrl(c), /^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\/[0-9a-f]{32}\/iframe\?defaultTextTrack=en/);
  }
});
