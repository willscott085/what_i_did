// What the activity page shows. Read-only.
import { and, asc, desc, eq, gte, lt, lte, notInArray, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { agentCalls, agentChanges, items, schedules, tags } from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import type { Executor } from "~/features/items/server";
import { fetchUndoneBy } from "./history";

const PAGE = 20;
/** A reorder can change a thousand rows. */
const CHANGES_SHOWN = 20;
const VALUE_SHOWN = 300;

/** Keywords and the sending history mean nothing on their own. */
const HIDDEN_TABLES = ["item_metadata", "schedule_history"];
const HIDDEN_COLUMNS = ["date_updated", "updated_at", "sort_order"];

/** Values as text, cut short. */
type Values = Record<string, string | null>;

export type ActivityChange = {
  id: number;
  operation: "insert" | "update" | "delete";
  /** `task`, `note`, `tag`, `reminder` and so on. */
  kind: string;
  /** Title of the item or name of the tag. May come from an agent. */
  label: string | null;
  /** For a tag link: the name of the tag. */
  tag: string | null;
  /** For an update. */
  fields: { column: string; before: string | null; after: string | null }[];
  reordered: boolean;
};

export type ActivityCall = {
  id: string;
  tool: string;
  actor: string;
  date: string;
  undone: boolean;
  /** For an undo: how many calls it undid. */
  undoes: number;
  changes: ActivityChange[];
  /** Changes that are not listed. */
  more: number;
};

const callColumns = {
  id: agentCalls.id,
  position: agentCalls.position,
  tool: agentCalls.tool,
  actor: agentCalls.actor,
  date: agentCalls.date,
  undoes: agentCalls.undoes,
};

const mine = eq(agentCalls.userId, DEFAULT_USER_ID);

/** Newest first. `before` is the `nextBefore` of the page above. */
export async function listCalls(tx: Executor, before?: number) {
  const rows = await tx
    .select(callColumns)
    .from(agentCalls)
    .where(and(mine, before ? lt(agentCalls.position, before) : undefined))
    .orderBy(desc(agentCalls.position))
    .limit(PAGE + 1);
  const page = rows.slice(0, PAGE);
  return {
    calls: await describeCalls(tx, page),
    nextBefore: rows.length > PAGE ? page[PAGE - 1].position : null,
  };
}

/** What "undo everything since here" would undo: this call and all after it. */
export async function previewSince(tx: Executor, callId: string) {
  const [first] = await tx
    .select({ position: agentCalls.position })
    .from(agentCalls)
    .where(and(mine, eq(agentCalls.id, callId)));
  if (!first) throw new Error("This change is no longer in the history");

  const rows = await tx
    .select(callColumns)
    .from(agentCalls)
    .where(and(mine, gte(agentCalls.position, first.position)))
    .orderBy(desc(agentCalls.position));
  return {
    ids: rows.map((call) => call.id),
    calls: await describeCalls(tx, rows.slice(0, PAGE)),
  };
}

export async function historyBytes(tx: Executor): Promise<number> {
  const [{ bytes }] = await tx
    .select({
      bytes: sql`COALESCE(SUM(${agentCalls.size}), 0)`.mapWith(Number),
    })
    .from(agentCalls);
  return bytes;
}

/** `column IN (values)`, without the limit on query parameters. */
const isOneOf = (
  column: AnyPgColumn | ReturnType<typeof sql>,
  values: string[],
) =>
  sql`${column} IN (SELECT jsonb_array_elements_text(${JSON.stringify(values)}::text::jsonb))`;

const cut = (column: AnyPgColumn) =>
  sql<Values | null>`(SELECT jsonb_object_agg(e.key, left(e.value, ${sql.raw(String(VALUE_SHOWN))})) FROM jsonb_each_text(${column}) AS e)`;

async function readChanges(tx: Executor, callIds: string[]) {
  const ranked = tx
    .select({
      id: agentChanges.id,
      callId: agentChanges.callId,
      tableName: agentChanges.tableName,
      operation: agentChanges.operation,
      rowKey: agentChanges.rowKey,
      before: cut(agentChanges.oldValues).as("before"),
      after: cut(agentChanges.newValues).as("after"),
      n: sql<number>`row_number() OVER (PARTITION BY ${agentChanges.callId} ORDER BY ${agentChanges.id})`.as(
        "n",
      ),
      total: sql`count(*) OVER (PARTITION BY ${agentChanges.callId})`
        .mapWith(Number)
        .as("total"),
    })
    .from(agentChanges)
    .where(
      and(
        isOneOf(agentChanges.callId, callIds),
        notInArray(agentChanges.tableName, HIDDEN_TABLES),
      ),
    )
    .as("ranked");
  return tx
    .select()
    .from(ranked)
    .where(lte(ranked.n, CHANGES_SHOWN))
    .orderBy(asc(ranked.id));
}

type Change = Awaited<ReturnType<typeof readChanges>>[number];

async function describeCalls(
  tx: Executor,
  calls: {
    id: string;
    tool: string;
    actor: string;
    date: string;
    undoes: string[] | null;
  }[],
): Promise<ActivityCall[]> {
  if (calls.length === 0) return [];
  const changes = await readChanges(
    tx,
    calls.map((call) => call.id),
  );
  const describe = await describer(tx, changes);
  const undoneBy = await fetchUndoneBy(tx);

  return calls.map(({ id, tool, actor, date, undoes }) => {
    const own = changes.filter((change) => change.callId === id);
    return {
      id,
      tool,
      actor,
      date,
      undone: undoneBy.has(id),
      undoes: undoes?.length ?? 0,
      changes: own.map(describe),
      more: own.length ? own[0].total - own.length : 0,
    };
  });
}

/**
 * An update holds only the columns that changed, so the names of things come
 * from the rows as they are now, or as they were when deleted.
 */
async function describer(tx: Executor, changes: Change[]) {
  const value = (change: Change, column: string) =>
    (change.after?.[column] ?? change.before?.[column]) || null;
  const keyOf = (change: Change, column: string) =>
    String(change.rowKey[column] ?? value(change, column) ?? "");

  const reminderItems = new Map<string, string>();
  const reminderIds = changes
    .filter((c) => c.tableName === "schedules")
    .map((c) => keyOf(c, "id"));
  if (reminderIds.length > 0) {
    const rows = await tx
      .select({ id: schedules.id, itemId: schedules.itemId })
      .from(schedules)
      .where(isOneOf(schedules.id, reminderIds));
    for (const row of rows) reminderItems.set(row.id, row.itemId);
  }
  const itemIdOf = (change: Change) => {
    if (change.tableName === "items") return keyOf(change, "id");
    if (change.tableName === "item_tags") return keyOf(change, "item_id");
    if (change.tableName === "schedules") {
      return value(change, "item_id") ?? reminderItems.get(keyOf(change, "id"));
    }
  };

  const itemIds = changes.flatMap((c) => itemIdOf(c) ?? []);
  const tagIds = changes
    .filter((c) => c.tableName === "tags" || c.tableName === "item_tags")
    .map((c) => keyOf(c, c.tableName === "tags" ? "id" : "tag_id"));

  /** By `table:id`. */
  const names = new Map<string, { name: string | null; type?: string }>();
  const gone = await tx
    .select({
      table: agentChanges.tableName,
      id: sql<string>`${agentChanges.rowKey} ->> 'id'`,
      name: sql<string | null>`left(COALESCE(
        NULLIF(${agentChanges.oldValues} ->> 'title', ''),
        ${agentChanges.oldValues} ->> 'name',
        ${agentChanges.oldValues} ->> 'content'), ${sql.raw(String(VALUE_SHOWN))})`,
      type: sql<string | null>`${agentChanges.oldValues} ->> 'type'`,
    })
    .from(agentChanges)
    .where(
      and(
        eq(agentChanges.operation, "delete"),
        isOneOf(
          sql`${agentChanges.tableName} || ':' || (${agentChanges.rowKey} ->> 'id')`,
          [
            ...itemIds.map((id) => `items:${id}`),
            ...tagIds.map((id) => `tags:${id}`),
          ],
        ),
      ),
    )
    .orderBy(asc(agentChanges.id));
  for (const { table, id, name, type } of gone) {
    names.set(`${table}:${id}`, { name, type: type ?? undefined });
  }

  if (itemIds.length > 0) {
    const rows = await tx
      .select({
        id: items.id,
        type: items.type,
        name: sql<string>`left(COALESCE(NULLIF(${items.title}, ''), ${items.content}), ${sql.raw(String(VALUE_SHOWN))})`,
      })
      .from(items)
      .where(isOneOf(items.id, itemIds));
    for (const { id, name, type } of rows) {
      names.set(`items:${id}`, { name, type });
    }
  }
  if (tagIds.length > 0) {
    const rows = await tx
      .select({ id: tags.id, name: tags.name })
      .from(tags)
      .where(isOneOf(tags.id, tagIds));
    for (const { id, name } of rows) names.set(`tags:${id}`, { name });
  }

  return (change: Change): ActivityChange => {
    const { tableName } = change;
    const operation = change.operation as ActivityChange["operation"];
    const itemId = itemIdOf(change);
    const item = itemId ? names.get(`items:${itemId}`) : undefined;

    let kind = tableName;
    let label = item?.name ?? null;
    let tag: string | null = null;
    if (tableName === "items") {
      kind = value(change, "type") ?? item?.type ?? "item";
      label = value(change, "title") ?? label ?? value(change, "content");
    } else if (tableName === "schedules") {
      kind = "reminder";
    } else if (tableName === "tags") {
      kind = "tag";
      label =
        value(change, "name") ??
        names.get(`tags:${keyOf(change, "id")}`)?.name ??
        null;
    } else if (tableName === "item_tags") {
      kind = "tag link";
      tag = names.get(`tags:${keyOf(change, "tag_id")}`)?.name ?? null;
    }

    const columns =
      operation === "update" ? Object.keys(change.after ?? {}) : [];
    return {
      id: change.id,
      operation,
      kind,
      label,
      tag,
      fields: columns
        .filter((column) => !HIDDEN_COLUMNS.includes(column))
        .map((column) => ({
          column,
          before: change.before?.[column] ?? null,
          after: change.after?.[column] ?? null,
        })),
      reordered: columns.includes("sort_order"),
    };
  };
}
