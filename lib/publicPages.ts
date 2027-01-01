// Everything the public pages remember between visits, in one place. Server only. How it works and the rules:
// lib/publicCache.ts. In short: add a loader here only if its answer is the same for every visitor and already public.
//
// Loaders called "live" below read the database directly. They're used when the answer isn't worth remembering:
// free-text searches (too many different ones) and pieces that aren't public (their artist's preview).
import { prisma } from "@/lib/prisma";
import { publicCache } from "@/lib/publicCache";
import { getArtistTrust, getTrustBySlug } from "@/lib/artistTrust";
import { editionsFor, soldCount } from "@/lib/editions";
import { activeFollowerCount } from "@/lib/followers";
import { getReviews } from "@/lib/reviews";
import { hangingAt, publicVenues as loadVenues } from "@/lib/venues";
import { FEATURED_OK } from "@/lib/aiUse";
import { basePrices } from "@/lib/artwork_price";
import { itemBreakdown } from "@/lib/sales";
import { displayName, getArt, getArtists, getArtistPage as getArtistsPage, getCities, PUBLIC_ART } from "@/components/browse/data";
import { getArtistPage, venuesFor } from "@/components/artist/data";
import { getPublicCollection, getPublicCollections } from "@/components/collections/data";
import { getArtistSocials, getLinksPage } from "@/components/links/data";
import { heroFrom, loadHeroDay, loadWall, wallFrom } from "@/components/home/heroData";
import { getExamples } from "@/components/devtools/examples";
import { PUBLIC_ARTWORK } from "@/components/devtools/publicApi";
import { loadArtistEmbed, loadCollectionEmbed } from "@/app/embed/_data";
import { findShareArt } from "@/app/api/share/_lib";

/** Deeper pages are only ever asked for by crawlers and typos. */
const MAX_PAGE = 100;
const newYorkDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const decoded = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

// ---------------- lists ----------------

export const publicCities = publicCache("cities", getCities);
/** False for a made-up place, whose pages are empty without asking the database. */
const isCity = async (slug: string) => (await publicCities()).some((c) => c.slug === slug);

type ArtOpts = NonNullable<Parameters<typeof getArt>[0]>;
const artList = publicCache("art-list", (o: ArtOpts) => getArt(o));
/** A page of pieces. Searches, dollar ranges and one artist's pieces are live. */
export async function publicArt(o: ArtOpts = {}): ReturnType<typeof getArt> {
  if (o.q || o.minCents != null || o.maxCents != null || o.artistSlug || (o.page ?? 1) > MAX_PAGE) return getArt(o);
  if (o.city && !(await isCity(o.city))) return { art: [], total: 0, pages: 1 };
  return artList(o);
}

type ArtistOpts = NonNullable<Parameters<typeof getArtists>[0]>;
const artistList = publicCache("artist-list", (o: ArtistOpts) => getArtists(o));
export async function publicArtists(o: ArtistOpts = {}): ReturnType<typeof getArtists> {
  if (o.q) return getArtists(o);
  if (o.city && !(await isCity(o.city))) return [];
  return artistList(o);
}

const artistsPage = publicCache("artists-page", (o: ArtistOpts & { page: number }) => getArtistsPage(o));
/** A page of /artists. */
export async function publicArtistsPage(o: ArtistOpts & { page: number }): ReturnType<typeof getArtistsPage> {
  if (o.q || o.page > MAX_PAGE) return getArtistsPage(o);
  if (o.city && !(await isCity(o.city))) return { artists: [], total: 0, pages: 1, page: 1 };
  return artistsPage(o);
}

/** Verified badges and medals for a list of artists. */
export const publicTrust = publicCache("trust", (slugs: string[]) => getTrustBySlug(slugs));
/** Prints left for a list of pieces. The buy button doesn't rely on it: checkout counts again. */
export const publicEditions = publicCache("editions", (arts: { id: string; editionSize: number | null }[]) => editionsFor(arts));

// ---------------- pages ----------------

const heroDay = publicCache("hero-day", loadHeroDay);
/** The home hero and /how-it-works: a different piece every hour. */
export const publicHero = async () => heroFrom(await heroDay(Math.floor(Date.now() / 864e5)));

const wall = publicCache("hero-wall", loadWall);
/** Image URLs for the small frames in the hero photo. */
export const publicWall = async (count: number, notSlug?: string) => wallFrom(await wall(), count, notSlug);

// Safe for work and made without AI: the home page is a featured spot (lib/aiUse.ts).
const SAFE = { ...PUBLIC_ART, ...FEATURED_OK, sensitive: { isEmpty: true } };

/** The home page's popular prints, and its biggest few places (NYC neighborhoods, cities elsewhere), each with a real piece. */
export const publicHome = publicCache("home", async () => {
  const [rows, cities] = await Promise.all([
    // Most-sold approved, safe-for-work pieces for the grid under the hero.
    prisma.artwork.findMany({
      where: SAFE,
      orderBy: [{ OrderItem: { _count: "desc" } }, { createdAt: "desc" }],
      take: 8,
      select: { slug: true, title: true, imageUrl: true, markupSmall: true, artist: { select: { slug: true, name: true, artist_name: true } } },
    }),
    getCities(),
  ]);
  return {
    popular: rows.map((a) => ({ slug: a.slug!, handle: a.artist.slug, title: a.title, imageUrl: a.imageUrl, artist: displayName(a.artist), priceFrom: basePrices.small + (a.markupSmall ?? 0) })),
    cities: await Promise.all(
      cities.slice(0, 4).map(async (c) => ({
        slug: c.slug, name: c.name, pieces: c.pieces,
        art: (await prisma.artwork.findMany({ where: { ...SAFE, artist: { citySlug: c.slug } }, orderBy: { createdAt: "desc" }, take: 1, select: { slug: true, title: true, imageUrl: true } })).map((a) => ({ ...a, slug: a.slug! })),
      })),
    ),
  };
});

/** /scenes: every place with its newest safe piece. */
export const publicScenes = publicCache("scenes", async () =>
  Promise.all((await getCities()).map(async (c) => ({ ...c, art: (await getArt({ city: c.slug, perPage: 12, featured: true })).art.find((a) => !a.sensitive.length) }))),
);

/** Four new pieces for the "isn't here anymore" page. Next prepares that page on every visit to a piece, found or not. */
export const publicPicks = publicCache("picks", () =>
  prisma.artwork.findMany({ where: SAFE, orderBy: { createdAt: "desc" }, take: 4, select: { slug: true, title: true, imageUrl: true, artist: { select: { slug: true } } } }),
);

/** /pricing: three new pieces for the hero. */
export const publicPricingArt = publicCache("pricing-art", () =>
  prisma.artwork.findMany({
    where: SAFE,
    orderBy: { createdAt: "desc" },
    take: 3,
    select: { slug: true, title: true, imageUrl: true, markupSmall: true, artist: { select: { slug: true, name: true, artist_name: true } } },
  }),
);

/** Live numbers for /about-us. */
async function loadStats() {
  const liveArtist = { role: "USER" as const, closedAt: null, suspendedAt: null, artworks: { some: { status: "APPROVED" as const } } };
  const [artists, cities, items, reviews] = await Promise.all([
    prisma.artist.count({ where: liveArtist }),
    prisma.artist.findMany({ where: { ...liveArtist, citySlug: { not: "" } }, distinct: ["citySlug"], select: { citySlug: true } }),
    prisma.orderItem.findMany({
      where: { order: { kind: "retail", paymentStatus: "paid" } },
      select: { lineTotal: true, unitPrice: true, quantity: true, size: true, frameChosen: true, artistSplit: true, order: { select: { createdAt: true } } },
    }),
    prisma.review.aggregate({ where: { status: "published" }, _avg: { rating: true }, _count: true }),
  ]);
  let prints = 0;
  let earned = 0;
  for (const i of items) {
    const b = itemBreakdown({ ...i, orderDate: i.order.createdAt });
    prints += b.quantity;
    earned += b.artistShare;
  }
  return { artists, cities: cities.length, prints, earned, rating: reviews._avg.rating ?? 0, reviewCount: reviews._count };
}

/** /about-us: the numbers, and new pieces for its wall. */
export const publicAbout = publicCache("about", async () => {
  const [art, stats] = await Promise.all([
    prisma.artwork.findMany({
      where: SAFE,
      orderBy: { createdAt: "desc" },
      take: 16,
      select: { slug: true, title: true, imageUrl: true, artistId: true, markupSmall: true, artist: { select: { slug: true, name: true, artist_name: true } } },
    }),
    loadStats(),
  ]);
  return { art, stats };
});

const developers = publicCache("developers", async (_day: string) => {
  const ex = await getExamples();
  const artworks = ex
    ? await prisma.artwork.findMany({
        where: { ...PUBLIC_ARTWORK, artist: { slug: ex.handle } },
        orderBy: { createdAt: "desc" },
        take: 8,
        select: { slug: true, title: true, imageUrl: true, sensitive: true },
      })
    : [];
  return { ex, artworks };
});
/** /developers: real example responses. They hold dates ("on now"), so they're made again each day. */
export const publicDevelopers = () => developers(newYorkDay());

export const publicVenues = publicCache("venues", loadVenues);

const venuePage = publicCache("venue", async (slug: string) => {
  const venue = await prisma.venue.findFirst({ where: { slug, active: true }, select: { id: true, name: true, slug: true, neighborhood: true, address: true } });
  return venue && { venue, ...(await hangingAt(venue.id)) };
});
/** /venues/<slug>, or null when there's no active venue by that name. */
export const publicVenue = (slug: string) => venuePage(decoded(slug));

// ---------------- artists ----------------

const artistPage = publicCache("artist", async (slug: string, _day: string) => {
  const artist = await getArtistPage(slug);
  if (!artist) return null;
  const [socials, collections, reviews, venues, followers] = await Promise.all([
    getArtistSocials(artist.id), getPublicCollections(artist.slug), getReviews({ artistId: artist.id }), venuesFor(artist.id), activeFollowerCount(artist.id),
  ]);
  return { artist, socials, collections, reviews, venues, followers };
});
/** /@handle, or null when the page is offline or unknown. Shows say "On now", so it's made again each New York day. */
export async function publicArtistPage(rawSlug: string) {
  const slug = decoded(rawSlug).replace(/^@/, "").trim();
  return /^[\w.-]{1,200}$/.test(slug) ? artistPage(slug, newYorkDay()) : null;
}

const collectionsPage = publicCache("collections", async (slug: string) => {
  const artist = await prisma.artist.findFirst({ where: { slug: { equals: slug, mode: "insensitive" }, closedAt: null, suspendedAt: null }, select: { id: true, slug: true, name: true, artist_name: true, profileImage: true } });
  return artist && { artist, collections: await getPublicCollections(artist.slug) };
});
/** /@handle/collections */
export const publicCollectionsPage = (slug: string) => collectionsPage(decoded(slug));

/** /@handle/collections/<slug>, with the address as it came in (getPublicCollection decodes it). */
export const publicCollection = publicCache("collection", async (artist: string, collection: string) => {
  const data = await getPublicCollection(artist, collection);
  return data && { ...data, editions: await editionsFor(data.collection.works.map((w) => ({ id: w.id, editionSize: w.editionSize }))) };
});

/** /@handle/links, likewise. */
export const publicLinks = publicCache("links", async (slug: string) => {
  const data = await getLinksPage(slug);
  const artist = data && (await prisma.artist.findUnique({ where: { slug: data.slug }, select: { id: true } }));
  return data && { data, artistId: artist?.id ?? null };
});

// ---------------- one piece ----------------

const artSelect = {
  id: true,
  slug: true,
  title: true,
  description: true,
  imageUrl: true,
  status: true,
  sensitive: true,
  artistId: true,
  markupSmall: true,
  markupMedium: true,
  markupLarge: true,
  markupXl: true,
  editionSize: true,
  roomScenes: true,
  printableSizes: true,
  artist: { select: { id: true, slug: true, name: true, artist_name: true, profileImage: true, city: true, state: true, proUntil: true, closedAt: true, suspendedAt: true, pageTheme: true } },
} as const;

const findArt = (slug: string) => prisma.artwork.findUnique({ where: { slug }, select: artSelect });
type Art = NonNullable<Awaited<ReturnType<typeof findArt>>>;

/** What the buy page shows around the piece. */
async function aroundArt(art: Art) {
  const [trust, more, pieceReviews, sold] = await Promise.all([
    getArtistTrust(art.artistId),
    prisma.artwork.findMany({
      where: { artistId: art.artistId, id: { not: art.id }, status: "APPROVED", slug: { not: null } },
      orderBy: { createdAt: "desc" },
      take: 8,
      select: { slug: true, title: true, imageUrl: true, sensitive: true, markupSmall: true, markupMedium: true, markupLarge: true, markupXl: true, printableSizes: true },
    }),
    getReviews({ artworkId: art.id }, 12),
    art.editionSize ? soldCount(art.id) : 0,
  ]);
  // This piece's reviews; with fewer than 3, show all of the artist's reviews instead.
  const reviews = pieceReviews.summary.count >= 3
    ? { ...pieceReviews, scope: "art" as const }
    : { ...(await getReviews({ artistId: art.artistId }, 12)), scope: "artist" as const };
  return { trust, more, pieceReviews: pieceReviews.summary, reviews, sold };
}

const artPage = publicCache("art", async (slug: string) => {
  const art = await findArt(slug);
  // Only what anyone may see is remembered. Pieces in review, rejected or offline stay out.
  if (!art || art.status !== "APPROVED" || art.artist.closedAt || art.artist.suspendedAt) return null;
  return { art, ...(await aroundArt(art)) };
});
/** The buy page's data. Live (and not yet checked for who may see it) when the piece isn't public. */
export async function artPageData(rawSlug: string) {
  const slug = decoded(rawSlug);
  const shown = await artPage(slug);
  if (shown) return { art: shown.art, around: async () => shown };
  const art = await findArt(slug);
  return art && { art, around: () => aroundArt(art) };
}
/** The buy page's <head>: public pieces only. */
export const publicArtHead = async (rawSlug: string) => (await artPage(decoded(rawSlug)))?.art ?? null;

const findHandle = async (slug: string) => {
  const a = await prisma.artwork.findUnique({ where: { slug }, select: { slug: true, artist: { select: { slug: true } } } });
  return a?.slug ? { slug: a.slug, handle: a.artist.slug } : null;
};
const artHandle = publicCache("art-handle", findHandle);
/** Where an old /art/<slug> link goes. Printed codes point there, so "not found" is always checked live. */
export const artHome = async (rawSlug: string) => (await artHandle(decoded(rawSlug))) ?? findHandle(decoded(rawSlug));

const shareArt = publicCache("share-art", async (slug: string) => {
  const row = await findShareArt(slug);
  return row?.status === "APPROVED" ? row : null;
});
/** findShareArt for share images and embeds: public pieces remembered, anything else live (the caller checks who may see it). */
export const sharedArt = async (slug: string) => (await shareArt(slug)) ?? findShareArt(slug);

// ---------------- embeds on other sites, search engines ----------------

export const publicArtistTheme = publicCache("artist-theme", (slug: string) => prisma.artist.findUnique({ where: { slug }, select: { pageTheme: true } }));
export const publicArtistEmbed = publicCache("embed-artist", (handle: string, count: number, base: string) => loadArtistEmbed(handle, count, base));
export const publicCollectionEmbed = publicCache("embed-collection", (handle: string, slug: string, count: number, base: string) => loadCollectionEmbed(handle, slug, count, base));

/** Every public piece, artist and venue, for sitemap.xml. */
export const publicSitemap = publicCache("sitemap", async () => {
  const [artworks, artists, venues] = await Promise.all([
    prisma.artwork.findMany({
      where: PUBLIC_ART,
      select: { slug: true, createdAt: true, artist: { select: { slug: true } } },
      orderBy: { createdAt: "desc" },
      take: 45_000,
    }),
    prisma.artist.findMany({
      where: { closedAt: null, suspendedAt: null, role: "USER", artworks: { some: { status: "APPROVED" } } },
      select: { slug: true, createdAt: true },
      take: 5_000,
    }),
    // Partner venues (lib/venues.ts): public pages for the active ones.
    prisma.venue.findMany({ where: { active: true }, select: { slug: true, createdAt: true } }),
  ]);
  return { artworks, artists, venues };
});
