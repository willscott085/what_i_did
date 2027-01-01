// Server test harness: PGlite with the real migrations, standing in for `~/db`.
//
//   // @vitest-environment node
//   vi.mock("~/db", () => import("~/tests/server-harness"));
//   const server = await loadServerFns<typeof Server>("~/features/x/server");
import type { AsyncLocalStorage } from "node:async_hooks";
import { PGlite } from "@electric-sql/pglite";
// Creates the request storage used below, for modules that do not load it.
import "@tanstack/react-start/server";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "~/db/schema";

const client = new PGlite();

// The pglite migrator cannot run files that hold several statements.
for (const migration of readMigrationFiles({ migrationsFolder: "drizzle" })) {
  for (const statement of migration.sql) await client.exec(statement);
}

export const db = drizzle(client, { schema });

let timeZoneCookie: string | null = null;

/** Set the `tz` cookie sent with later server function calls. */
export function setRequestTimeZone(value: string | null) {
  timeZoneCookie = value;
}

export async function resetDb() {
  timeZoneCookie = null;
  await db.execute(
    sql`TRUNCATE ${schema.items}, ${schema.tags}, ${schema.pushSubscriptions}, ${schema.agentCalls} CASCADE`,
  );
}

/**
 * Server functions called the way the app calls them (`fn({ data })`), running
 * the real input validator and handler without the RPC hop.
 */
export async function loadServerFns<M>(modulePath: string): Promise<M> {
  // TanStack Start's compiler keeps the server implementations in this split.
  const split = await import(
    /* @vite-ignore */ `${modulePath}?tss-serverfn-split`
  );

  return new Proxy(
    {},
    {
      get(_target, name) {
        if (typeof name !== "string" || name === "then") return undefined;
        const serverFn = split[`${name}_createServerFn_handler`];
        if (!serverFn) throw new Error(`No server function named ${name}`);

        return async (options: { data?: unknown } = {}) => {
          const storage = (key: string) =>
            (globalThis as Record<symbol, unknown>)[
              Symbol.for(`tanstack-start:${key}`)
            ] as AsyncLocalStorage<object>;
          const req = new Request("http://localhost", {
            headers: timeZoneCookie
              ? { cookie: `tz=${encodeURIComponent(timeZoneCookie)}` }
              : {},
          });
          const { result, error } = await storage("event-storage").run(
            { request: req, requestUrl: new URL(req.url) },
            () =>
              storage("start-storage-context").run(
                {
                  contextAfterGlobalMiddlewares: {},
                  executedRequestMiddlewares: new Set(),
                },
                () => serverFn(options),
              ),
          );
          if (error) throw error;
          return result;
        };
      },
    },
  ) as M;
}
