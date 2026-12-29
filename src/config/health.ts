import { sql } from "drizzle-orm";
import { db } from "~/db";
import { redactDbError } from "~/db/errors";
import { hasRecentTick } from "~/features/schedules/scheduler";

const DB_TIMEOUT_MS = 3000;

// Both are public, so they say only whether the part works.

/** The Docker health check. A proxy may stop routing to an unhealthy container. */
export async function healthResponse(): Promise<Response> {
  return statusResponse(await databaseResponds());
}

/** Kept apart so that a stuck scheduler does not take the UI down. */
export function schedulerHealthResponse(): Response {
  return statusResponse(hasRecentTick());
}

function statusResponse(healthy: boolean): Response {
  return new Response(healthy ? "ok" : "unavailable", {
    status: healthy ? 200 : 503,
    headers: { "cache-control": "no-store" },
  });
}

async function databaseResponds(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), DB_TIMEOUT_MS);
  });
  const query = db.execute(sql`SELECT 1`).then(
    () => true,
    (err) => {
      console.error("[health] Database check failed:", redactDbError(err));
      return false;
    },
  );
  try {
    return await Promise.race([query, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
