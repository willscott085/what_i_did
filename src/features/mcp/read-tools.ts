import { sql } from "drizzle-orm";
import z from "zod";
import { db } from "~/db";
import { getItem, searchItems } from "~/features/items/operations";
import type { Executor } from "~/features/items/server";
import { fetchNotes } from "~/features/notes/operations";
import {
  fetchSchedules,
  fetchSchedulesForItem,
} from "~/features/schedules/operations";
import { fetchTags } from "~/features/tags/operations";
import {
  fetchBacklogTasks,
  fetchTasksByTag,
  fetchTasksForDate,
  type ListOptions,
} from "~/features/tasks/operations";
import { TEXT_MAX, idString, isoDate } from "~/utils/validation";
import {
  contentVersion,
  cut,
  partToken,
  preview,
  PREVIEW_FETCH,
  toItem,
  toReminder,
  toTag,
} from "./results";
import { addTool, ToolError, type ToolContext } from "./tool";

const PAGE_SIZE = 50;
const CONTENT_MAX = 50_000;

const annotations = { readOnlyHint: true, openWorldHint: false };
const page = z
  .int()
  .min(1)
  .max(100_000)
  .default(1)
  .describe("The `nextPage` of the last result");

/** The tools that only read. */
export function addReadTools(context: ToolContext) {
  addTool(
    context,
    "list_tasks",
    {
      title: "List tasks",
      description:
        "List the top-level tasks of a day, of the Backlog (tasks without a date) or of a tag, in the owner's order. Today includes overdue tasks. Call get_item for subtasks.",
      inputSchema: z.strictObject({
        view: z.enum(["day", "backlog", "tag"]),
        date: isoDate.optional().describe("For `day`. Default: today"),
        tagId: idString.optional().describe("Required for `tag`"),
        includeCompleted: z.boolean().default(false),
        page,
      }),
      annotations,
    },
    ({ includeCompleted, page, ...list }, today) =>
      readOnly(async (tx) => {
        const found = await listTasks(tx, list, today, context.timeZone, {
          ...windowOf(page),
          openOnly: !includeCompleted,
          contentMax: PREVIEW_FETCH,
        });
        const { rows, nextPage } = pageOf(found, page);

        return {
          tasks: rows.map((task) => ({
            id: task.id,
            title: task.title,
            ...preview(task.notes),
            date: task.startDate,
            dateCompleted: task.dateCompleted,
            tags: task.tags,
            subtaskCount: Number(task.subtaskCount),
            completedSubtaskCount: Number(task.completedSubtaskCount),
          })),
          nextPage,
        };
      }),
  );

  addTool(
    context,
    "list_notes",
    {
      title: "List notes",
      description:
        "List notes, newest edit first, all of them or those of a date or tag.",
      inputSchema: z.strictObject({
        date: isoDate.optional(),
        tagId: idString.optional(),
        page,
      }),
      annotations,
    },
    ({ date, tagId, page }) =>
      readOnly(async (tx) => {
        if (tagId && !(await fetchTags(tx)).some((tag) => tag.id === tagId)) {
          throw new ToolError("No tag has this `tagId`");
        }
        const { notes, totalPages } = await fetchNotes(tx, {
          date,
          tagIds: tagId ? [tagId] : undefined,
          page,
          limit: PAGE_SIZE,
          contentMax: PREVIEW_FETCH,
        });

        return {
          notes: notes.map((note) => ({
            id: note.id,
            title: note.title,
            ...preview(note.content),
            date: note.date,
            dateUpdated: note.dateUpdated,
            tags: note.tags,
          })),
          nextPage: page < totalPages ? page + 1 : null,
        };
      }),
  );

  addTool(
    context,
    "list_reminders",
    {
      title: "List reminders",
      description:
        "List active and snoozed reminders, next first. A snoozed one fires at `snoozedUntil` instead of `remindAt`.",
      inputSchema: z.strictObject({ page }),
      annotations,
    },
    ({ page }) =>
      readOnly(async (tx) => {
        const found = await fetchSchedules(tx, {
          ...windowOf(page),
          contentMax: PREVIEW_FETCH,
        });
        const { rows, nextPage } = pageOf(found, page);

        return {
          reminders: rows.map((schedule) => ({
            ...toReminder(schedule),
            itemId: schedule.itemId,
            itemType: schedule.itemType,
            title: schedule.itemTitle,
            ...preview(schedule.itemContent),
          })),
          nextPage,
        };
      }),
  );

  addTool(
    context,
    "list_tags",
    {
      title: "List tags",
      description: "List tags, newest edit first.",
      inputSchema: z.strictObject({
        includeArchived: z.boolean().default(false),
        page,
      }),
      annotations,
    },
    ({ includeArchived, page }) =>
      readOnly(async (tx) => {
        const found = await fetchTags(tx, {
          ...windowOf(page),
          activeOnly: !includeArchived,
        });
        const { rows, nextPage } = pageOf(found, page);

        return {
          tags: rows.map(toTag),
          nextPage,
        };
      }),
  );

  addTool(
    context,
    "search_items",
    {
      title: "Search",
      description:
        "Search the title, content and keywords of tasks, notes and events (stand-alone reminders), best match first. Includes completed tasks and subtasks.",
      inputSchema: z.strictObject({
        query: z.string().min(1).max(TEXT_MAX),
        type: z.enum(["task", "note", "event"]).optional(),
        page,
      }),
      annotations,
    },
    ({ query, type, page }) =>
      readOnly(async (tx) => {
        const found = await searchItems(tx, {
          query,
          type,
          limit: PAGE_SIZE + 1,
          offset: (page - 1) * PAGE_SIZE,
          contentMax: PREVIEW_FETCH,
        });

        return {
          items: found.slice(0, PAGE_SIZE).map(toItem),
          nextPage: found.length > PAGE_SIZE ? page + 1 : null,
        };
      }),
  );

  addTool(
    context,
    "get_item",
    {
      title: "Get an item",
      description:
        "Get a task, note or event with its content, tags, subtasks and reminders. Long content comes in parts: if `nextOffset` is not null, pass it as `offset`, with the `partToken`, for the next one. The last part has the `contentVersion`, which update_item needs to replace the content.",
      inputSchema: z.strictObject({
        id: idString,
        offset: z.int().min(0).default(0),
        partToken: z
          .string()
          .max(100)
          .optional()
          .describe("Required with `offset`: from the part before"),
      }),
      annotations,
    },
    ({ id, offset, partToken: token }) =>
      readOnly(async (tx) => {
        const item = await getItem(tx, { id });
        if (!item) throw new ToolError("No item has this `id`");
        // So that parts of two versions cannot pass for one text.
        if (offset > 0 && token !== partToken(item.content, offset)) {
          throw new ToolError(
            "The content has changed, or `offset` and `partToken` are not from the last part. Start again without them.",
          );
        }
        const reminders = await fetchSchedulesForItem(tx, { itemId: id });
        const content = item.content?.slice(offset) ?? null;
        const part = content && cut(content, CONTENT_MAX);
        const nextOffset =
          content && part && part.length < content.length
            ? offset + part.length
            : null;

        return {
          id: item.id,
          type: item.type,
          title: item.title,
          content: part,
          nextOffset,
          ...(nextOffset === null
            ? { contentVersion: contentVersion(item.content) }
            : { partToken: partToken(item.content, nextOffset) }),
          date: item.date,
          dateCompleted: item.dateCompleted,
          parentTaskId: item.parentItemId,
          dateCreated: item.dateCreated,
          dateUpdated: item.dateUpdated,
          tags: item.tags,
          subtasks: item.subtasks.map((subtask) => ({
            id: subtask.id,
            title: subtask.title,
            ...preview(subtask.content),
            dateCompleted: subtask.dateCompleted,
          })),
          reminders: reminders.map(toReminder),
        };
      }),
  );
}

/** The tasks of a list, in its order. Today has the overdue ones, last. */
export async function listTasks(
  tx: Executor,
  {
    view,
    date,
    tagId,
  }: { view: "day" | "backlog" | "tag"; date?: string; tagId?: string },
  today: string,
  timeZone: string,
  options: ListOptions = {},
) {
  if (date && view !== "day") {
    throw new ToolError("`date` is only for the view `day`");
  }
  if (tagId && view !== "tag") {
    throw new ToolError("`tagId` is only for the view `tag`");
  }

  if (view === "backlog") return fetchBacklogTasks(tx, options);
  if (view === "tag") {
    if (!tagId) throw new ToolError("The view `tag` needs a `tagId`");
    const { tag, tasks } = await fetchTasksByTag(tx, { tagId }, options);
    if (!tag) throw new ToolError("No tag has this `tagId`");
    return tasks;
  }
  const day = date ?? today;
  return fetchTasksForDate(
    tx,
    { date: day, includeOverdue: day === today },
    timeZone,
    options,
  );
}

/** Postgres refuses any write in here, whatever a tool does by mistake. */
function readOnly<T>(run: (tx: Executor) => Promise<T>): Promise<T> {
  return db.transaction(
    async (tx) => {
      // A slow query must not keep its connection.
      await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
      return run(tx);
    },
    { accessMode: "read only" },
  );
}

/** The rows of a page, and one more, which shows that there is a next one. */
function windowOf(page: number) {
  return { limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE };
}

/** `found` is what `windowOf` reads. */
function pageOf<T>(found: T[], page: number) {
  return {
    rows: found.slice(0, PAGE_SIZE),
    nextPage: found.length > PAGE_SIZE ? page + 1 : null,
  };
}
