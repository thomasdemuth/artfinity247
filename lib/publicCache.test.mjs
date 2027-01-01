// The rules of the public cache (lib/publicCache.ts): private things are never remembered, and edits show at once.
import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { changesPublicPages, PRIVATE_MODELS, PUBLIC_MODELS } from "./publicWrites.ts";
import { pack, unpack } from "./publicCacheFormat.ts";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage; // Next's server sets this before its own modules load

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");
const SOURCES = ["app", "components", "lib"].flatMap((d) => readdirSync(root + d, { recursive: true }).map((f) => `${d}/${f}`)).filter((f) => /\.tsx?$/.test(f));
const using = (re) => SOURCES.filter((f) => re.test(read(f))).sort();

// ---------- which writes refresh the public pages ----------

const schema = Object.fromEntries([...read("prisma/schema.prisma").matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].map(([, name, body]) => [name, [...body.matchAll(/^\s+(\w+)\s/gm)].map((m) => m[1])]));

test("every database table is marked public or private, once (new tables too)", () => {
  assert.deepEqual([...Object.keys(PUBLIC_MODELS), ...PRIVATE_MODELS].sort(), Object.keys(schema).sort());
  for (const [model, fields] of Object.entries(PUBLIC_MODELS)) for (const f of fields) assert.ok(schema[model].includes(f), `${model}.${f} isn't in the schema`);
});

test("edits visitors can see refresh the public pages", () => {
  const where = { id: "x" };
  for (const [model, op, data] of [
    ["Artwork", "update", { markupSmall: 2000 }], // price
    ["Artwork", "update", { status: "REJECTED", flaggedReason: "x" }], // admin removes
    ["Artwork", "updateMany", { status: "APPROVED" }],
    ["Artwork", "update", { sensitive: ["Nudity"] }],
    ["Artwork", "update", { printableSizes: ["small"] }],
    ["Artist", "update", { slug: "new" }],
    ["Artist", "update", { closedAt: new Date() }],
    ["Artist", "update", { suspendedAt: new Date(), sessionVersion: { increment: 1 }, suspendedReason: "x" }],
    ["Artist", "update", { pageTheme: {} }],
    ["Artist", "update", { verification: "VERIFIED", verificationNote: null }],
    ["Artist", "update", { proUntil: new Date() }],
    ["Order", "update", { paymentStatus: "refunded" }],
    ["Review", "update", { status: "hidden" }],
    ["QrCode", "update", { active: false }],
    ["Venue", "update", { active: false }],
  ]) assert.equal(changesPublicPages(model, op, { where, data }), true, `${model} ${Object.keys(data)}`);
  for (const model of Object.keys(PUBLIC_MODELS)) for (const op of ["create", "createMany", "upsert", "delete", "deleteMany"]) assert.equal(changesPublicPages(model, op, { where }), true, `${model}.${op}`);
});

test("a table nobody has classified refreshes, to be safe", () => assert.equal(changesPublicPages("SomethingNew", "create", {}), true));

test("reads, logins, scans, views and shipping updates don't", () => {
  assert.equal(changesPublicPages("Artwork", "findMany", {}), false);
  assert.equal(changesPublicPages("ScanEvent", "create", { data: {} }), false);
  assert.equal(changesPublicPages("PageView", "create", { data: {} }), false);
  assert.equal(changesPublicPages("Artist", "update", { data: { sessionVersion: { increment: 1 }, password: "x" } }), false);
  assert.equal(changesPublicPages("ArtistLink", "update", { data: { clicks: { increment: 1 } } }), false);
  assert.equal(changesPublicPages("Order", "update", { data: { trackingNumber: "1Z", shippingStatus: "shipped" } }), false);
});

test("raw SQL never writes to a public table behind the cache's back", () => {
  const re = /(UPDATE|INSERT INTO|DELETE FROM)\s+"(\w+)"/g;
  const found = SOURCES.flatMap((f) => [...read(f).matchAll(re)].map((m) => `${f} ${m[2]}`)).filter((x) => x.split(" ")[1] in PUBLIC_MODELS);
  assert.deepEqual(found, ["lib/twoStep.ts Artist"]); // recovery codes only: nothing public
});

// ---------- the database client ----------

test("a write asks Next to refresh; a private or failed one doesn't", async () => {
  const { watchCall } = await import("./prisma.ts");
  const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external.js");
  const tagsAfter = async (model, operation, data, query = async () => "saved") => {
    const store = { route: "/api/test", incrementalCache: {} };
    await workAsyncStorage.run(store, () => watchCall({ model, operation, args: { data }, query })).catch(() => {});
    return store.pendingRevalidatedTags ?? [];
  };
  assert.deepEqual(await tagsAfter("Artwork", "update", { markupSmall: 1 }), ["public"]);
  assert.deepEqual(await tagsAfter("Artwork", "delete"), ["public"]);
  assert.deepEqual(await tagsAfter("PageView", "create", {}), []);
  assert.deepEqual(await tagsAfter("Artwork", "update", { markupSmall: 1 }, async () => { throw new Error("db down"); }), []);
});

test("outside a request (scripts) a write still works", async () => {
  const { watchCall } = await import("./prisma.ts");
  assert.equal(await watchCall({ model: "Artwork", operation: "update", args: { data: { title: "x" } }, query: async () => "saved" }), "saved");
});

test("private tables can't be read into the cache", async () => {
  const { watchCall } = await import("./prisma.ts");
  const { publicCache } = await import("./publicCache.ts");
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = "development"; // loads straight through, without Next's store
  try {
    const load = (model) => publicCache("t", () => watchCall({ model, operation: "findMany", args: {}, query: async () => ["row"] }))();
    for (const model of PRIVATE_MODELS) await assert.rejects(load(model), /private/, model);
    assert.deepEqual(await load("Artwork"), ["row"]);
  } finally {
    process.env.NODE_ENV = env;
  }
});

// ---------- who may use it ----------

test("only lib/publicPages.ts remembers things for everyone", () => {
  assert.deepEqual(using(/\bpublicCache\(\s*["']/), ["lib/publicCache.ts", "lib/prisma.ts", "lib/publicPages.ts"].sort().filter((f) => /\bpublicCache\(\s*["']/.test(read(f))));
  assert.deepEqual(using(/from ["'](@\/lib|\.)\/publicCache["']/), ["lib/prisma.ts", "lib/publicPages.ts"]);
  assert.deepEqual(using(/\bunstable_cache\(/), ["app/api/health/route.ts", "lib/publicCache.ts"]);
});

test("what it remembers never depends on the visitor", () => {
  const s = read("lib/publicPages.ts");
  assert.doesNotMatch(s, /next\/headers|cookies\(|headers\(|lib\/auth|lib\/collector|searchParams|password|\bemail\b|phone: true/);
});

test("private pages and checkout never read remembered data", () => {
  const users = using(/from ["']@\/lib\/publicPages["']/);
  const allowed = [
    /^app\/\(landing\)\/(page|(how-it-works|pricing|about-us|developers|search|venues|scenes|art|artists)\/.*(page|not-found))\.tsx$/,
    /^app\/artists\/\[slug\]\/links\/page\.tsx$/,
    /^app\/(embed\/|sitemap\.ts$)/,
    /^app\/api\/(embed|share)\//,
    /^components\/(browse\/ArtCard|home\/HeroWall)\.tsx$/,
  ];
  assert.deepEqual(users.filter((f) => !allowed.some((re) => re.test(f))), []);
  assert.ok(users.length >= 20);
});

test("pages are made per visit, never shared whole, and the build needs no database", () => {
  const pages = SOURCES.filter((f) => /^app\/.*(page\.tsx|route\.ts|sitemap\.ts)$/.test(f) && /lib\/(prisma|publicPages|auth|collector)["']/.test(read(f)));
  assert.ok(pages.length > 100);
  assert.deepEqual(pages.filter((f) => /export const revalidate\b|force-static/.test(read(f))), []);
  assert.deepEqual(pages.filter((f) => /lib\/publicPages["']/.test(read(f)) && !/export const dynamic = "force-dynamic"/.test(read(f))), []);
});

// ---------- storage format ----------

test("dates, maps and sets survive being stored", () => {
  const v = { d: new Date("2026-12-30T10:00:00Z"), m: new Map([["a", { at: new Date(0) }]]), s: new Set([1]), n: null, list: [1, "x", { y: [] }], odd: { $af: "date", v: 1 } };
  assert.deepEqual(unpack(pack(v)), v);
  assert.equal(unpack(pack(undefined)), undefined);
  assert.equal(unpack(pack(null)), null);
});

// ---------- jobs ----------

test("vercel.json and the jobs list agree on every schedule", () => {
  const crons = Object.fromEntries(JSON.parse(read("vercel.json")).crons.map((c) => [c.path.split("/").pop(), c.schedule]));
  const listed = [...read("lib/jobs/registry.ts").matchAll(/schedule: "([^"]+)"/g)].map((m) => m[1]).sort();
  assert.deepEqual(Object.values(crons).sort(), listed);
  assert.equal(crons.payouts, "17 15 5-8 * *");
});
