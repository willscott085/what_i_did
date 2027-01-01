import { createHash } from "node:crypto";
import { and, asc, eq, getTableName, gt, sql, type SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { db } from "~/db";
import {
  agentCalls,
  agentChanges,
  itemMetadata,
  items,
  itemTags,
  scheduleHistory,
  schedules,
  tags,
} from "~/db/schema";
import { DEFAULT_USER_ID } from "~/db/user";
import type { Executor } from "~/features/items/server";
import { getNextOccurrence } from "~/features/schedules/recurrence";
import {
  fetchUndoneBy,
  finishCall,
  lockHistory,
  OWNER,
  startCall,
} from "./history";

/** Rows in one query. A note can hold 500,000 characters. */
const BATCH = 100;

/**
 * The tables that have the trigger `agent_journal`, in the order in which undo
 * locks their rows: the order of the scheduler, to avoid most deadlocks.
 */
const JOURNALED = [
  schedules,
  scheduleHistory,
  items,
  itemMetadata,
  itemTags,
  tags,
].map(describeTable);
const TABLES = new Map(JOURNALED.map((table) => [table.name, table]));

/** These change by themselves, so a later change is not a conflict. */
const TIMESTAMPS = ["date_updated", "updated_at"];
const IGNORED = [...TIMESTAMPS, "sort_order"];

type Row = Record<string, unknown>;
type JournaledTable = ReturnType<typeof describeTable>;

/** What the selected calls did to one row, and what undo makes of it. */
type Net = {
  table: JournaledTable;
  key: Row;
  /** Date of the first selected call that changed it. */
  since: string;
  /**
   * The row before the first and after the last selected change, or null if it
   * did not exist. Holds only the columns that the journal knows.
   */
  before: Row | null;
  after: Row | null;
  /** Columns that something else changed between two selected changes. */
  interrupted: Set<string>;
  current: Row | null;
  /** The row after the undo, or null for none. */
  target: Row | null;
};

export type UndoProblem = {
  table: string;
  /** The row's id, or both ids of a tag link. */
  key: Record<string, string>;
  /**
   * Name of the item that the row is or belongs to, or of the tag. The start of
   * the content for an untitled item.
   */
  label: string | null;
  /** For a tag link: the name of the tag. */
  tag?: string;
  /**
   * Conflicts, which `force` overrides:
   * - `changed`: `columns` were changed since, and the undo replaces them
   * - `deleted`: the row was deleted since, and stays deleted
   * - `gained`: the row was added to something that the undo removes, and goes
   *   with it
   * - `tag-deleted`: an item's tag was deleted since, and the item comes back
   *   without it
   * - `item-deleted`: the item of a tag link was deleted since, and the link
   *   stays gone
   *
   * What cannot be restored at all:
   * - `parent-deleted`: what the row belongs to is gone
   * - `name-taken`: another tag has the name now
   */
  reason:
    | "changed"
    | "deleted"
    | "gained"
    | "tag-deleted"
    | "item-deleted"
    | "parent-deleted"
    | "name-taken";
  columns?: string[];
};

/** A problem as found, before its row has a name. */
type Found = Omit<UndoProblem, "label" | "tag"> & {
  row: Row;
  /** What is stored now. Part of the token of the conflicts. */
  state: Row | null;
};

export type UndoResult =
  /** Nothing was changed. `token` stands for these conflicts, as they are. */
  | { status: "conflict"; problems: UndoProblem[]; token: string }
  | { status: "impossible"; problems: UndoProblem[] }
  | {
      status: "undone";
      /** The undo is a call as well, and can be undone. */
      callId: string;
      /** Restored reminders whose time had passed. */
      reminders: {
        id: string;
        itemId: string;
        /** Name of the item. */
        label: string | null;
        status: "active" | "dismissed";
        reminderTime: string;
      }[];
      /** Tasks that the reminders created since. They stay. */
      createdTasks: { id: string; title: string }[];
    };

/**
 * Put back every row that these calls changed, in one transaction. Stops
 * without changing anything if that would lose a later change, unless `force`
 * is the token of exactly those changes: what the owner has not seen stays.
 */
export async function undoCalls(
  ids: string[],
  { force }: { force?: string } = {},
): Promise<UndoResult> {
  const callIds = [...new Set(ids)];

  return db.transaction(async (tx) => {
    await lockHistory(tx);
    const callDates = await checkCalls(tx, callIds);

    const nets = await readNets(tx, callDates);
    await readCurrentRows(tx, nets);

    const conflicts = [...nets.values()].flatMap(setTarget);
    const dependants = await removeDependants(tx, nets);
    conflicts.push(...dependants.conflicts);
    const parents = await checkParents(tx, nets, dependants.removed);
    conflicts.push(...parents.conflicts);
    const impossible = [
      ...parents.impossible,
      ...(await checkTagNames(tx, nets)),
    ];
    if (impossible.length > 0) {
      const problems = await nameProblems(tx, impossible);
      return { status: "impossible", problems };
    }
    const token = tokenOf(conflicts);
    if (conflicts.length > 0 && force !== token) {
      const problems = await nameProblems(tx, conflicts);
      return { status: "conflict", problems, token };
    }

    const reminders = settleReminders(nets);
    const createdTaskIds = await findCreatedTasks(tx, nets);

    const callId = await startCall(tx, {
      tool: "undo",
      actor: OWNER,
      undoes: callIds,
    });
    await apply(tx, nets);
    await finishCall(tx, callId);

    const createdTasks = await tx
      .select({ id: items.id, title: items.title })
      .from(items)
      .where(isOneOf(sql`${items.id}`, createdTaskIds))
      .orderBy(asc(items.dateCreated), asc(items.id));
    const nameOf = await namer(
      tx,
      reminders.map(({ itemId }) => ({ item_id: itemId })),
    );
    return {
      status: "undone",
      callId,
      reminders: reminders.map((reminder) => ({
        ...reminder,
        label: nameOf({ item_id: reminder.itemId }),
      })),
      createdTasks,
    };
  });
}

// ─── Tables and rows ─────────────────────────────────────────────────

function describeTable(table: PgTable) {
  const config = getTableConfig(table);
  const key =
    config.primaryKeys[0]?.columns ?? config.columns.filter((c) => c.primary);
  return {
    table,
    name: config.name,
    key: key.map((column) => column.name),
    columns: new Set(config.columns.map((column) => column.name)),
    /** Every one of them points to an `id`. */
    parents: config.foreignKeys.map((foreignKey) => {
      const { columns, foreignTable } = foreignKey.reference();
      return {
        column: columns[0].name,
        table: getTableName(foreignTable),
        cascades: foreignKey.onDelete === "cascade",
      };
    }),
  };
}

function rowId(table: JournaledTable, row: Row): string {
  return JSON.stringify([table.name, ...table.key.map((name) => row[name])]);
}

/** The id of a row in a table whose key is `id`. */
const idOf = (table: string, id: unknown) => JSON.stringify([table, id]);

function pick(row: Row, names: Iterable<string>): Row {
  return Object.fromEntries(
    [...names].filter((name) => name in row).map((name) => [name, row[name]]),
  );
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** `column IN (values)`, without the limit on query parameters. */
function isOneOf(column: SQL, values: unknown[]): SQL {
  return sql`${column} IN (SELECT jsonb_array_elements_text(${JSON.stringify(values)}::text::jsonb))`;
}

function names(columns: string[], prefix = sql``): SQL {
  return sql.join(
    columns.map((name) => sql`${prefix}${sql.identifier(name)}`),
    sql`, `,
  );
}

/** Rows as a table expression, with each column's own type. */
function rowSet({ table }: JournaledTable, rows: Row[]): SQL {
  return sql`jsonb_populate_recordset(NULL::${table}, ${JSON.stringify(rows)}::text::jsonb)`;
}

function problem(
  table: JournaledTable,
  row: Row,
  reason: UndoProblem["reason"],
  { columns, state }: { columns?: string[]; state?: Row | null } = {},
): Found {
  return {
    table: table.name,
    key: pick(row, table.key) as Record<string, string>,
    reason,
    ...(columns && { columns }),
    row,
    state: state ?? null,
  };
}

// ─── Conflicts ───────────────────────────────────────────────────────

/** The same for the same conflicts with the same stored rows, in any order. */
function tokenOf(conflicts: Found[]): string {
  const entries = conflicts.map(({ table, key, reason, columns, state }) => {
    // A new place in a list is not a newer value.
    const values = Object.entries(state ?? {})
      .filter(([column]) => column !== "sort_order")
      .sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify([table, key, reason, columns, values]);
  });
  return createHash("sha256")
    .update(JSON.stringify(entries.sort()))
    .digest("hex");
}

async function nameProblems(
  tx: Executor,
  found: Found[],
): Promise<UndoProblem[]> {
  // The row of a problem can hold only some columns, so add its key.
  const refs = found.map(({ table, key, row }) => ({
    ...row,
    ...(table === "items" && { item_id: key.id }),
    ...(table === "tags" && { tag_id: key.id }),
    ...(table === "schedules" && { schedule_id: key.id }),
    ...(table === "schedule_history" && { history_id: key.id }),
  }));
  const nameOf = await namer(tx, refs);
  return found.map(({ table, key, reason, columns }, i) => ({
    table,
    key,
    reason,
    ...(columns && { columns }),
    label: nameOf(refs[i]),
    ...(table === "item_tags" && {
      tag: nameOf({ tag_id: key.tag_id }) ?? undefined,
    }),
  }));
}

const NAME_SHOWN = 100;

/** The columns of a stored row that lead to a name. Long text is cut short. */
function nameColumns(row: SQL) {
  const short = (column: string) =>
    sql`left(${row} ->> ${sql.raw(`'${column}'`)}, ${sql.raw(String(NAME_SHOWN))})`;
  return sql<Row>`jsonb_strip_nulls(jsonb_build_object(
    'title', ${short("title")}, 'content', ${short("content")},
    'name', ${short("name")}, 'item_id', ${row} ->> 'item_id',
    'schedule_id', ${row} ->> 'schedule_id'))`;
}

/**
 * Rows by id, as they are now. For what is gone, as far as the history knows.
 */
async function readNamed(
  tx: Executor,
  name: string,
  ids: unknown[],
): Promise<Map<unknown, Row>> {
  const found = new Map<unknown, Row>();
  const wanted = [...new Set(ids.filter((id) => id != null))];
  if (wanted.length === 0) return found;

  const changes = await tx
    .select({
      id: sql<string>`${agentChanges.rowKey} ->> 'id'`,
      before: nameColumns(sql`${agentChanges.oldValues}`),
      after: nameColumns(sql`${agentChanges.newValues}`),
    })
    .from(agentChanges)
    .where(
      and(
        eq(agentChanges.tableName, name),
        isOneOf(sql`${agentChanges.rowKey} ->> 'id'`, wanted),
      ),
    )
    .orderBy(asc(agentChanges.id));
  for (const { id, before, after } of changes) {
    found.set(id, { ...found.get(id), ...before, ...after });
  }

  const { table } = TABLES.get(name)!;
  const rows = await tx
    .select({
      id: sql<string>`${sql.identifier("id")}`,
      row: nameColumns(sql`to_jsonb(${table})`),
    })
    .from(table)
    .where(isOneOf(sql`${sql.identifier("id")}`, wanted));
  for (const { id, row } of rows) found.set(id, { ...found.get(id), ...row });
  return found;
}

/**
 * Returns a function that names the tag or the item that a reference leads to,
 * through `history_id`, `schedule_id`, `item_id` or `tag_id`.
 */
async function namer(tx: Executor, refs: Row[]) {
  const idsOf = (rows: Row[], column: string) => rows.map((row) => row[column]);
  const history = await readNamed(
    tx,
    "schedule_history",
    idsOf(refs, "history_id"),
  );
  const reminders = await readNamed(tx, "schedules", [
    ...idsOf(refs, "schedule_id"),
    ...idsOf([...history.values()], "schedule_id"),
  ]);
  const named = await readNamed(tx, "items", [
    ...idsOf(refs, "item_id"),
    ...idsOf([...reminders.values()], "item_id"),
  ]);
  const tagNames = await readNamed(
    tx,
    "tags",
    idsOf(refs, "tag_id"),
  );

  return (ref: Row): string | null => {
    const scheduleId =
      ref.schedule_id ?? history.get(ref.history_id)?.schedule_id;
    const itemId = ref.item_id ?? reminders.get(scheduleId)?.item_id;
    const item = named.get(itemId);
    const name = itemId
      ? item?.title || item?.content
      : tagNames.get(ref.tag_id)?.name;
    return typeof name === "string" && name ? name : null;
  };
}

// ─── Plan ────────────────────────────────────────────────────────────

/** Returns the date of each call. */
async function checkCalls(
  tx: Executor,
  callIds: string[],
): Promise<Map<string, string>> {
  const calls = await tx
    .select({ id: agentCalls.id, date: agentCalls.date })
    .from(agentCalls)
    .where(
      and(
        eq(agentCalls.userId, DEFAULT_USER_ID),
        isOneOf(sql`${agentCalls.id}`, callIds),
      ),
    );
  if (calls.length === 0 || calls.length < callIds.length) {
    throw new Error("Some of these changes are no longer in the history");
  }

  // An undo of both a call and its undo is fine: they cancel out.
  const undoneBy = await fetchUndoneBy(tx);
  const selected = new Set(callIds);
  for (const id of callIds) {
    const undo = undoneBy.get(id);
    if (undo && !selected.has(undo)) {
      throw new Error("Some of these changes are already undone");
    }
  }
  return new Map(calls.map(({ id, date }) => [id, date]));
}

/** Read the changes in order, and keep the net effect on each row. */
async function readNets(
  tx: Executor,
  callDates: Map<string, string>,
): Promise<Map<string, Net>> {
  const nets = new Map<string, Net>();
  const callIds = [...callDates.keys()];

  for (let last = 0; ;) {
    const changes = await tx
      .select()
      .from(agentChanges)
      .where(
        and(
          isOneOf(sql`${agentChanges.callId}`, callIds),
          gt(agentChanges.id, last),
        ),
      )
      .orderBy(asc(agentChanges.id))
      .limit(BATCH);

    for (const change of changes) {
      last = change.id;
      const table = TABLES.get(change.tableName);
      // A later version of the app no longer has it.
      if (!table) continue;

      // Only the columns that the table still has.
      const before = change.oldValues && pick(change.oldValues, table.columns);
      const after = change.newValues && pick(change.newValues, table.columns);
      const id = rowId(table, change.rowKey);
      const net = nets.get(id);
      if (net) {
        addChange(net, before, after);
      } else {
        nets.set(id, {
          table,
          key: change.rowKey,
          since: callDates.get(change.callId)!,
          before,
          after,
          interrupted: new Set(),
          current: null,
          target: null,
        });
      }
    }
    if (changes.length < BATCH) return nets;
  }
}

function addChange(net: Net, before: Row | null, after: Row | null) {
  if (before && net.after) {
    for (const [column, value] of Object.entries(before)) {
      if (!(column in net.after)) {
        // The first change to this column.
        if (net.before) net.before[column] = value;
      } else if (!same(net.after[column], value)) {
        net.interrupted.add(column);
      }
    }
  } else if (before || net.after) {
    // Something else removed the row, or put it back.
    net.interrupted.add(net.table.key[0]);
  }
  // An update holds only some of the columns.
  net.after = after && { ...(before && net.after), ...after };
}

/** Lock the rows, so that nothing changes them between check and undo. */
async function readCurrentRows(tx: Executor, nets: Map<string, Net>) {
  for (const table of JOURNALED) {
    const keys = [...nets.values()]
      .filter((net) => net.table === table)
      .map((net) => net.key);
    if (keys.length === 0) continue;

    const rows = await tx
      .select({ row: sql<Row>`to_jsonb(${table.table})` })
      .from(table.table)
      .where(
        sql`(${names(table.key)}) IN (SELECT ${names(table.key)} FROM ${rowSet(table, keys)})`,
      )
      .for("update");
    for (const { row } of rows) {
      nets.get(rowId(table, row))!.current = pick(row, table.columns);
    }
  }
}

/** Decide what the row becomes, and report what changed it since. */
function setTarget(net: Net): Found[] {
  const { table, before, after, current } = net;
  const changed = new Set(net.interrupted);

  if (!before && !after) {
    // Added and removed again. If the row is there now, it is someone else's.
    net.target = current;
  } else if (!before) {
    for (const [column, value] of Object.entries(after!)) {
      if (!current || same(current[column], value)) continue;
      if (column === "date" && isRolledForward(table, current, after!))
        continue;
      changed.add(column);
    }
  } else if (!current) {
    // The journal does not have all of a row that was only updated.
    if (after) return [problem(table, { ...before, ...net.key }, "deleted")];
    net.target = { ...before };
  } else {
    for (const [column, value] of Object.entries(before)) {
      const untouched = after && same(current[column], after[column]);
      if (untouched || same(current[column], value)) continue;
      if (column === "date" && isRolledForward(table, current, after)) continue;
      changed.add(column);
    }
    net.target = restoreColumns(current, before, after);
  }

  const columns = [...changed].filter((column) => !IGNORED.includes(column));
  if (columns.length === 0) return [];
  const row = { ...before, ...after, ...current, ...net.key };
  return [problem(table, row, "changed", { columns, state: current })];
}

/**
 * An overdue task moves to today by itself, without a new `date_updated`. See
 * `rollForwardStaleTasks()`.
 */
function isRolledForward(
  { table }: JournaledTable,
  current: Row,
  after: Row | null,
): boolean {
  return (
    table === items &&
    current.type === "task" &&
    current.date_completed === null &&
    typeof current.date === "string" &&
    typeof after?.date === "string" &&
    current.date > after.date &&
    current.date_updated === after.date_updated
  );
}

function restoreColumns(current: Row, before: Row, after: Row | null): Row {
  const target: Row = { ...current, ...before };
  // Reordered since. The old place matters only if the row goes back to the
  // list of another date.
  if (
    after &&
    "sort_order" in after &&
    !same(current.sort_order, after.sort_order) &&
    same(target.date, current.date)
  ) {
    target.sort_order = current.sort_order;
  }
  const isChanged = Object.keys(before).some(
    (column) =>
      !IGNORED.includes(column) && !same(current[column], before[column]),
  );
  for (const column of TIMESTAMPS) {
    if (!(column in before) || (after && same(current[column], after[column])))
      continue;
    // Edited since. An old time would hide the undo from an agent that
    // compares it with the time of its last read.
    target[column] = isChanged ? new Date().toISOString() : current[column];
  }
  return target;
}

/**
 * Whatever belongs to a row that the undo removes goes with it. Report what
 * the undone calls did not add themselves.
 */
async function removeDependants(
  tx: Executor,
  nets: Map<string, Net>,
): Promise<{ conflicts: Found[]; removed: Set<string> }> {
  const conflicts: Found[] = [];
  let latest = [...nets]
    .filter(([, net]) => !net.before && !net.target)
    .map(([id, net]) => ({ id, table: net.table, key: net.key }));
  const removed = new Set(latest.map(({ id }) => id));

  while (latest.length > 0) {
    const next: typeof latest = [];
    for (const table of JOURNALED) {
      for (const parent of table.parents) {
        if (!parent.cascades) continue;
        const parentIds = new Set(
          latest
            .filter((row) => row.table.name === parent.table)
            .map((row) => row.key.id),
        );
        if (parentIds.size === 0) continue;

        const column = sql.identifier(parent.column);
        const stored = await tx
          .select({ row: sql<Row>`to_jsonb(${table.table})` })
          .from(table.table)
          .where(isOneOf(sql`${column}`, [...parentIds]))
          // So that what is reported is what goes.
          .for("update");
        // A row that the undo moves elsewhere stays.
        const goingToo = stored.filter(({ row }) => {
          const target = nets.get(rowId(table, row))?.target;
          return !target || parentIds.has(target[parent.column]);
        });
        // And one that it restores or moves back here goes too.
        const restored = [...nets.values()].flatMap(({ table: own, target }) =>
          own === table && target && parentIds.has(target[parent.column])
            ? [target]
            : [],
        );

        for (const row of [...goingToo.map(({ row }) => row), ...restored]) {
          const id = rowId(table, row);
          if (removed.has(id)) continue;
          removed.add(id);
          const net = nets.get(id);
          // A restored row is not stored yet.
          const state = net ? net.current : row;
          next.push({ id, table, key: pick(row, table.key) });
          if (net) net.target = null;
          // Keywords and history have no meaning of their own.
          if (table.table !== itemMetadata && table.table !== scheduleHistory)
            conflicts.push(problem(table, row, "gained", { state }));
        }
      }
    }
    latest = next;
  }
  return { conflicts, removed };
}

/** What a restored row points to must exist. */
async function checkParents(
  tx: Executor,
  nets: Map<string, Net>,
  removed: Set<string>,
) {
  const conflicts: Found[] = [];
  const impossible: Found[] = [];

  // Only what the undo writes: other references are valid already.
  const references = [...nets.values()].flatMap((net) =>
    net.table.parents
      .map((parent) => ({ net, parent, id: net.target?.[parent.column] }))
      .filter(
        ({ parent, id }) =>
          id != null && !same(net.current?.[parent.column], id),
      ),
  );

  const stored = new Set<string>();
  for (const { table, name } of JOURNALED) {
    const ids = references
      .filter(({ parent }) => parent.table === name)
      .map(({ id }) => id);
    if (ids.length === 0) continue;
    const rows = await tx
      .select({ id: sql<string>`${sql.identifier("id")}` })
      .from(table)
      .where(isOneOf(sql`${sql.identifier("id")}`, ids))
      .for("key share");
    for (const { id } of rows) {
      if (!removed.has(idOf(name, id))) stored.add(idOf(name, id));
    }
  }

  for (const { net, parent, id } of references) {
    // Already dropped for its other parent.
    if (!net.target) continue;
    const parentId = idOf(parent.table, id);
    const parentNet = nets.get(parentId);
    if (parentNet ? parentNet.target : stored.has(parentId)) continue;

    if (!parent.cascades) {
      // What the database does when the other row is deleted.
      net.target[parent.column] = null;
    } else if (net.table.table === itemTags) {
      // A link has nothing of its own to lose.
      net.target = null;
      const reason = parent.table === "tags" ? "tag-deleted" : "item-deleted";
      conflicts.push(problem(net.table, net.key, reason));
    } else {
      const row = { ...net.target, ...net.key };
      impossible.push(problem(net.table, row, "parent-deleted"));
    }
  }
  return { conflicts, impossible };
}

/** Tag names are unique, and a restored tag may have lost its name. */
async function checkTagNames(
  tx: Executor,
  nets: Map<string, Net>,
): Promise<Found[]> {
  const table = TABLES.get("tags")!;
  const restored = [...nets.values()].flatMap(({ table: own, target }) =>
    own === table && target ? [target] : [],
  );
  if (restored.length === 0) return [];

  const sameName = await tx
    .select({ id: tags.id, userId: tags.userId, name: tags.name })
    .from(tags)
    .where(
      isOneOf(
        sql`${tags.name}`,
        restored.map((tag) => tag.name),
      ),
    );
  const nameOf = (userId: unknown, name: unknown) =>
    JSON.stringify([userId, name]);
  const owners = new Map(
    sameName
      // The undo decides about these itself.
      .filter((tag) => !nets.has(idOf("tags", tag.id)))
      .map((tag) => [nameOf(tag.userId, tag.name), tag.id as unknown]),
  );

  const problems: Found[] = [];
  for (const tag of restored) {
    const name = nameOf(tag.user_id, tag.name);
    if (owners.has(name)) problems.push(problem(table, tag, "name-taken"));
    owners.set(name, tag.id);
  }
  return problems;
}

/**
 * A restored reminder whose time has passed would fire at once. Move it to its
 * next time, or dismiss it if there is none.
 */
function settleReminders(nets: Map<string, Net>) {
  const now = new Date();
  const settled: Omit<
    Extract<UndoResult, { status: "undone" }>["reminders"][number],
    "label"
  >[] = [];

  for (const { table, current, target } of nets.values()) {
    if (table.table !== schedules || !target) continue;
    const isRestored = [
      "status",
      "reminder_time",
      "snoozed_until",
      "rrule",
    ].some((column) => !current || !same(current[column], target[column]));
    if (!isRestored) continue;

    const reminder = target as {
      id: string;
      item_id: string;
      status: string;
      reminder_time: string;
      anchor_time: string | null;
      time_zone: string | null;
      snoozed_until: string | null;
      rrule: string | null;
      date_updated: string;
    };
    if (reminder.status !== "active" && reminder.status !== "snoozed") continue;
    const due =
      reminder.status === "snoozed"
        ? reminder.snoozed_until
        : reminder.reminder_time;
    if (!due || Date.parse(due) > now.getTime()) continue;

    if (reminder.rrule && Date.parse(reminder.reminder_time) <= now.getTime()) {
      const next = getNextOccurrence(
        reminder.rrule,
        {
          anchorTime: reminder.anchor_time ?? reminder.reminder_time,
          timeZone: reminder.time_zone,
        },
        now,
      );
      reminder.status = next ? "active" : "dismissed";
      if (next) reminder.reminder_time = next.toISOString();
    } else {
      // A snooze can end before the next time of a series.
      reminder.status = reminder.rrule ? "active" : "dismissed";
    }
    reminder.snoozed_until = null;
    reminder.date_updated = now.toISOString();
    settled.push({
      id: reminder.id,
      itemId: reminder.item_id,
      status: reminder.status as "active" | "dismissed",
      reminderTime: reminder.reminder_time,
    });
  }
  return settled;
}

/** Tasks that the undone reminders created since the first undone call. */
async function findCreatedTasks(
  tx: Executor,
  nets: Map<string, Net>,
): Promise<unknown[]> {
  const sinceBySchedule = new Map<unknown, string>();
  const history: Row[] = [];
  for (const { table, key, since, before, current } of nets.values()) {
    if (table.table === schedules) sinceBySchedule.set(key.id, since);
    // Deleted with its reminder, by one of the undone calls.
    if (table.table === scheduleHistory && before && !current) {
      history.push(before);
    }
  }
  if (sinceBySchedule.size === 0) return [];

  const stored = await tx
    .select({ row: sql<Row>`to_jsonb(${scheduleHistory})` })
    .from(scheduleHistory)
    .where(
      isOneOf(sql`${scheduleHistory.scheduleId}`, [...sinceBySchedule.keys()]),
    );
  return [...history, ...stored.map(({ row }) => row)]
    .filter(({ schedule_id, fired_at, created_item_id }) => {
      const since = sinceBySchedule.get(schedule_id);
      return created_item_id && since && String(fired_at) >= since;
    })
    .map((row) => row.created_item_id);
}

// ─── Apply ───────────────────────────────────────────────────────────

async function apply(tx: Executor, nets: Map<string, Net>) {
  // Rows can come back before what they point to.
  await tx.execute(sql`SET CONSTRAINTS ALL DEFERRED`);

  const deletes: [JournaledTable, Row][] = [];
  const updates: [JournaledTable, Row, string[]][] = [];
  const inserts: [JournaledTable, Row, string[]][] = [];
  for (const { table, key, current, target } of nets.values()) {
    if (!target) {
      if (current) deletes.push([table, key]);
    } else if (!current) {
      inserts.push([table, target, Object.keys(target).sort()]);
    } else {
      const changed = Object.keys(target)
        .filter((column) => !same(target[column], current[column]))
        .sort();
      const row = pick(target, [...table.key, ...changed]);
      if (changed.length > 0) updates.push([table, row, changed]);
    }
  }

  // Updates go first: a row that moves away must not go with its old parent.
  // Tags can swap names, or take one from a tag that goes, so free every such
  // name before one is taken.
  await tx
    .update(tags)
    .set({ name: sql`${tags.id}` })
    .where(
      isOneOf(
        sql`${tags.id}`,
        [...updates.filter(([, row]) => "name" in row), ...deletes]
          .filter(([table]) => table.table === tags)
          .map(([, row]) => row.id),
      ),
    );
  for (const { table, columns, rows } of inBatches(updates)) {
    const values = columns.map(
      (name) => sql`${sql.identifier(name)} = r.${sql.identifier(name)}`,
    );
    await tx.execute(
      sql`UPDATE ${table.table} SET ${sql.join(values, sql`, `)} FROM ${rowSet(table, rows)} AS r WHERE (${names(table.key, sql`${table.table}.`)}) = (${names(table.key, sql`r.`)})`,
    );
  }
  for (const { table, rows } of inBatches(deletes)) {
    await tx.execute(
      sql`DELETE FROM ${table.table} WHERE (${names(table.key)}) IN (SELECT ${names(table.key)} FROM ${rowSet(table, rows)})`,
    );
  }
  for (const { table, columns, rows } of inBatches(inserts)) {
    await tx.execute(
      sql`INSERT INTO ${table.table} (${names(columns)}) SELECT ${names(columns)} FROM ${rowSet(table, rows)}`,
    );
  }

  await tx.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`);
}

/** Group rows by table and columns, as one query handles one set of columns. */
function inBatches(rows: [JournaledTable, Row, string[]?][]) {
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const id = JSON.stringify([row[0].name, row[2]]);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return [...groups.values()].flatMap((group) => {
    const [table, , columns = []] = group[0];
    const batches = [];
    for (let start = 0; start < group.length; start += BATCH) {
      const rows = group.slice(start, start + BATCH).map(([, row]) => row);
      batches.push({ table, columns, rows });
    }
    return batches;
  });
}
