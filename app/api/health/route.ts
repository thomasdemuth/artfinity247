// GET /api/health  For uptime monitors (UptimeRobot, Better Stack, ...): 200 when the app and database answer,
// 503 when the database doesn't. Public and cheap: no secrets, no counts, no personal data. HEAD works too.
//
// The database is asked at most once every 3 hours while it's fine: it only sleeps after 5 quiet minutes, so a monitor
// that woke it every few minutes would keep it on all month, which is more than Neon's Free plan includes. A failed
// check is never remembered, so while the database is down every call asks again. `dbCheckedAt` says when it last answered.
import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import pkg from "@/package.json";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DB_TIMEOUT_MS = 5000;
const DB_CHECK_EVERY_S = 3 * 60 * 60;

// `slot` numbers the 3-hour stretch: a new one always asks afresh instead of reporting the last answer once more.
const dbCheck = unstable_cache(
  async (_slot: number) => {
    const started = Date.now();
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), DB_TIMEOUT_MS)),
    ]);
    return { ms: Date.now() - started, at: new Date().toISOString() };
  },
  ["health-db", process.env.VERCEL_DEPLOYMENT_ID || "local"],
  { revalidate: DB_CHECK_EVERY_S },
);

async function check() {
  const started = Date.now();
  const last = await dbCheck(Math.floor(started / 1000 / DB_CHECK_EVERY_S)).catch(() => null);
  const db = last ? "ok" : "down";
  const body = {
    status: db === "ok" ? "ok" : "degraded",
    db,
    dbMs: last?.ms ?? Date.now() - started,
    dbCheckedAt: last?.at ?? new Date().toISOString(),
    version: pkg.version,
    commit: process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || null,
    env: process.env.VERCEL_ENV || process.env.NODE_ENV || null,
    time: new Date().toISOString(),
  };
  return NextResponse.json(body, { status: db === "ok" ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  return check();
}

export async function HEAD() {
  const r = await check();
  return new Response(null, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
