// B1: a "?" in the header opens help for the page you're on: its tip, a guided
// tour where there is one, its how-to articles, a search, and a way to ask us.
import { useState } from "react";
import { Link, useLocation } from "wouter";
import { BookOpen, GraduationCap, CircleHelp, MessageSquare, PlayCircle, Search, Lightbulb, Rocket } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ExplainedText } from "@/components/term";
import { isTipHidden, showTipAgain } from "@/components/page-tip";
import { startTour } from "@/components/tour-overlay";
import { WatchLink } from "@/components/video-clip";
import { findHubPage } from "@/lib/office-nav";
import { articlesForPage, searchArticles, type HelpArticle } from "@/lib/help-articles";
import { toursForPath } from "@/lib/tours";

export function HelpButton({ instructor }: { instructor: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setOpen(true)} aria-label="Help for this page" data-testid="button-help-panel">
            <CircleHelp className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom"><p>Help for this page</p></TooltipContent>
      </Tooltip>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto" data-testid="help-panel">
          {open && <HelpPanelBody instructor={instructor} close={() => setOpen(false)} />}
        </SheetContent>
      </Sheet>
    </>
  );
}

function HelpPanelBody({ instructor, close }: { instructor: boolean; close: () => void }) {
  const [location] = useLocation();
  const [q, setQ] = useState("");
  const found = findHubPage(location);
  const page = found?.page;
  const here = location.split("?")[0].replace(/\/+$/, "") || "/admin";
  const mine = (a: HelpArticle) => (instructor ? a.hub === "instructor" : a.hub !== "instructor");
  const articles = page ? articlesForPage(page.url).filter(mine) : instructor ? articlesForPage("/admin/my-day", true) : [];
  const tours = toursForPath(here, instructor);
  const results = q.trim() ? searchArticles(q).filter(mine).slice(0, 8) : [];
  const [tipBack, setTipBack] = useState(false);

  return (
    <div className="space-y-5">
      <SheetHeader className="text-left">
        <SheetTitle>Help{page ? `: ${page.title}` : ""}</SheetTitle>
        <SheetDescription>{page?.tip ? <ExplainedText text={page.tip} /> : "How-tos, a guided tour where there is one, and a way to ask us."}</SheetDescription>
      </SheetHeader>

      {page?.tip && page.url === here && isTipHidden(page.url) && !tipBack && (
        <Button variant="outline" size="sm" onClick={() => { showTipAgain(page.url); setTipBack(true); }} data-testid="button-show-tip-again">
          <Lightbulb className="h-4 w-4 mr-1" />Show this page's tip again
        </Button>
      )}

      {tours.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Show me</h3>
          {tours.map((t) => (
            <Button key={t.key} className="w-full justify-start" onClick={() => { close(); setTimeout(() => startTour(t.key), 250); }} data-testid={`button-start-tour-${t.key}`}>
              <PlayCircle className="h-4 w-4 mr-2" />{t.title}
            </Button>
          ))}
          <p className="text-xs text-muted-foreground">A short walk through this screen. Nothing is changed.</p>
        </section>
      )}

      {articles.length > 0 && (
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">How to</h3>
          <ul className="space-y-2">
            {articles.map((a) => (
              <li key={a.slug}>
                <Link href={`/admin/guide/${a.slug}`} onClick={close} className="font-medium text-sm underline inline-flex items-center gap-1" data-testid={`panel-article-${a.slug}`}>
                  <BookOpen className="h-3.5 w-3.5" />{a.title}
                </Link>
                <p className="text-xs text-muted-foreground">{a.summary}</p>
                <WatchLink slug={a.slug} title={a.title} className="text-xs underline inline-flex items-center gap-1" />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Search help</h3>
        <div className="relative">
          <Search className="h-4 w-4 absolute left-2.5 top-2.5 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" placeholder="For example: cash, permit, move a lesson" data-testid="input-panel-search" />
        </div>
        {q.trim() && (results.length ? (
          <ul className="space-y-1">
            {results.map((a) => <li key={a.slug}><Link href={`/admin/guide/${a.slug}`} onClick={close} className="text-sm underline">{a.title}</Link></li>)}
          </ul>
        ) : <p className="text-sm text-muted-foreground">Nothing matches. Try another word, or ask us below.</p>)}
      </section>

      <section className="space-y-2 border-t pt-4 text-sm">
        {!instructor && (
          <Link href="/admin/setup" onClick={close} className="flex items-center gap-2 underline" data-testid="panel-link-setup"><Rocket className="h-4 w-4" />Step-by-step school setup</Link>
        )}
        <Link href="/admin/learn" onClick={close} className="flex items-center gap-2 underline" data-testid="panel-link-learn"><GraduationCap className="h-4 w-4" />Learn in short lessons</Link>
        <Link href="/admin/guide#words" onClick={close} className="flex items-center gap-2 underline"><BookOpen className="h-4 w-4" />Words we use, and all help</Link>
        <Link href="/admin/tickets" onClick={close} className="flex items-center gap-2 underline" data-testid="panel-link-ask"><MessageSquare className="h-4 w-4" />Still stuck? Ask the Drivorata team</Link>
      </section>
    </div>
  );
}
