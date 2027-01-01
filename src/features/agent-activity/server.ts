// For the owner only. Server functions need the main app's Access audience, so
// no agent's token reaches them, and no tool may call them: an agent must not
// control its own safety net.
import { createServerFn } from "@tanstack/react-start";
import z from "zod";
import { db } from "~/db";
import { readsByClient } from "~/features/mcp/reads";
import { idString } from "~/utils/validation";
import { historyBytes, listCalls, previewSince } from "./activity";
import { DAY_MS, deleteHistoryBefore, HISTORY_BYTES } from "./history";
import { undoCalls } from "./undo";

export const fetchAgentActivity = createServerFn({ method: "GET" })
  .validator(z.object({ before: z.number().int().positive().optional() }))
  .handler(({ data }) => listCalls(db, data.before));

export const fetchAgentStatus = createServerFn({ method: "GET" }).handler(
  async () => ({
    reads: readsByClient(),
    bytes: await historyBytes(db),
    maxBytes: HISTORY_BYTES,
  }),
);

export const fetchUndoPreview = createServerFn({ method: "GET" })
  .validator(z.object({ since: idString }))
  .handler(({ data }) => previewSince(db, data.since));

export const undoAgentCalls = createServerFn({ method: "POST" })
  .validator(
    z.object({
      ids: z.array(idString).min(1).max(100_000),
      /** The `token` of the conflicts that the owner saw. */
      force: z.string().max(64).optional(),
    }),
  )
  .handler(({ data }) => {
    console.info(`[agents] Owner undoes ${data.ids.length} call(s)`);
    return undoCalls(data.ids, { force: data.force });
  });

export const deleteAgentHistory = createServerFn({ method: "POST" })
  .validator(
    z.object({
      olderThanDays: z.union([z.literal(0), z.literal(1), z.literal(7)]),
    }),
  )
  .handler(async ({ data }) => {
    const date = new Date(Date.now() - data.olderThanDays * DAY_MS);
    // A call can be as new as this very millisecond.
    if (data.olderThanDays === 0) date.setTime(date.getTime() + 1);
    const deleted = await deleteHistoryBefore(date.toISOString());
    console.info(`[agents] Owner deleted ${deleted} call(s) from the history`);
    return { deleted };
  });
