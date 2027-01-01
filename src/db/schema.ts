import {
  pgTable,
  text,
  foreignKey,
  primaryKey,
  customType,
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

// =====================
// Custom Types
// =====================

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/** A `fractional-indexing` key. The library compares keys by byte. */
const sortKey = customType<{ data: string }>({
  dataType() {
    return 'text COLLATE "C"';
  },
});

// =====================
// Checks
// =====================

const isDate = (column: AnyPgColumn) =>
  sql`${column} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`;

const isDatetime = (column: AnyPgColumn) =>
  sql`${column} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$'`;

// =====================
// Table Declarations
// =====================

// Drizzle cannot express two things that migration 0015 adds to `tags`,
// `items`, `itemTags`, `itemMetadata`, `schedules` and `scheduleHistory`, and
// that undo needs. A new table that agents can change needs both, and a place
// in `JOURNALED` in `src/features/agent-activity/undo.ts`:
// - a trigger that runs `agent_journal()`
// - foreign keys that are DEFERRABLE INITIALLY IMMEDIATE

// --- Tags ---

export const tags = pgTable(
  "tags",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    description: text("description"),
    color: text("color"),
    /** Set while the tag is in the desktop navigation, which it orders. */
    datePinned: text("date_pinned"),
    /** Set while the tag is archived. Items keep the tag. */
    dateArchived: text("date_archived"),
    userId: text("user_id").notNull(),
    dateCreated: text("date_created").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("tags_user_name_unique").on(t.userId, t.name)],
);

// --- Items (unified: task | note | event) ---

export const items = pgTable(
  "items",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(), // 'task' | 'note' | 'event'
    title: text("title").notNull(),
    content: text("content"),
    date: text("date"),
    dateCompleted: text("date_completed"),
    parentItemId: text("parent_item_id"),
    sortOrder: sortKey("sort_order").notNull().default("a0"),
    userId: text("user_id").notNull(),
    dateCreated: text("date_created").notNull(),
    dateUpdated: text("date_updated").notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.parentItemId],
      foreignColumns: [table.id],
    }).onDelete("cascade"),
    index("items_user_type_date_idx").on(table.userId, table.type, table.date),
    index("items_user_type_updated_idx").on(
      table.userId,
      table.type,
      table.dateUpdated,
    ),
    index("items_parent_idx").on(table.parentItemId),
    check("items_type_check", sql`${table.type} IN ('task', 'note', 'event')`),
    check("items_date_check", isDate(table.date)),
    check("items_date_completed_check", isDatetime(table.dateCompleted)),
  ],
);

// --- Item Tags (junction) ---

export const itemTags = pgTable(
  "item_tags",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
    /** Place on the tag's page. Null until the tasks there are reordered. */
    sortOrder: sortKey("sort_order"),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.tagId] }),
    index("item_tags_tag_idx").on(table.tagId),
  ],
);

// --- Item Metadata (one-to-one, AI-generated) ---

export const itemMetadata = pgTable("item_metadata", {
  itemId: text("item_id")
    .primaryKey()
    .references(() => items.id, { onDelete: "cascade" }),
  keywords: text("keywords"),
  embedding: bytea("embedding"),
});

// --- Schedules (reminders / recurrence, attached to any item) ---

export const schedules = pgTable(
  "schedules",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "cascade" }),
    reminderTime: text("reminder_time").notNull(),
    anchorTime: text("anchor_time"), // start of the series; only user edits move it; null means reminderTime
    timeZone: text("time_zone"), // IANA; null computes in UTC
    rrule: text("rrule"),
    snoozedUntil: text("snoozed_until"),
    cloneOnFire: boolean("clone_on_fire").notNull().default(false),
    status: text("status").notNull().default("active"), // 'active' | 'snoozed' | 'dismissed' | 'completed'
    dateCreated: text("date_created").notNull(),
    dateUpdated: text("date_updated").notNull(),
  },
  (table) => [
    index("schedules_item_idx").on(table.itemId),
    index("schedules_status_time_idx").on(table.status, table.reminderTime),
    check(
      "schedules_status_check",
      sql`${table.status} IN ('active', 'snoozed', 'dismissed', 'completed')`,
    ),
    check("schedules_reminder_time_check", isDatetime(table.reminderTime)),
    check("schedules_anchor_time_check", isDatetime(table.anchorTime)),
    check("schedules_snoozed_until_check", isDatetime(table.snoozedUntil)),
  ],
);

// --- Schedule History ---

export const scheduleHistory = pgTable(
  "schedule_history",
  {
    id: text("id").primaryKey(),
    scheduleId: text("schedule_id")
      .notNull()
      .references(() => schedules.id, { onDelete: "cascade" }),
    firedAt: text("fired_at").notNull(),
    action: text("action").notNull(), // 'task_created' | 'dismissed'
    createdItemId: text("created_item_id").references(() => items.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    index("schedule_history_schedule_idx").on(table.scheduleId),
    index("schedule_history_created_item_idx").on(table.createdItemId),
    check(
      "schedule_history_action_check",
      sql`${table.action} IN ('task_created', 'dismissed')`,
    ),
  ],
);

// --- Notification Deliveries (outbox: pending until sent_at or failed_at) ---

export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: text("id").primaryKey(),
    scheduleId: text("schedule_id")
      .notNull()
      .references(() => schedules.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    occurrence: text("occurrence").notNull(), // the time the reminder was due
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: text("next_attempt_at").notNull(),
    sentAt: text("sent_at"),
    failedAt: text("failed_at"),
    lastError: text("last_error"),
    dateCreated: text("date_created").notNull(),
  },
  (t) => [
    uniqueIndex("notification_deliveries_schedule_occurrence_unique").on(
      t.scheduleId,
      t.occurrence,
    ),
    index("notification_deliveries_pending_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.sentAt} IS NULL AND ${t.failedAt} IS NULL`),
  ],
);

// --- Push Subscriptions ---

export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    dateCreated: text("date_created").notNull(),
  },
  (t) => ({
    endpointUnique: uniqueIndex("push_subscriptions_endpoint_unique").on(
      t.endpoint,
    ),
  }),
);

// --- Agent Calls (journal: one row for each write by an agent, or undo) ---

export const agentCalls = pgTable(
  "agent_calls",
  {
    id: text("id").primaryKey(),
    /** Order of the calls. Dates can be equal. */
    position: bigint("position", { mode: "number" })
      .notNull()
      .generatedAlwaysAsIdentity(),
    userId: text("user_id").notNull(),
    tool: text("tool").notNull(),
    /** A service token's client ID, `user` (signed in) or `owner` (undo). */
    actor: text("actor").notNull(),
    date: text("date").notNull(),
    /** Roughly the bytes that its changes take. */
    size: integer("size").notNull().default(0),
    /** For an undo, the ids of the calls that it undid. */
    undoes: text("undoes").array(),
  },
  (table) => [index("agent_calls_user_date_idx").on(table.userId, table.date)],
);

// --- Agent Changes (journal: written by the trigger `agent_journal`) ---

export const agentChanges = pgTable(
  "agent_changes",
  {
    id: bigint("id", { mode: "number" })
      .primaryKey()
      .generatedAlwaysAsIdentity(),
    callId: text("call_id")
      .notNull()
      .references(() => agentCalls.id, { onDelete: "cascade" }),
    tableName: text("table_name").notNull(),
    operation: text("operation").notNull(), // 'insert' | 'update' | 'delete'
    rowKey: jsonb("row_key").$type<Record<string, unknown>>().notNull(),
    /** The whole row, or for an update only the columns that changed. */
    oldValues: jsonb("old_values").$type<Record<string, unknown>>(),
    newValues: jsonb("new_values").$type<Record<string, unknown>>(),
  },
  (table) => [
    index("agent_changes_call_idx").on(table.callId),
    check(
      "agent_changes_operation_check",
      sql`${table.operation} IN ('insert', 'update', 'delete')`,
    ),
  ],
);

// =====================
// Relations
// =====================

export const tagsRelations = relations(tags, ({ many }) => ({
  itemTags: many(itemTags),
}));

export const itemsRelations = relations(items, ({ one, many }) => ({
  parentItem: one(items, {
    fields: [items.parentItemId],
    references: [items.id],
    relationName: "subtasks",
  }),
  subtasks: many(items, { relationName: "subtasks" }),
  itemTags: many(itemTags),
  metadata: one(itemMetadata, {
    fields: [items.id],
    references: [itemMetadata.itemId],
  }),
  schedules: many(schedules),
}));

export const itemTagsRelations = relations(itemTags, ({ one }) => ({
  item: one(items, {
    fields: [itemTags.itemId],
    references: [items.id],
  }),
  tag: one(tags, {
    fields: [itemTags.tagId],
    references: [tags.id],
  }),
}));

export const itemMetadataRelations = relations(itemMetadata, ({ one }) => ({
  item: one(items, {
    fields: [itemMetadata.itemId],
    references: [items.id],
  }),
}));

export const schedulesRelations = relations(schedules, ({ one, many }) => ({
  item: one(items, {
    fields: [schedules.itemId],
    references: [items.id],
  }),
  history: many(scheduleHistory),
}));

export const scheduleHistoryRelations = relations(
  scheduleHistory,
  ({ one }) => ({
    schedule: one(schedules, {
      fields: [scheduleHistory.scheduleId],
      references: [schedules.id],
    }),
    createdItem: one(items, {
      fields: [scheduleHistory.createdItemId],
      references: [items.id],
    }),
  }),
);
