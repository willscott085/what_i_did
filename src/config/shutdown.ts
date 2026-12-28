import { db } from "~/db";
import { stopScheduler } from "~/features/schedules/scheduler";

/** Docker kills the container 10 s after SIGTERM. */
const FORCE_EXIT_MS = 9000;

const active = new Set<Promise<unknown>>();

export async function trackRequest<T>(run: () => Promise<T>): Promise<T> {
  const request = run();
  active.add(request);
  try {
    return await request;
  } finally {
    active.delete(request);
  }
}

/**
 * On SIGTERM the HTTP server stops accepting connections by itself. Finish the
 * scheduler tick and running requests, close the database, and let the process
 * exit once the last connection is done.
 */
export function registerShutdown(): void {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => void shutdown(signal));
  }
}

async function shutdown(signal: string): Promise<void> {
  console.info(`[shutdown] ${signal} received`);
  setTimeout(() => {
    console.error("[shutdown] Timed out, exiting now");
    process.exit(1);
  }, FORCE_EXIT_MS).unref();

  try {
    await stopScheduler();
    while (active.size > 0) await Promise.allSettled(active);
    await db.$client.end();
    console.info("[shutdown] Scheduler stopped and database closed");
  } catch (err) {
    console.error("[shutdown] Failed:", err);
    process.exit(1);
  }
}
