import { and, eq, gt, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { trackRequest } from "~/config/shutdown";
import { db } from "~/db";
import { redactDbError } from "~/db/errors";
import { agentCalls, agentChanges, items, schedules } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import type { Executor } from "~/features/items/server";
import { ToolError } from "~/features/mcp/tool";
import { sendPushNotification } from "~/features/schedules/push";
import {
  DAY_MS,
  deleteExpiredHistory,
  finishCall,
  lockHistory,
  OWNER,
  startCall,
} from "./history";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const CALLS_PER_MINUTE = 60;
const CALLS_PER_DAY = 1000;
const DELETIONS_PER_HOUR = 50;
const HISTORY_BYTES = 500 * 1024 * 1024;
const REPEATING_REMINDERS = 50;

class LimitError extends ToolError {}

/**
 * The only way for a tool to change data. Runs `write` in a transaction that
 * the database records, so that the owner can undo it. All of it is rolled back
 * if it fails, goes over a limit, or cannot be recorded.
 */
export async function agentWrite<T>(
  { tool, actor }: { tool: string; actor: string },
  write: (tx: Executor) => Promise<T>,
): Promise<{ callId: string; result: T }> {
  // The limits skip the owner.
  if (actor === OWNER) throw new Error("An agent cannot act as the owner");

  try {
    return await db.transaction(async (tx) => {
      await lockHistory(tx);
      await deleteExpiredHistory(tx);
      await checkCalls(tx);
      const repeating = await countRepeating(tx);

      const callId = await startCall(tx, { tool, actor });
      const result = await write(tx);
      await finishCall(tx, callId);

      await checkHistorySize(tx);
      await checkDeletions(tx);
      await checkRepeating(tx, repeating);
      return { callId, result };
    });
  } catch (err) {
    if (err instanceof LimitError) {
      console.warn(`[agents] ${tool} by ${actor} rolled back: ${err.message}`);
      notifyOwner();
    }
    throw err;
  }
}

// ─── Limits ──────────────────────────────────────────────────────────

const since = (ms: number) => new Date(Date.now() - ms).toISOString();
const byAgents = and(
  eq(agentCalls.userId, DEFAULT_USER_ID),
  ne(agentCalls.actor, OWNER),
);

async function checkCalls(tx: Executor) {
  const [{ lastMinute, lastDay }] = await tx
    .select({
      lastMinute:
        sql`COUNT(*) FILTER (WHERE ${agentCalls.date} > ${since(MINUTE_MS)})`.mapWith(
          Number,
        ),
      lastDay: sql`COUNT(*)`.mapWith(Number),
    })
    .from(agentCalls)
    .where(and(byAgents, gt(agentCalls.date, since(DAY_MS))));

  if (lastMinute >= CALLS_PER_MINUTE) {
    throw new LimitError(
      `Too many changes: at most ${CALLS_PER_MINUTE} a minute. Wait a minute, then try again.`,
    );
  }
  if (lastDay >= CALLS_PER_DAY) {
    throw new LimitError(
      `Too many changes: at most ${CALLS_PER_DAY} a day. Try again tomorrow.`,
    );
  }
  // Before the write too, so that a full history does not grow and shrink.
  await checkHistorySize(tx);
}

/** Counts undos as well: they take the same space. */
async function checkHistorySize(tx: Executor) {
  const [{ bytes }] = await tx
    .select({
      bytes: sql`COALESCE(SUM(${agentCalls.size}), 0)`.mapWith(Number),
    })
    .from(agentCalls);

  if (bytes >= HISTORY_BYTES) {
    throw new LimitError(
      "The history of agent changes is full. Only the owner can free space.",
    );
  }
}

async function checkDeletions(tx: Executor) {
  const [{ deletions }] = await tx
    .select({ deletions: sql`COUNT(*)`.mapWith(Number) })
    .from(agentChanges)
    .innerJoin(agentCalls, eq(agentCalls.id, agentChanges.callId))
    .where(
      and(
        byAgents,
        gt(agentCalls.date, since(HOUR_MS)),
        eq(agentChanges.operation, "delete"),
        inArray(agentChanges.tableName, ["items", "tags", "schedules"]),
      ),
    );

  if (deletions > DELETIONS_PER_HOUR) {
    throw new LimitError(
      `Too many deletions: at most ${DELETIONS_PER_HOUR} items, tags and reminders an hour, with the subtasks and reminders of what you delete. Nothing was deleted by this call.`,
    );
  }
}

/** Snoozed ones too: they are active again once they fire. */
async function countRepeating(tx: Executor): Promise<number> {
  const [{ count }] = await tx
    .select({ count: sql`COUNT(*)`.mapWith(Number) })
    .from(schedules)
    .innerJoin(items, eq(items.id, schedules.itemId))
    .where(
      and(
        eq(items.userId, DEFAULT_USER_ID),
        inArray(schedules.status, ["active", "snoozed"]),
        isNotNull(schedules.rrule),
      ),
    );
  return count;
}

async function checkRepeating(tx: Executor, before: number) {
  const count = await countRepeating(tx);
  if (count > REPEATING_REMINDERS && count > before) {
    throw new LimitError(
      `Too many repeating reminders: an agent can add one only while there are fewer than ${REPEATING_REMINDERS}.`,
    );
  }
}

// ─── Notice to the owner ─────────────────────────────────────────────

let lastNotice = 0;

/** At most one an hour. Not awaited: the agent should not wait for it. */
function notifyOwner() {
  if (Date.now() - lastNotice < HOUR_MS) return;
  lastNotice = Date.now();

  trackRequest(() =>
    sendPushNotification(DEFAULT_USER_ID, {
      title: "An agent reached a limit",
      body: "Its last change was not saved.",
      url: "/",
      tag: "agent-limit",
    }),
  ).catch((err) => console.error("[agents] Push failed:", redactDbError(err)));
}
