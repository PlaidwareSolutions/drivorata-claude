// A3: an empty page that teaches: what goes here, why it matters, one button,
// and the how-to article for it.
import { Link } from "wouter";
import type { LucideIcon } from "lucide-react";
import { BookOpen, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { articleBySlug } from "@/lib/help-articles";
import { WatchLink } from "@/components/video-clip";

export interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  /** One or two plain sentences: what goes here and why. */
  why: string;
  actionLabel?: string;
  onAction?: () => void;
  actionHref?: string;
  /** A help article slug (client/src/lib/help-articles.ts). */
  article?: string;
  testId?: string;
}

export function EmptyState({ icon: Icon, title, why, actionLabel, onAction, actionHref, article, testId }: EmptyStateProps) {
  const how = article ? articleBySlug(article) : undefined;
  const button = actionLabel && (actionHref ? (
    <Button asChild data-testid={`${testId ?? "empty"}-action`}><Link href={actionHref}><Plus className="h-4 w-4 mr-1" />{actionLabel}</Link></Button>
  ) : onAction ? (
    <Button onClick={onAction} data-testid={`${testId ?? "empty"}-action`}><Plus className="h-4 w-4 mr-1" />{actionLabel}</Button>
  ) : null);
  return (
    <Card data-testid={testId ?? "empty-state"}>
      <CardContent className="py-10 px-6 flex flex-col items-center text-center gap-3">
        <div className="rounded-full bg-muted p-3"><Icon className="h-6 w-6 text-muted-foreground" /></div>
        <div className="space-y-1 max-w-md">
          <p className="font-semibold">{title}</p>
          <p className="text-sm text-muted-foreground">{why}</p>
        </div>
        {button}
        {how && (
          <Link href={`/admin/guide/${how.slug}`} className="text-sm underline text-muted-foreground hover:text-foreground inline-flex items-center gap-1" data-testid={`${testId ?? "empty"}-howto`}>
            <BookOpen className="h-3.5 w-3.5" />How to: {how.title}
          </Link>
        )}
        {how && <WatchLink slug={how.slug} title={how.title} className="text-sm underline text-muted-foreground hover:text-foreground inline-flex items-center gap-1" />}
      </CardContent>
    </Card>
  );
}
