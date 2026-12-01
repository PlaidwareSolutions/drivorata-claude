// B2: short how-to clips, hosted on Cloudflare Stream and keyed by the help
// article they show. One clip appears in up to four places: the page tip, the
// empty page, the help panel and the article (and its Learn lesson).
// A slug with no clip simply shows no "Watch" link.

export interface Clip {
  /** Cloudflare Stream video id. */
  streamId: string;
  seconds: number;
}

export const VIDEOS: Record<string, Clip> = {};

export function clipFor(slug: string | undefined): Clip | undefined {
  return slug ? VIDEOS[slug] : undefined;
}

export function clipLength(c: Clip): string {
  return c.seconds < 60 ? `${c.seconds} sec` : `${Math.round(c.seconds / 60)} min`;
}

/** The Stream player, with English captions on. */
export function clipEmbedUrl(c: Clip): string {
  return `https://iframe.videodelivery.net/${c.streamId}?defaultTextTrack=en&preload=metadata`;
}
