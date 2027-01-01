// Checks the public cache end to end against a running production build and a seeded LOCAL database: edits show at
// once, private things never leak into public pages, checkout uses live prices, QR links and scan counts work.
// It edits demo data (and puts it back), so it refuses anything but localhost.
//
//   DATABASE_URL=… pnpm build && DATABASE_URL=… ALLOW_TEST_CHECKOUT=1 pnpm start
//   DATABASE_URL=… node scripts/cache-check.mjs [http://localhost:3000]
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

const BASE = (process.argv[2] || "http://localhost:3000").replace(/\/$/, "");
for (const u of [BASE, process.env.DATABASE_URL || ""]) if (!/^(localhost|127\.0\.0\.1)$/.test(new URL(u).hostname)) throw new Error("Local only.");
const db = new PrismaClient(); // plain client: its writes are like SQL typed by hand, so they don't refresh anything
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile cache-check";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const get = (path, cookie = "") => fetch(BASE + path, { headers: { "user-agent": UA, cookie }, redirect: "manual" });
const page = async (path, cookie) => { const r = await get(path, cookie); return { status: r.status, html: await r.text() }; };
/** Is the page really shown? "Not found" pages can answer 200 (Next has started sending by then), so go by the title. */
const shown = async (path, cookie) => { const { html } = await page(path, cookie); return /<title>/.test(html) && !/<title>(Artwork ·|Artist not found|Artfinity ·)/.test(html); };
const send = async (method, path, body, cookie = "") => {
  const form = body instanceof FormData;
  const r = await fetch(BASE + path, { method, headers: { "user-agent": UA, cookie, ...(form ? {} : { "Content-Type": "application/json" }) }, body: form ? body : JSON.stringify(body) });
  const text = await r.text();
  assert.ok(r.ok, `${method} ${path}: ${r.status} ${text.slice(0, 200)}`);
  return text;
};
const login = async (email) => {
  const r = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "user-agent": UA }, body: JSON.stringify({ email, password: "artfinity123" }) });
  assert.equal(r.status, 200, `login ${email}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
};
/** The refresh runs as the saving request ends, so a page asked for in the same instant may be a moment behind. */
const soon = async (what, ok) => {
  const t = Date.now();
  while (!(await ok())) { if (Date.now() - t > 1000) assert.fail(`not updated within a second: ${what}`); await sleep(50); }
  console.log(`  ok  ${what} (${Date.now() - t} ms)`);
};

const artist = await db.artist.findUniqueOrThrow({ where: { slug: "mayaokafor" } });
const art = await db.artwork.findFirstOrThrow({ where: { artistId: artist.id, status: "APPROVED", sensitive: { isEmpty: true }, editionSize: null }, orderBy: { createdAt: "desc" } });
const PIECE = `/@${artist.slug}/art/${art.slug}`;
const [maya, admin] = [await login("maya@artfinity.local"), await login("admin@artfinity.local")];
const usd = (c) => `$${c / 100}`;

try {
  console.log("An artist's edits");
  const warm = async () => { for (const p of [PIECE, `/@${artist.slug}`, "/art", "/", "/sitemap.xml"]) await page(p); };
  await warm();
  const was = (await page(PIECE)).html;
  const markup = (art.markupSmall ?? 0) - 300; // down, so Small stays the lowest price shown
  assert.ok(markup >= 200, "the piece needs some markup to lower");
  const price = (html) => html.match(/"lowPrice":"?([\d.]+)/)?.[1];
  assert.ok(price(was), "the piece's page names a price");
  const f = new FormData();
  f.set("title", `${art.title} ZQX`);
  f.set("markupSmall", String(markup));
  await send("POST", `/api/artworks/update/${art.slug}`, f, maya);
  await soon("new price on the piece's page", async () => Number(price((await page(PIECE)).html)) === +(Number(price(was)) - 3).toFixed(2));
  await soon("new title on the artist's page", async () => (await page(`/@${artist.slug}`)).html.includes("ZQX"));
  await soon("new title on /art", async () => (await page("/art")).html.includes("ZQX"));

  console.log("Checkout");
  await db.artwork.update({ where: { id: art.id }, data: { markupSmall: markup - 200 } }); // behind the cache's back
  assert.equal(Number(price((await page(PIECE)).html)), +(Number(price(was)) - 3).toFixed(2), "the page is still the remembered one");
  const out = JSON.parse(await send("POST", "/api/create-checkout-session", { items: [{ product: { slug: art.slug, selectedSize: "small" }, quantity: 1 }], buyer: { email: "cache-check@example.com" } }));
  const order = await db.order.findFirstOrThrow({ where: { email: "cache-check@example.com" }, orderBy: { createdAt: "desc" }, include: { items: true } });
  assert.equal(order.items[0].unitPrice, Math.round(Number(price(was)) * 100) - 500, `charged the live price (${JSON.stringify(out).slice(0, 80)})`);
  console.log(`  ok  checkout charged the database's price (${usd(order.items[0].unitPrice)}), not the page's`);
  await db.order.delete({ where: { id: order.id } });

  console.log("An admin removes and restores a piece");
  await warm();
  await send("PATCH", `/api/admin/artworks/${art.id}`, { status: "REJECTED" }, admin);
  await soon("the piece is gone for visitors", async () => !(await shown(PIECE)));
  await soon("gone from /art", async () => !(await page("/art")).html.includes(`/art/${art.slug}"`));
  await soon("gone from the sitemap", async () => !(await page("/sitemap.xml")).html.includes(`/art/${art.slug}<`));
  const own = await page(PIECE, maya);
  assert.ok(own.html.includes("not approved"), "the artist can still open it");
  assert.equal(await shown(PIECE), false, "and visitors still can't, right after the artist did");
  console.log("  ok  the artist's private preview didn't reach anyone else");
  await send("PATCH", `/api/admin/artworks/${art.id}`, { status: "APPROVED" }, admin);
  await soon("back for visitors", () => shown(PIECE));

  console.log("An admin suspends an account");
  await warm();
  await send("POST", `/api/admin/artists/${artist.id}`, { action: "suspend", reason: "cache check" }, admin);
  await soon("their page is offline", async () => !(await shown(`/@${artist.slug}`)));
  await soon("their piece is offline", async () => !(await shown(PIECE)));
  await send("POST", `/api/admin/artists/${artist.id}`, { action: "unsuspend" }, admin);
  await soon("back online", () => shown(`/@${artist.slug}`));

  console.log("Signed-in visits");
  const maya2 = await login("maya@artfinity.local");
  await send("POST", "/api/artists/update-bio", { bio: artist.bio ?? "" }, maya2); // empty the cache
  await sleep(1800);
  // The owner comes first, so anything wrongly remembered would be theirs.
  const mine = await page(`/@${artist.slug}`, maya2);
  const theirs = await page(`/@${artist.slug}`);
  assert.ok(mine.html.includes("Only you see this") && !theirs.html.includes("Only you see this"));
  const ownPiece = await page(PIECE, maya2), anyPiece = await page(PIECE);
  assert.ok(ownPiece.html.includes("/studio/print?pieces=") && !anyPiece.html.includes("/studio/print?pieces="));
  for (const s of [theirs.html, anyPiece.html]) assert.ok(!s.includes(artist.email), "no email address");
  for (const p of ["/studio", "/admin", "/my-sales", "/checkout", "/cart", "/collector", PIECE, `/@${artist.slug}`, "/"]) {
    const r = await get(p);
    assert.match(r.headers.get("cache-control") || "no-store", /no-store|private|s-maxage=31536000/, p);
    if (!["/cart", "/my-sales"].includes(p)) assert.doesNotMatch(r.headers.get("cache-control") || "", /s-maxage/, `${p} must not be kept by the CDN`);
  }
  console.log("  ok  owner-only parts stay with the owner; no page is kept by the CDN");

  console.log("QR codes");
  const codes = await db.qrCode.findMany({ where: { active: true }, include: { artwork: true, artist: true } });
  for (const c of codes) {
    const to = async () => (await get(`/q/${c.code}`)).headers.get("location") ?? "";
    const first = await to();
    assert.ok(first.includes(`/@${c.artist.slug}`) || first.includes("/art"), `${c.code} → ${first}`);
    assert.equal(await to(), first);
  }
  const code = codes.find((c) => c.artworkId === art.id) ?? codes.find((c) => c.artwork?.status === "APPROVED");
  const scans = () => db.scanEvent.count({ where: { qrCodeId: code.id } });
  const before = await scans();
  for (let i = 0; i < 3; i++) await get(`/q/${code.code}`);
  await sleep(300);
  assert.equal((await scans()) - before, 3);
  for (const a of await db.artwork.findMany({ where: { status: "APPROVED", slug: { not: null } }, include: { artist: true } })) {
    const r = await get(`/art/${a.slug}?c=K7P2`);
    assert.equal(r.status, 308, a.slug);
    assert.ok(r.headers.get("location").endsWith(`/@${a.artist.slug}/art/${a.slug}?c=K7P2`), r.headers.get("location"));
  }
  console.log(`  ok  ${codes.length} codes and every old /art link resolve, twice; 3 scans counted as 3`);
  console.log("\nAll good.");
} finally {
  await db.artwork.update({ where: { id: art.id }, data: { title: art.title, markupSmall: art.markupSmall, status: "APPROVED", flaggedReason: art.flaggedReason, flaggedBy: art.flaggedBy } });
  await db.artist.update({ where: { id: artist.id }, data: { suspendedAt: null, suspendedReason: null, bio: artist.bio, verification: artist.verification, verifiedAt: artist.verifiedAt } });
  await db.$disconnect();
}
