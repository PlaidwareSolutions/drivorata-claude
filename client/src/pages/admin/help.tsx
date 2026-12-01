// HLP-1: the short help page that replaces the long School Admin Guide.
// The menu explains itself: each hub lists its tabs with the same one-line
// tip shown above each page (office-nav.ts), so help and pages never drift.

import { useState } from "react";
import { Link } from "wouter";
import { Input } from "@/components/ui/input";
import { searchArticles, type HelpArticle } from "@/lib/help-articles";
import { ExternalLink, FileText, GraduationCap, MessageSquare } from "lucide-react";
import { useTenant } from "@/lib/tenant-context";
import { visibleHubs } from "@/lib/office-nav";
import { GLOSSARY } from "@/lib/glossary";
import { ExplainedText } from "@/components/term";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const HUB_INTRO: Record<string, string> = {
  today: "Start here each morning. It also shows the setup checklist until your school is ready to take students.",
  schedule: "Lessons, classes and when instructors work.",
  students: "Everyone who has enrolled, what step they are on, and their paperwork.",
  programs: "What students can buy, and discount codes.",
  money: "Payments, who still owes money, and revenue.",
  website: "What your public website shows.",
  settings: "Your school, locations, team, vehicles and how you take payments.",
};


export default function HelpPage() {
  const { currentTenant, hasAnyRole } = useTenant();
  const isOffice = hasAnyRole("platform_admin", "tenant_admin", "office_manager");
  const isInstructor = !isOffice && hasAnyRole("instructor");
  const hubs = visibleHubs(currentTenant?.tenant.websiteEnabled !== false, !!currentTenant?.tenant.simpleMode);
  const [q, setQ] = useState("");
  // HELP-2: how-to articles; office staff see the office ones, instructors theirs.
  const mine = (a: HelpArticle) => (isOffice ? a.hub !== "instructor" : a.hub === "instructor");
  const found = searchArticles(q).filter(mine);
  const hubTitle = (k: string) => (k === "instructor" ? "Instructors" : hubs.find((h) => h.key === k)?.title ?? k);
  const groups = Array.from(new Set(found.map((a) => a.hub))).map((k) => ({ key: k, title: hubTitle(k), items: found.filter((a) => a.hub === k) }));

  return (
    <div className="p-4 sm:p-6 max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold" data-testid="text-help-title">Help</h1>
        <p className="text-muted-foreground mt-1">
          {isOffice ? "Step-by-step how-tos, what each page is for, and the words we use. Each page's tip links to its how-to." : "Step-by-step how-tos, what each page is for, and the words we use."}
        </p>
      </div>

      <section className="space-y-3" data-testid="section-help-articles">
        <h2 className="text-lg font-semibold">How to</h2>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search help, for example: permit, cash, drag" data-testid="input-help-search" />
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing matches. Try another word, or ask us below.</p>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {groups.map((g) => (
              <Card key={g.key}>
                <CardHeader className="pb-2"><CardTitle className="text-base">{g.title}</CardTitle></CardHeader>
                <CardContent className="space-y-1.5 text-sm">
                  {g.items.map((a) => (
                    <p key={a.slug}><Link href={`/admin/guide/${a.slug}`} className="font-medium underline" data-testid={`link-article-${a.slug}`}>{a.title}</Link></p>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      {isInstructor && (
        <Card data-testid="card-help-instructor">
          <CardHeader className="pb-2"><CardTitle className="text-base">For instructors</CardTitle></CardHeader>
          <CardContent className="text-sm space-y-2">
            <p><Link href="/admin/my-day" className="font-medium underline">My day</Link>: your lessons today and the next 7 days. After a lesson, mark Attended or No-show and write a short note on what to work on next.</p>
            <p><Link href="/admin/instructor-availability" className="font-medium underline">My availability</Link>: the hours you can teach. Open lesson times come from these hours.</p>
            <p><Link href="/admin/my-day?tab=students" className="font-medium underline">My students</Link>: who you taught recently or will teach soon, with hours left and your last note.</p>
          </CardContent>
        </Card>
      )}

      {isOffice && (
        <section className="space-y-3" data-testid="section-help-menu">
          <h2 className="text-lg font-semibold">Your menu</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {hubs.map((h) => (
              <Card key={h.key} data-testid={`card-help-${h.key}`}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">{h.title}</CardTitle>
                  <p className="text-sm text-muted-foreground">{HUB_INTRO[h.key]}</p>
                </CardHeader>
                <CardContent className="space-y-2 text-sm">
                  {h.pages.filter((p) => p.tip).map((p) => (
                    <p key={p.url}>
                      <Link href={p.url} className="font-medium underline">{p.title}</Link>
                      {": "}<ExplainedText text={p.tip!} />
                    </p>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold" id="words">Words we use</h2>
        <p className="text-sm text-muted-foreground">Words with a dotted underline anywhere in the office can be tapped for the same explanation.</p>
        <Card><CardContent className="p-4">
          <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-[10rem_1fr] text-sm">
            {GLOSSARY.map((g) => (
              <div key={g.term} className="contents">
                <dt className="font-medium" id={`word-${g.term.toLowerCase().replace(/\s+/g, "-")}`}>{g.term}</dt>
                <dd className="text-muted-foreground">{g.meaning}</dd>
              </div>
            ))}
          </dl>
        </CardContent></Card>
      </section>

      <section className="grid gap-3 sm:grid-cols-2">
        <Link href="/admin/learn" className="border rounded-md p-3 hover:bg-muted block" data-testid="link-help-learn">
          <div className="flex items-center gap-2 font-medium text-sm"><GraduationCap className="h-4 w-4" />Learn in short lessons</div>
          <p className="text-xs text-muted-foreground mt-1">Short courses for owners, office staff and instructors, with videos and a practice school to try things in.</p>
        </Link>
        <Link href="/admin/tickets" className="border rounded-md p-3 hover:bg-muted block" data-testid="link-help-feedback">
          <div className="flex items-center gap-2 font-medium text-sm"><MessageSquare className="h-4 w-4" />Ask us a question</div>
          <p className="text-xs text-muted-foreground mt-1">Send a question or report a problem to the Drivorata team.</p>
        </Link>
        {isOffice && (
          <div className="border rounded-md p-3" data-testid="card-help-developer">
            <div className="flex items-center gap-2 font-medium text-sm"><FileText className="h-4 w-4" />For your web developer</div>
            <p className="text-xs text-muted-foreground mt-1">
              The <a href="/api/headless-guide.md" target="_blank" rel="noopener noreferrer" className="underline" data-testid="link-dev-headless-guide">guide to building your own website<ExternalLink className="inline h-3 w-3 ml-0.5" /></a> on Drivorata,
              and the <a href="/api/docs" target="_blank" rel="noopener noreferrer" className="underline" data-testid="link-dev-swagger">API reference</a>.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
