// HELP-2: every office page with a tip has a how-to article, and every
// article points at pages that exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { OFFICE_HUBS } from "../../client/src/lib/office-nav";
import { HELP_ARTICLES, articlesForPage, searchArticles } from "../../client/src/lib/help-articles";

const officePages = OFFICE_HUBS.flatMap((h) => h.pages);
const knownUrls = new Set([...officePages.map((p) => p.url), ...officePages.flatMap((p) => p.also ?? []), "/admin/my-day"]);

test("slugs are unique and every article has steps", () => {
  const slugs = HELP_ARTICLES.map((a) => a.slug);
  assert.equal(new Set(slugs).size, slugs.length);
  for (const a of HELP_ARTICLES) {
    assert.ok(a.steps.length > 0, a.slug);
    assert.match(a.slug, /^[a-z0-9-]+$/);
  }
});

test("every article links to pages that exist", () => {
  for (const a of HELP_ARTICLES) for (const url of a.pages) assert.ok(knownUrls.has(url), `${a.slug} → ${url}`);
});

test("every office page with a tip has a how-to article", () => {
  const missing = officePages.filter((p) => p.tip && articlesForPage(p.url).length === 0).map((p) => p.url);
  assert.deepEqual(missing, []);
});

test("instructors have their own articles", () => {
  assert.ok(articlesForPage("/admin/my-day", true).length > 0);
  assert.ok(articlesForPage("/admin/instructor-availability", true).length > 0);
});

test("search finds by any word in the steps", () => {
  assert.ok(searchArticles("permit").some((a) => a.slug === "check-permit"));
  assert.ok(searchArticles("drag student").some((a) => a.slug === "book-by-dragging"));
  assert.equal(searchArticles("zzzz").length, 0);
});
