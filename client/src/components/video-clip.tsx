// B2: a how-to clip, inline or opened from a "Watch" link.
import { useState } from "react";
import { PlayCircle } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { clipEmbedUrl, clipFor, clipLength } from "@/lib/videos";

export function VideoClip({ slug, title }: { slug: string; title: string }) {
  const c = clipFor(slug);
  if (!c) return null;
  return (
    <div className="aspect-video w-full overflow-hidden rounded-md border bg-black" data-testid={`video-${slug}`}>
      <iframe src={clipEmbedUrl(c)} title={title} className="h-full w-full" allow="accelerometer; autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen loading="lazy" />
    </div>
  );
}

/** "Watch (1 min)" that opens the clip in a window. Renders nothing without a clip. */
export function WatchLink({ slug, title, className }: { slug: string | undefined; title: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const c = clipFor(slug);
  if (!c || !slug) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={className ?? "underline inline-flex items-center gap-1 whitespace-nowrap"} data-testid={`button-watch-${slug}`}>
        <PlayCircle className="h-3.5 w-3.5" />Watch ({clipLength(c)})
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
          {open && <VideoClip slug={slug} title={title} />}
        </DialogContent>
      </Dialog>
    </>
  );
}
