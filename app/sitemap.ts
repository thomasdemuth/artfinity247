import type { MetadataRoute } from "next";
import { publicSitemap } from "@/lib/publicPages";
import { artistUrl, artUrl, SITE_URL } from "@/lib/urls";
import { HELP_ARTICLES, HELP_SECTIONS, articleHref } from "@/content/help";

// Made per request so the build needs no database; what it lists is remembered (lib/publicPages.ts).
export const dynamic = "force-dynamic";

const STATIC: [string, number][] = [
  ["/", 1],
  ["/art", 0.9],
  ["/artists", 0.9],
  ["/scenes", 0.7],
  ["/venues", 0.6],
  ["/how-it-works", 0.8],
  ["/pricing", 0.7],
  ["/sell-with-us", 0.7],
  ["/about-us", 0.6],
  ["/developers", 0.5],
  ["/help", 0.6],
  ["/contact", 0.4],
  ["/report", 0.3],
  ["/dmca", 0.3],
  ["/return-policy", 0.3],
  ["/artist-terms-and-agreement", 0.2],
  ["/terms-and-conditions", 0.2],
  ["/privacy-policy", 0.2],
  ["/cookie-policy", 0.2],
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // If the database can't answer, the fixed pages are still listed (and nothing is remembered).
  const { artworks, artists, venues } = await publicSitemap().catch(() => ({ artworks: [], artists: [], venues: [] }));

  return [
    ...STATIC.map(([path, priority]) => ({ url: `${SITE_URL}${path === "/" ? "" : path}`, changeFrequency: "weekly" as const, priority })),
    ...HELP_SECTIONS.map((s) => ({ url: `${SITE_URL}/help/${s.id}`, changeFrequency: "monthly" as const, priority: 0.4 })),
    ...HELP_ARTICLES.map((a) => ({ url: `${SITE_URL}${articleHref(a)}`, changeFrequency: "monthly" as const, priority: 0.4 })),
    ...artists.map((a) => ({ url: artistUrl(a.slug, SITE_URL), lastModified: a.createdAt, changeFrequency: "weekly" as const, priority: 0.7 })),
    ...artworks.map((a) => ({ url: artUrl(a.artist.slug, a.slug!, SITE_URL), lastModified: a.createdAt, changeFrequency: "monthly" as const, priority: 0.6 })),
    ...venues.map((v) => ({ url: `${SITE_URL}/venues/${encodeURIComponent(v.slug)}`, lastModified: v.createdAt, changeFrequency: "weekly" as const, priority: 0.5 })),
  ];
}
