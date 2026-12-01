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
  "set-up-your-school": { streamId: "5b89ce5faedfc89e876df6cb0af38d01", seconds: 94 },
  "approve-and-schedule": { streamId: "3c1b3803deed2aa62a0ea3839fab9ca0", seconds: 43 },
  "book-by-dragging": { streamId: "ffe62d6e08f0d694098408be0f11bc87", seconds: 59 },
  "publish-times": { streamId: "b0ecaed993bf40aceefcbd17161da20e", seconds: 46 },
  "my-day": { streamId: "a442a12a6a5cc0b8767bff536ed269e5", seconds: 39 },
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
