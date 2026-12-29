/**
 * Production entry point.
 *
 * Responsibilities, in order:
 *   0. Validate the environment and exit if it is invalid. The server only
 *      loads it lazily, where a failure leaves the app up with no scheduler.
 *   1. Apply any pending Drizzle migrations against DATABASE_URL (idempotent —
 *      drizzle tracks applied migrations in `__drizzle_migrations`). This used
 *      to be a separate one-off container; running it inline guarantees the
 *      schema is current before the server accepts traffic and avoids silent
 *      failures when an operator forgets the manual step.
 *   2. Boot the Nitro SSR server. `src/nitro-plugin.ts` starts the scheduler.
 */

import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { parseServerEnv } from "./src/config/env.schema.mjs";

const { DATABASE_URL: url } = parseServerEnv(process.env);

async function runMigrations() {
  const client = postgres(url, { max: 1 });
  try {
    const start = Date.now();
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
    console.info(`[boot] Migrations applied in ${Date.now() - start}ms`);
  } finally {
    await client.end();
  }
}

await runMigrations();

await import("./.output/server/index.mjs");
