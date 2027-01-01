import { and, desc, eq, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "~/db";
import { redactDbError } from "~/db/errors";
import { agentCalls, agentChanges } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import type { Executor } from "~/features/items/server";

/** The actor of an undo. Agents have a client ID, or are `user`. */
export const OWNER = "owner";
export const DAY_MS = 24 * 60 * 60_000;
const KEEP_MS = 30 * DAY_MS;
export const HISTORY_BYTES = 500 * 1024 * 1024;
/** For each change, on top of its values. */
const ROW_BYTES = 150;

/**
 * One agent write, undo or clean-up at a time, until the transaction ends. The
 * owner's own writes do not take this lock.
 */
export async function lockHistory(tx: Executor) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(1401)`);
}

/**
 * Record every change that the rest of this transaction makes, under a new
 * call. The database does the recording: see `agent_journal()` in the
 * migrations. The setting ends with the transaction.
 */
export async function startCall(
  tx: Executor,
  call: { tool: string; actor: string; undoes?: string[] },
): Promise<string> {
  const id = `cal_${crypto.randomUUID()}`;
  await tx.insert(agentCalls).values({
    ...call,
    id,
    userId: DEFAULT_USER_ID,
    date: new Date().toISOString(),
  });
  await tx.execute(sql`SELECT set_config('app.agent_call', ${id}, true)`);
  return id;
}

/**
 * Store the size of a call's changes. Fails if the transaction stopped being
 * recorded under this call, as its changes would be missing from the history.
 */
export async function finishCall(tx: Executor, callId: string) {
  const finished = await tx
    .update(agentCalls)
    .set({
      // The size on disk, so after compression.
      size: sql`(SELECT COALESCE(SUM(${ROW_BYTES}::int
          + COALESCE(pg_column_size(${agentChanges.oldValues}), 0)
          + COALESCE(pg_column_size(${agentChanges.newValues}), 0)), 0)
        FROM ${agentChanges} WHERE ${agentChanges.callId} = ${callId})`,
    })
    .where(
      and(
        eq(agentCalls.id, callId),
        sql`current_setting('app.agent_call', true) = ${callId}`,
      ),
    )
    .returning({ id: agentCalls.id });
  if (finished.length === 0) {
    throw new Error("The changes of this call were not recorded");
  }
}

/**
 * Forget the calls before a date. They can no longer be undone. Takes away
 * whole calls, oldest first, so that what is left is still complete.
 */
export async function deleteHistoryBefore(date: string, executor?: Executor) {
  const run = async (tx: Executor) => {
    await lockHistory(tx);
    const deleted = await tx
      .delete(agentCalls)
      .where(
        and(eq(agentCalls.userId, DEFAULT_USER_ID), lt(agentCalls.date, date)),
      )
      .returning({ id: agentCalls.id });
    return deleted.length;
  };
  return executor ? run(executor) : db.transaction(run);
}

export async function deleteExpiredHistory(executor?: Executor) {
  const expiry = new Date(Date.now() - KEEP_MS).toISOString();
  return deleteHistoryBefore(expiry, executor);
}

/** At start-up. A failure must not stop the app. */
export async function cleanUpHistory() {
  try {
    const deleted = await deleteExpiredHistory();
    if (deleted) console.info(`[agents] Deleted ${deleted} old call(s)`);
  } catch (err) {
    console.error("[agents] Deleting old calls failed:", redactDbError(err));
  }
}

/**
 * The calls that are undone now, each with the undo that did it. A call is not
 * in here if its undo was itself undone.
 */
export async function fetchUndoneBy(
  executor: Executor,
): Promise<Map<string, string>> {
  const undos = await executor
    .select({ id: agentCalls.id, undoes: agentCalls.undoes })
    .from(agentCalls)
    .where(
      and(eq(agentCalls.userId, DEFAULT_USER_ID), isNotNull(agentCalls.undoes)),
    )
    .orderBy(desc(agentCalls.position));

  const undoneBy = new Map<string, string>();
  for (const { id, undoes } of undos) {
    // Only a later undo can undo this one, and those are done.
    if (undoneBy.has(id)) continue;
    for (const callId of undoes ?? []) undoneBy.set(callId, id);
  }
  return undoneBy;
}
