// B2: short how-to clips, hosted on Cloudflare Stream and keyed by the help
// article they show. One clip appears in up to four places: the page tip, the
// empty page, the help panel and the article (and its Learn lesson).
// A slug with no clip simply shows no "Watch" link.

export interface Clip {
  /** Cloudflare Stream video id. */
  streamId: string;
  seconds: number;
}

export const VIDEOS: Record<string, Clip> = {
  "approve-and-schedule": { streamId: "138db2ae86415da5eee01e3478f98a69", seconds: 27 },
  "book-by-dragging": { streamId: "8c4f063e38136d4dc0734268084bf945", seconds: 45 },
  "publish-times": { streamId: "3210cc0e33f891e91c873bc46c330cdd", seconds: 39 },
  "my-day": { streamId: "7f95b4f9f9f81b55015869e61ccd3b0c", seconds: 31 },
};

/** The Stream account's player domain. */
const STREAM_HOST = "https://customer-yloqz2oe7jjr58x2.cloudflarestream.com";

export function clipFor(slug: string | undefined): Clip | undefined {
  return slug ? VIDEOS[slug] : undefined;
}

export function clipLength(c: Clip): string {
  return c.seconds < 60 ? `${c.seconds} sec` : `${Math.round(c.seconds / 60)} min`;
}

/** The Stream player, with English captions on. */
export function clipEmbedUrl(c: Clip): string {
  return `${STREAM_HOST}/${c.streamId}/iframe?defaultTextTrack=en&preload=metadata`;
}
