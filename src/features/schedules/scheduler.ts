import { and, eq, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { db } from "~/db";
import { redactDbError } from "~/db/errors";
import { items, schedules } from "~/db/schema";
import { sendPendingDeliveries } from "./deliveries";
import { fireScheduleImpl } from "./fire-impl";

const POLL_INTERVAL_MS = 30_000;
/** Several polls, since a tick can wait on push timeouts. */
const RECENT_TICK_MS = 3 * 60_000;
const HEALTH_LOG_INTERVAL = 100; // Log health every N ticks (~50 min)
let started = false;
let stopped = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let watchdog: ReturnType<typeof setInterval> | null = null;
let tickCount = 0;
let lastTickAt = 0;
let currentLoop: Promise<void> = Promise.resolve();

/**
 * Kick off the server-side scheduler. Safe to call many times — only the
 * first invocation wires up the loop.
 *
 * On each tick, any active/snoozed schedule whose effective fire time has
 * elapsed is fired (task clone + history entry + queued notification), then
 * queued notifications are sent. Missed schedules during downtime fire
 * immediately on the next tick.
 *
 * Implementation note: we use a self-scheduling `setTimeout` loop rather
 * than `setInterval` to guarantee a tick cannot start while the previous
 * one is still running.
 */
export function startScheduler(): void {
  if (started) return;
  started = true;
  stopped = false;
  console.info(
    `[scheduler] Starting — polling every ${POLL_INTERVAL_MS / 1000}s`,
  );
  // Runs beside the loop, so it also reports a tick that never finishes.
  const startedAt = Date.now();
  watchdog = setInterval(() => {
    if (Date.now() - (lastTickAt || startedAt) < RECENT_TICK_MS) return;
    console.error(
      `[scheduler] Stale: no successful tick in ${RECENT_TICK_MS / 60_000} minutes`,
    );
  }, POLL_INTERVAL_MS);
  // Fire immediately on boot so schedules missed during downtime catch up
  currentLoop = loop();
}

/** Resolves once a tick in progress has finished. */
export async function stopScheduler(): Promise<void> {
  stopped = true;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (watchdog) {
    clearInterval(watchdog);
    watchdog = null;
  }
  started = false;
  await currentLoop;
}

export function hasRecentTick(): boolean {
  return Date.now() - lastTickAt < RECENT_TICK_MS;
}

async function loop(): Promise<void> {
  if (stopped) return;
  try {
    if (await runTick()) lastTickAt = Date.now();
    tickCount++;
    if (tickCount % HEALTH_LOG_INTERVAL === 0) {
      console.info(`[scheduler] Health: ${tickCount} ticks completed`);
    }
  } catch (err) {
    // runTick already logs — belt-and-braces so a throw can't kill the loop
    console.error("[scheduler] Unhandled tick error:", redactDbError(err));
  }
  if (stopped) return;
  timer = setTimeout(() => {
    currentLoop = loop();
  }, POLL_INTERVAL_MS);
}

/** Resolves to false if firing or sending failed. */
export async function runTick(): Promise<boolean> {
  let succeeded = true;
  try {
    await fireDueSchedules();
  } catch (err) {
    succeeded = false;
    console.error("[scheduler] Firing failed:", redactDbError(err));
  }
  try {
    await sendPendingDeliveries();
  } catch (err) {
    succeeded = false;
    console.error(
      "[scheduler] Sending notifications failed:",
      redactDbError(err),
    );
  }
  return succeeded;
}

async function fireDueSchedules(): Promise<void> {
  const now = new Date().toISOString();

  const due = await db
    .select({
      id: schedules.id,
      itemId: schedules.itemId,
      status: schedules.status,
      userId: items.userId,
    })
    .from(schedules)
    .innerJoin(items, eq(items.id, schedules.itemId))
    .where(
      and(
        inArray(schedules.status, ["active", "snoozed"]),
        or(
          and(eq(schedules.status, "active"), lte(schedules.reminderTime, now)),
          and(
            eq(schedules.status, "snoozed"),
            isNotNull(schedules.snoozedUntil),
            lte(sql`${schedules.snoozedUntil}`, now),
          ),
        ),
      ),
    );

  if (due.length === 0) return;

  console.info(`[scheduler] Firing ${due.length} due schedule(s)`);

  let failed = 0;
  for (const row of due) {
    try {
      const result = await fireScheduleImpl(row.id, row.userId);
      console.info(`[scheduler] Fired ${row.id} fired=${result.fired}`);
    } catch (err) {
      failed++;
      console.error(
        `[scheduler] Failed on schedule ${row.id}:`,
        redactDbError(err),
      );
    }
  }
  // Thrown after the loop, so one bad schedule does not hold up the rest.
  if (failed) throw new Error(`${failed} of ${due.length} schedule(s) failed`);
}
