import { and, eq, sql } from "drizzle-orm";
import z from "zod";
import { items, schedules } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import { agentWrite } from "~/features/agent-activity/agent-write";
import { getItem } from "~/features/items/operations";
import { setTags, type Executor } from "~/features/items/server";
import {
  createNote,
  deleteNote,
  fetchNotesForDate,
  reorderNotes,
  updateNote,
} from "~/features/notes/operations";
import {
  createEventWithSchedule,
  createSchedule,
  deleteSchedule,
  dismissSchedule,
  fetchSchedulesForItem,
  snoozeSchedule,
  updateReminderItem,
  updateSchedule,
} from "~/features/schedules/operations";
import type { Schedule } from "~/features/schedules/types";
import { rruleString } from "~/features/schedules/validation";
import {
  createTag,
  deleteTag,
  fetchTags,
  updateTag,
} from "~/features/tags/operations";
import {
  createTask,
  deleteTask,
  moveTaskToDate,
  reorderTasks,
  reorderTasksInTag,
  updateTask,
} from "~/features/tasks/operations";
import { fromWallClock, instantInZone } from "~/utils/time-zone";
import {
  NOTE_CONTENT_MAX,
  TEXT_MAX,
  idString,
  isoDate,
  tagIdList,
  titleString,
} from "~/utils/validation";
import { listTasks } from "./read-tools";
import { contentVersion, toItem, toReminder, toTag } from "./results";
import { addTool, ToolError, type ToolContext } from "./tool";

const REORDER_MAX = 1000;

const adds = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};
const changes = { ...adds, destructiveHint: true };

const title = titleString.trim().min(1);
const tagName = z.string().min(1).max(50).trim().min(1);
const tagDescription = z.string().max(500);
/** Strict, as the app puts it in a style attribute. */
const tagColor = z
  .string()
  .max(50)
  .regex(/^(#[0-9a-f]{3,8}|[a-z]+)$/i, "Must be like #3b82f6 or `red`");
const tagIds = tagIdList.max(20).describe("Ids from list_tags");
const repeat = rruleString.describe(
  "An RRULE with FREQ and, if needed, INTERVAL, BYDAY, UNTIL or COUNT, such as FREQ=WEEKLY;BYDAY=MO",
);
const createsTask = z
  .boolean()
  .describe("Also add a task with the same title each time it fires");

// No JSON Schema format: `date-time` would rule out a time without an offset.
const isoTimes = [
  z.iso.datetime({ local: true, offset: true }),
  // With `offset`, the one above wants seconds before the offset.
  z.iso.datetime({ offset: true, precision: -1 }),
];
const remindAt = z
  .string()
  .max(40)
  .refine(
    (value) => isoTimes.some((time) => time.safeParse(value).success),
    {
      message:
        "Must be like 2027-03-01T09:00, 2027-03-01T09:00+01:00 or 2027-03-01T09:00Z",
    },
  );

/** The tools that change data. Only for a server that allows it. */
export function addWriteTools(context: ToolContext) {
  const { timeZone } = context;
  const time = remindAt.describe(
    `In the future, such as 2027-03-01T09:00. In ${timeZone}, unless it has an offset`,
  );

  /**
   * Add a tool whose whole run is one `agentWrite`, so that it is limited,
   * recorded and can be undone.
   */
  function addWriteTool<Input extends z.ZodObject>(
    name: string,
    config: Parameters<typeof addTool<Input>>[2],
    run: (
      tx: Executor,
      input: z.output<Input>,
      today: string,
    ) => Promise<object>,
  ) {
    addTool(context, name, config, async (input, today) => {
      const { callId, result } = await agentWrite(
        { tool: name, actor: context.actor },
        async (tx) => {
          // A slow query must not keep its connection, nor the history's lock.
          await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
          return run(tx, input, today);
        },
      );
      return { callId, ...result };
    });
  }

  // ─── Tasks and notes ───────────────────────────────────────────────

  addWriteTool(
    "create_task",
    {
      title: "Create a task",
      description:
        "Add a task at the end of the list of a day, or of the Backlog if it has no `date`. With `parentTaskId` it is a subtask.",
      inputSchema: z.strictObject({
        title,
        content: z.string().max(TEXT_MAX).optional(),
        date: isoDate.optional().describe("Not for a subtask"),
        tagIds: tagIds.optional(),
        parentTaskId: idString
          .optional()
          .describe("A task that is not a subtask itself"),
      }),
      annotations: adds,
    },
    async (tx, { title, content, date, tagIds, parentTaskId }) => {
      if (parentTaskId) {
        if (date) throw new ToolError("A subtask has no `date` of its own");
        const parent = await getItem(tx, { id: parentTaskId });
        if (parent?.type !== "task" || parent.parentItemId) {
          throw new ToolError(
            "`parentTaskId` must be the id of a task that is not a subtask",
          );
        }
      }
      const { id } = await createTask(tx, {
        title,
        notes: content || undefined,
        startDate: date,
        parentTaskId,
        tagIds: await checkTags(tx, tagIds),
      });
      return { item: await readItem(tx, id, content) };
    },
  );

  addWriteTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Add a note, in Markdown. With a `date` it shows on that day.",
      inputSchema: z.strictObject({
        content: z.string().min(1).max(NOTE_CONTENT_MAX),
        title: title.optional(),
        date: isoDate.optional(),
        tagIds: tagIds.optional(),
      }),
      annotations: adds,
    },
    async (tx, { content, title, date, tagIds }) => {
      if (!content.trim()) throw new ToolError("A note needs `content`");
      const { id } = await createNote(tx, {
        content,
        title,
        date,
        tagIds: await checkTags(tx, tagIds),
      });
      return { item: await readItem(tx, id, content) };
    },
  );

  addWriteTool(
    "update_item",
    {
      title: "Update an item",
      description:
        "Change a task, a note or the text of a stand-alone reminder (an event). Only the fields that you pass change. To replace `content`, first read all of it with get_item and pass its `contentVersion`. To add to it, use `appendContent` instead.",
      inputSchema: z.strictObject({
        id: idString.describe("Of an item, not of a reminder"),
        title: title
          .nullable()
          .optional()
          .describe("Null removes it, only from a note"),
        content: z
          .string()
          .max(NOTE_CONTENT_MAX)
          .nullable()
          .optional()
          .describe("Replaces all of it. Null clears it, but not for a note"),
        contentVersion: idString
          .optional()
          .describe(
            "Required with `content`: from get_item, or from your last write of it",
          ),
        appendContent: z
          .string()
          .min(1)
          .max(NOTE_CONTENT_MAX)
          .optional()
          .describe(
            "Added to the end as it is, so start it with a line break if needed",
          ),
        date: isoDate
          .nullable()
          .optional()
          .describe(
            "For a top-level task or a note. Null moves a task to the Backlog. A new date for a completed task also becomes its day of completion, or opens it again if it is in the future",
          ),
        completed: z
          .boolean()
          .optional()
          .describe("For a task. True completes it now, false opens it again"),
        tagIds: tagIds.optional().describe("Replaces the whole list"),
      }),
      annotations: changes,
    },
    async (tx, { id, ...input }, today) => {
      const { contentVersion: version, appendContent, ...fields } = input;
      if (
        appendContent === undefined &&
        Object.values(fields).every((value) => value === undefined)
      ) {
        throw new ToolError("Nothing to change");
      }

      // Locked, so that an edit by the owner cannot get lost in between.
      await lockItem(tx, id);
      const stored = await getItem(tx, { id });
      if (!stored) throw new ToolError("No item has this `id`");

      if (fields.content !== undefined && !version) {
        throw new ToolError(
          "`content` needs the `contentVersion` of get_item, which comes with the last part of the content",
        );
      }
      if (version && version !== contentVersion(stored.content)) {
        throw new ToolError(
          "`contentVersion` is not that of the content now. Read all of it again with get_item, then decide what to change.",
        );
      }
      const content = newContent(stored, fields.content, appendContent);
      const { title, date, completed } = fields;
      const tagIds = await checkTags(tx, fields.tagIds);

      if (stored.type !== "task" && completed !== undefined) {
        throw new ToolError("`completed` is only for tasks");
      }
      if (stored.type !== "note" && title === null) {
        throw new ToolError("Only a note can be without a `title`");
      }
      if (stored.type === "event") {
        if (date !== undefined) {
          throw new ToolError(
            "An event has no `date`. Change its time with update_reminder.",
          );
        }
        if (title !== undefined || content !== undefined) {
          await updateReminderItem(tx, {
            itemId: id,
            title: title ?? undefined,
            content,
          });
        }
        if (tagIds)
          await tx.transaction((nested) => setTags(nested, id, tagIds));
      } else if (stored.type === "note") {
        await updateNote(tx, {
          id,
          title,
          content: content ?? undefined,
          date,
          tagIds,
        });
      } else {
        if (stored.parentItemId && date) {
          throw new ToolError("A subtask has no `date` of its own");
        }
        const moves = date !== undefined && date !== stored.date;
        // Goes to the end of the other list, as in the app.
        if (moves) await moveTaskToDate(tx, { taskId: id, date });
        await updateTask(tx, {
          id,
          title: title ?? undefined,
          notes: content,
          dateCompleted: newCompletion(
            stored.dateCompleted,
            completed,
            moves ? date : null,
            today,
          ),
          tagIds,
        });
      }
      // Not after an append: the agent may not have seen what it added to.
      return { item: await readItem(tx, id, fields.content) };
    },
  );

  /** When the task is completed after an update. Undefined for no change. */
  function newCompletion(
    stored: string | null,
    completed: boolean | undefined,
    newDate: string | null,
    today: string,
  ): string | null | undefined {
    if (completed === false) return null;
    if (!stored) return completed ? new Date().toISOString() : undefined;
    // It is completed already. See `useMoveTaskToDate`.
    if (!newDate) return undefined;
    if (newDate <= today) {
      return instantInZone(newDate, timeZone, { hour: 12 }).toISOString();
    }
    if (completed) {
      throw new ToolError("A completed task cannot move to a future `date`");
    }
    return null;
  }

  addWriteTool(
    "delete_item",
    {
      title: "Delete an item",
      description:
        "Delete a note, or a task with its subtasks, and their reminders. Also an event (stand-alone reminder) that has no reminder left to fire; while it has one, use delete_reminder.",
      inputSchema: z.strictObject({ id: idString }),
      annotations: changes,
    },
    async (tx, { id }) => {
      // Locked, so that it cannot get a reminder in between.
      await lockItem(tx, id);
      const item = await readItem(tx, id);
      if (item.type === "note") await deleteNote(tx, { noteId: id });
      else if (item.type === "task") await deleteTask(tx, { taskId: id });
      else {
        const reminders = await fetchSchedulesForItem(tx, { itemId: id });
        if (reminders.some(({ status }) => isPending(status))) {
          throw new ToolError(
            "This event has a reminder that is still to fire. Delete that with delete_reminder first.",
          );
        }
        await tx
          .delete(items)
          .where(and(eq(items.id, id), eq(items.userId, DEFAULT_USER_ID)));
      }
      return { deleted: item };
    },
  );

  addWriteTool(
    "reorder_items",
    {
      title: "Reorder a list",
      description:
        "Put the open tasks of a list, or the notes of a day, in a new order. Each tag has its own order. Today's overdue tasks always stay after the others.",
      inputSchema: z.strictObject({
        view: z
          .enum(["day", "backlog", "tag", "notes"])
          .describe("`notes` are the notes of a day"),
        date: isoDate
          .optional()
          .describe("For `day` and `notes`. Default: today"),
        tagId: idString.optional().describe("Required for `tag`"),
        ids: z
          .array(idString)
          .min(1)
          .max(REORDER_MAX)
          .describe(
            "Every open task of the list, also those on its next pages, or every note of the day",
          ),
      }),
      annotations: changes,
    },
    async (tx, { view, date, tagId, ids }, today) => {
      if (view === "notes") {
        if (tagId) throw new ToolError("`tagId` is only for the view `tag`");
        checkComplete(
          ids,
          await fetchNotesForDate(tx, { date: date ?? today }),
        );
        await reorderNotes(tx, { noteIds: ids });
        return { ids };
      }

      const tasks = await listTasks(tx, { view, date, tagId }, today, timeZone);
      checkComplete(
        ids,
        tasks.filter((task) => !task.dateCompleted),
      );
      if (tagId) await reorderTasksInTag(tx, { tagId, taskIds: ids });
      else await reorderTasks(tx, { taskIds: ids });
      return { ids };
    },
  );

  // ─── Reminders ─────────────────────────────────────────────────────

  addWriteTool(
    "create_reminder",
    {
      title: "Create a reminder",
      description:
        "Add a reminder that sends the owner a notification, either on an existing item (`itemId`) or stand-alone (`title`).",
      inputSchema: z.strictObject({
        itemId: idString.optional(),
        title: title.optional(),
        content: z
          .string()
          .max(TEXT_MAX)
          .optional()
          .describe("Only with `title`"),
        tagIds: tagIds.optional().describe("Only with `title`"),
        remindAt: time,
        repeat: repeat.optional(),
        createTask: createsTask.default(false),
      }),
      annotations: adds,
    },
    async (tx, { itemId, title, content, tagIds, ...input }) => {
      const timing = {
        reminderTime: futureTime(input.remindAt, timeZone),
        rrule: input.repeat,
        cloneOnFire: input.createTask,
      };
      if (itemId) {
        if ([title, content, tagIds].some((value) => value !== undefined)) {
          throw new ToolError(
            "`title`, `content` and `tagIds` are not for a reminder on an existing item",
          );
        }
        const item = await readItem(tx, itemId);
        const schedule = await createSchedule(
          tx,
          { itemId, ...timing },
          timeZone,
        );
        return { reminder: ofItem(schedule), item };
      }

      if (!title) throw new ToolError("Pass an `itemId` or a `title`");
      const { event, schedule } = await createEventWithSchedule(
        tx,
        {
          title,
          content: content || undefined,
          tagIds: await checkTags(tx, tagIds),
          ...timing,
        },
        timeZone,
      );
      return {
        reminder: ofItem(schedule),
        item: await readItem(tx, event.id),
      };
    },
  );

  addWriteTool(
    "update_reminder",
    {
      title: "Update a reminder",
      description:
        "Change when a reminder fires. A new `remindAt` ends a snooze. To change its text, use update_item with its `itemId`.",
      inputSchema: z.strictObject({
        id: idString.describe("Of a reminder, not of an item"),
        remindAt: time.optional(),
        repeat: repeat.nullable().optional().describe("Null means only once"),
        createTask: createsTask.optional(),
      }),
      annotations: changes,
    },
    async (tx, { id, remindAt, repeat, createTask }) => {
      if ([remindAt, repeat, createTask].every((v) => v === undefined)) {
        throw new ToolError("Nothing to change");
      }
      // A new time makes one that is done active again.
      await lockReminder(tx, id, { done: remindAt !== undefined });
      const schedule = await updateSchedule(
        tx,
        {
          id,
          reminderTime: remindAt && futureTime(remindAt, timeZone),
          rrule: repeat,
          cloneOnFire: createTask,
        },
        // Keeps the zone that it repeats in.
        null,
      );
      return { reminder: ofItem(schedule!) };
    },
  );

  addWriteTool(
    "snooze_reminder",
    {
      title: "Snooze a reminder",
      description: `Put a reminder off from now. \`tomorrow9am\` is in ${timeZone}.`,
      inputSchema: z.strictObject({
        id: idString,
        duration: z.enum(["5m", "15m", "1h", "tomorrow9am"]),
      }),
      annotations: changes,
    },
    async (tx, { id, duration }) => {
      await lockReminder(tx, id);
      const schedule = await snoozeSchedule(
        tx,
        { scheduleId: id, duration },
        timeZone,
      );
      return { reminder: ofItem(schedule!) };
    },
  );

  addWriteTool(
    "dismiss_reminder",
    {
      title: "Dismiss a reminder",
      description:
        "End a reminder. A repeating one skips to its next time instead.",
      inputSchema: z.strictObject({ id: idString }),
      annotations: changes,
    },
    async (tx, { id }) => {
      await lockReminder(tx, id);
      const schedule = await dismissSchedule(tx, { scheduleId: id });
      return { reminder: ofItem(schedule!) };
    },
  );

  addWriteTool(
    "delete_reminder",
    {
      title: "Delete a reminder",
      description:
        "Delete a reminder, with all its repeats. The item that it is on stays: delete_item removes an event that is no longer wanted.",
      inputSchema: z.strictObject({ id: idString }),
      annotations: changes,
    },
    async (tx, { id }) => {
      const schedule = await lockReminder(tx, id, { done: true });
      await deleteSchedule(tx, { scheduleId: id });
      return { deleted: ofItem(schedule) };
    },
  );

  // ─── Tags ──────────────────────────────────────────────────────────

  addWriteTool(
    "create_tag",
    {
      title: "Create a tag",
      description:
        "Add a tag. If one has this name already, returns that one as it is, and restores it if it is archived.",
      inputSchema: z.strictObject({
        name: tagName,
        description: tagDescription.optional(),
        color: tagColor.optional(),
      }),
      annotations: adds,
    },
    async (tx, { name, description, color }) => ({
      tag: toTag(
        await createTag(tx, {
          name,
          description: description || undefined,
          color,
        }),
      ),
    }),
  );

  addWriteTool(
    "update_tag",
    {
      title: "Update a tag",
      description:
        "Change a tag. Pinned tags show in the navigation. Archived ones are hidden, and items keep them.",
      inputSchema: z.strictObject({
        id: idString,
        name: tagName.optional(),
        description: tagDescription
          .nullable()
          .optional()
          .describe("Null clears it"),
        color: tagColor.optional(),
        pinned: z.boolean().optional(),
        archived: z.boolean().optional(),
      }),
      annotations: changes,
    },
    async (tx, { id, pinned, archived, ...input }) => {
      const { name, color } = input;
      const description = input.description === "" ? null : input.description;
      const isEdited = [name, description, color].some((v) => v !== undefined);
      if (!isEdited && pinned === undefined && archived === undefined) {
        throw new ToolError("Nothing to change");
      }

      const tags = await fetchTags(tx);
      const stored = tags.find((tag) => tag.id === id);
      if (!stored) throw new ToolError("No tag has this `id`");
      if (tags.some((tag) => tag.name === name && tag.id !== id)) {
        throw new ToolError("Another tag has this `name`");
      }

      // Pinning it again would move it to the end of the navigation.
      const pins = pinned !== undefined && pinned !== !!stored.datePinned;
      const archives =
        archived !== undefined && archived !== !!stored.dateArchived;
      if (!isEdited && !pins && !archives) return { tag: toTag(stored) };

      const tag = await updateTag(tx, {
        id,
        name,
        description,
        color,
        ...(pins && { pinned }),
        ...(archives && { archived }),
      });
      return { tag: toTag(tag) };
    },
  );

  addWriteTool(
    "delete_tag",
    {
      title: "Delete a tag",
      description:
        "Delete a tag and take it off its items. The items stay. To only hide it, archive it with update_tag.",
      inputSchema: z.strictObject({ id: idString }),
      annotations: changes,
    },
    async (tx, { id }) => {
      const tag = (await fetchTags(tx)).find((tag) => tag.id === id);
      if (!tag) throw new ToolError("No tag has this `id`");
      await deleteTag(tx, { id });
      return { deleted: toTag(tag) };
    },
  );
}

// ─── Checks and helpers ──────────────────────────────────────────────

/** With a `contentVersion` if the content is all of what the agent `sent`. */
async function readItem(tx: Executor, id: string, sent?: string | null) {
  const item = await getItem(tx, { id });
  if (!item) throw new ToolError("No item has this id");
  const isSent = sent !== undefined && (sent ?? "") === (item.content ?? "");
  return {
    ...toItem(item),
    ...(isSent && { contentVersion: contentVersion(item.content) }),
  };
}

async function lockItem(tx: Executor, id: string) {
  await tx
    .select({ id: items.id })
    .from(items)
    .where(and(eq(items.id, id), eq(items.userId, DEFAULT_USER_ID)))
    .for("update");
}

/** Whether a reminder with this status can still fire. */
function isPending(status: string) {
  return status === "active" || status === "snoozed";
}

/** Returns the ids once each. */
async function checkTags<T extends string[] | undefined>(
  tx: Executor,
  tagIds: T,
): Promise<T> {
  if (!tagIds?.length) return tagIds;
  const known = new Set((await fetchTags(tx)).map((tag) => tag.id));
  if (!tagIds.every((id) => known.has(id))) {
    throw new ToolError(
      "`tagIds` has an id that no tag has. Get the ids from list_tags.",
    );
  }
  return [...new Set(tagIds)] as T;
}

/** The whole content after an update. Undefined for no change. */
function newContent(
  stored: { type: string; content: string | null },
  content: string | null | undefined,
  appendContent: string | undefined,
): string | null | undefined {
  if (content !== undefined && appendContent !== undefined) {
    throw new ToolError("Pass either `content` or `appendContent`");
  }
  const result =
    appendContent === undefined
      ? // As the app stores it.
        content === ""
        ? null
        : content
      : (stored.content ?? "") + appendContent;
  if (result === undefined) return undefined;

  const isNote = stored.type === "note";
  if (isNote && !result?.trim()) {
    throw new ToolError("The `content` of a note cannot be empty");
  }
  const max = isNote ? NOTE_CONTENT_MAX : TEXT_MAX;
  // Like the app, lets content that is over the limit already stay so.
  const allowed = Math.max(max, stored.content?.length ?? 0);
  if (result && result.length > allowed) {
    throw new ToolError(
      `The content would be longer than ${max} characters, the limit for a ${stored.type}`,
    );
  }
  return result;
}

/** All keys of the list are written again, so none may be left out. */
function checkComplete(ids: string[], list: { id: string }[]) {
  const given = new Set(ids);
  if (
    given.size !== ids.length ||
    given.size !== list.length ||
    !list.every(({ id }) => given.has(id))
  ) {
    throw new ToolError(
      `\`ids\` must hold each of the list's ${list.length} entries once. Read the list again, with all its pages.`,
    );
  }
}

/** The scheduler fires a past reminder at once, so it must be in the future. */
function futureTime(value: string, timeZone: string): string {
  const hasOffset = /(Z|[+-]\d\d:\d\d)$/.test(value);
  const instant = hasOffset
    ? new Date(value)
    : fromWallClock(new Date(`${value}Z`), timeZone);
  if (instant.getTime() <= Date.now()) {
    throw new ToolError("`remindAt` must be in the future");
  }
  return instant.toISOString();
}

/**
 * Lock a reminder, so that it cannot fire in between. One that is done shows
 * nowhere in the app, and only `done` lets a tool change it.
 */
async function lockReminder(
  tx: Executor,
  id: string,
  { done = false } = {},
): Promise<typeof schedules.$inferSelect> {
  const [row] = await tx
    .select({ schedule: schedules })
    .from(schedules)
    .innerJoin(items, eq(items.id, schedules.itemId))
    .where(and(eq(schedules.id, id), eq(items.userId, DEFAULT_USER_ID)))
    .for("update", { of: schedules });
  if (!row) throw new ToolError("No reminder has this `id`");

  if (!done && !isPending(row.schedule.status)) {
    throw new ToolError(
      "This reminder is done. Give it a new `remindAt` with update_reminder.",
    );
  }
  return row.schedule;
}

function ofItem(
  schedule: Parameters<typeof toReminder>[0] & Pick<Schedule, "itemId">,
) {
  return { ...toReminder(schedule), itemId: schedule.itemId };
}
