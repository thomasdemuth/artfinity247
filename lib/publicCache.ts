// Keeps what the public pages read from the database, so a visit doesn't have to ask the database again. Server only.
//
//   publicCache(name, load)   remembers load(...)'s answer for everyone, for up to a day
//   refreshPublicPages()      throws every remembered answer away; the next visit reads the database again
//
// lib/prisma.ts calls refreshPublicPages() after any write that can change a public page (lib/publicWrites.ts), so an
// edit, a new price, a removed piece or a sale shows at once. The day is only a backstop for changes the app didn't
// make itself (SQL typed into Neon). Each deploy starts empty.
//
// The rules:
//   * Only lib/publicPages.ts uses publicCache (a test checks). Nothing about the visitor goes in: no cookies (Next
//     refuses them here), no session, and the database client refuses private tables (lib/publicWrites.ts) here.
//   * Checkout, carts, orders, Studio and admin never read from it: they ask the database every time.
//   * The pages themselves stay dynamic. The build never needs a database, and rendered pages are never shared.
import { AsyncLocalStorage } from "node:async_hooks";
import { cache } from "react";
import { revalidateTag, unstable_cache } from "next/cache";
import { after } from "next/server";
import { pack, unpack } from "./publicCacheFormat";

const TAG = "public";
/** Next drops a second revalidateTag() of the same tag in one request, so the follow-up below needs its own. */
const FOLLOW_UP_TAG = "public-follow-up";
const FOLLOW_UP_MS = 1500;
const DAY_SECONDS = 86_400;

// A new deploy may read different fields, so it never reuses an older one's answers.
const VERSION = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "local";

const loading = new AsyncLocalStorage<string>();
/** The name of the publicCache() entry being loaded right now, if any. */
export const loadingPublic = () => loading.getStore();

type Arg = string | number | boolean | null | undefined | readonly Arg[] | { readonly [k: string]: Arg };

export function publicCache<A extends Arg[], R>(name: string, load: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  const read = (json: string) => loading.run(name, async () => pack(await load(...(JSON.parse(json) as A))));
  // `next dev` always reads the database: seeds and psql edits would otherwise seem not to work.
  const stored = process.env.NODE_ENV === "development" ? read : unstable_cache(read, ["public", name, VERSION], { revalidate: DAY_SECONDS, tags: [TAG, FOLLOW_UP_TAG] });
  const once = cache(stored); // the page and its <head> share one read
  return async (...args) => unpack<R>(await once(JSON.stringify(args)));
}

/** Call after a write that changes a public page (lib/prisma.ts does). Takes effect when the request finishes. Never throws. */
export function refreshPublicPages() {
  try {
    revalidateTag(TAG);
  } catch (e) {
    // Scripts and tests have no cache to refresh. While a page renders Next forbids it: move the write to a route.
    if (/during render|unstable_cache/.test((e as Error)?.message ?? "")) console.error("[public-cache] write while rendering: public pages not refreshed", e);
    return;
  }
  // A page that was reading the old row while this was being saved could store it just after the refresh. Once more,
  // after the response has gone out, clears that too.
  try {
    after(async () => {
      await new Promise((r) => setTimeout(r, FOLLOW_UP_MS));
      revalidateTag(FOLLOW_UP_TAG);
    });
  } catch { /* no request to wait on */ }
}
