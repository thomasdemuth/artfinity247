import { PrismaClient } from "@prisma/client";
import { loadingPublic, refreshPublicPages } from "@/lib/publicCache";
import { changesPublicPages, PRIVATE_MODELS } from "@/lib/publicWrites";

declare global {
  // allow global `var` declarations
  // eslint-disable-next-line no-var
  var prisma: PrismaClient | undefined;
}

type Call = { model: string; operation: string; args: unknown; query: (args: never) => Promise<unknown> };

/**
 * Runs for every model call, for the public cache (lib/publicCache.ts): a write that changes a public page refreshes
 * those pages, and a private table can't be read into the cache. Raw SQL isn't seen here: a raw write to a public
 * table has to call refreshPublicPages() itself. Exported for the tests.
 */
export async function watchCall({ model, operation, args, query }: Call) {
  const entry = loadingPublic();
  if (entry && PRIVATE_MODELS.includes(model)) throw new Error(`publicCache("${entry}") read ${model}, which is private (lib/publicWrites.ts).`);
  const result = await query(args as never);
  // Next holds the refresh until the request is done, so inside a transaction it still runs after the commit.
  if (changesPublicPages(model, operation, args)) refreshPublicPages();
  return result;
}

function createClient(): PrismaClient {
  const client = new PrismaClient({ log: ["error", "warn"] }).$extends({
    query: { $allModels: { $allOperations: (call) => watchCall(call as unknown as Call) as never } },
  });
  // Same methods and types as the plain client, so callers and transactions don't change.
  return client as unknown as PrismaClient;
}

// Prevent multiple instances of Prisma Client in development
export const prisma = global.prisma || createClient();

if (process.env.NODE_ENV !== "production") global.prisma = prisma;
