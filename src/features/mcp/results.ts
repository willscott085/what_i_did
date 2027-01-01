// What the tools return for what is stored.
import { createHash } from "node:crypto";
import type { TagSummary } from "~/features/items/types";
import type { Schedule } from "~/features/schedules/types";
import type { Tag } from "~/features/tags/types";

const PREVIEW_MAX = 300;
/** One more than a preview holds, which shows that there is more. */
export const PREVIEW_FETCH = PREVIEW_MAX + 1;

function hash(...parts: (string | number)[]) {
  return createHash("sha256")
    .update(JSON.stringify(parts))
    .digest("base64url")
    .slice(0, 22);
}

/**
 * Names the stored content, which an agent must do to replace it. Give it out
 * only with a result that holds all of the content, or for content that the
 * agent sent.
 */
export function contentVersion(content: string | null) {
  return hash("content", content ?? "");
}

/** Opens the part at `offset`, only while the content stays the same. */
export function partToken(content: string | null, offset: number) {
  return hash("part", offset, content ?? "");
}

/** An item of any type, with the start of its content. */
export function toItem(item: {
  id: string;
  type: string;
  title: string;
  content: string | null;
  date: string | null;
  dateCompleted: string | null;
  parentItemId: string | null;
  dateUpdated: string;
  tags: TagSummary[];
}) {
  return {
    id: item.id,
    type: item.type,
    title: item.title,
    ...preview(item.content),
    date: item.date,
    dateCompleted: item.dateCompleted,
    parentTaskId: item.parentItemId,
    dateUpdated: item.dateUpdated,
    tags: item.tags,
  };
}

export function toTag(tag: Tag) {
  return {
    id: tag.id,
    name: tag.name,
    description: tag.description,
    color: tag.color,
    pinned: tag.datePinned !== null,
    archived: tag.dateArchived !== null,
  };
}

export function preview(content: string | null) {
  const start = content && cut(content, PREVIEW_MAX);
  return { content: start, contentTruncated: start !== content };
}

/** The start of a text, without half of a surrogate pair at the end. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const splitsPair = /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(
    text.slice(max - 1, max + 1),
  );
  return text.slice(0, splitsPair ? max - 1 : max);
}

export function toReminder(
  schedule: Omit<Schedule, "status"> & { status: string },
) {
  return {
    id: schedule.id,
    remindAt: schedule.reminderTime,
    snoozedUntil: schedule.snoozedUntil,
    repeat: schedule.rrule,
    createTask: schedule.cloneOnFire,
    status: schedule.status,
  };
}
