// HELP-2: one how-to article, opened from a page tip or the Help page.
import { Link, useRoute } from "wouter";
import { ArrowLeft, PlayCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tourByKey } from "@/lib/tours";
import { VideoClip } from "@/components/video-clip";
import { Card, CardContent } from "@/components/ui/card";
import { HELP_ARTICLES, articleBySlug } from "@/lib/help-articles";

export default function HelpArticlePage() {
  const [, params] = useRoute("/admin/guide/:slug");
  const a = params ? articleBySlug(params.slug) : undefined;
  if (!a) {
    return (
      <div className="p-4 sm:p-6 max-w-3xl mx-auto">
        <p className="text-muted-foreground">That help article doesn't exist. <Link href="/admin/guide" className="underline">See all help</Link>.</p>
      </div>
    );
  }
  const related = HELP_ARTICLES.filter((x) => x.hub === a.hub && x.slug !== a.slug);
  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto space-y-5" data-testid={`help-article-${a.slug}`}>
      <Link href="/admin/guide" className="text-sm text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
        <ArrowLeft className="h-4 w-4" />All help
      </Link>
      <div>
        <h1 className="text-2xl font-bold">{a.title}</h1>
        <p className="text-muted-foreground mt-1">{a.summary}</p>
      </div>
      <VideoClip slug={a.slug} title={a.title} />
      <Card>
        <CardContent className="p-4 sm:p-5">
          <ol className="list-decimal pl-5 space-y-2 text-sm">
            {a.steps.map((st, i) => <li key={i}>{st}</li>)}
          </ol>
        </CardContent>
      </Card>
      {a.notes && a.notes.length > 0 && (
        <div className="space-y-1 text-sm text-muted-foreground">
          {a.notes.map((n, i) => <p key={i}>{n}</p>)}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {/* B3: act the article out on the real screen. */}
        {tourByKey(a.slug) && (
          <Button asChild data-testid="button-article-show-me">
            <Link href={`${tourByKey(a.slug)!.page}${tourByKey(a.slug)!.page.includes("?") ? "&" : "?"}tour=${a.slug}`}><PlayCircle className="h-4 w-4 mr-1" />Show me on the page</Link>
          </Button>
        )}
        {a.pages[0] && <Link href={a.pages[0]} className="underline font-medium text-sm">Go to the page</Link>}
      </div>
      {related.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold">Related</h2>
          <ul className="space-y-1 text-sm">
            {related.map((r) => <li key={r.slug}><Link href={`/admin/guide/${r.slug}`} className="underline">{r.title}</Link></li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
