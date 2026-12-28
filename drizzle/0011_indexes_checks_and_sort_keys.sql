-- Runs unattended at boot on databases with unknown contents, so every step
-- repairs the data it depends on first and must not raise.

-- No DROP for the legacy tables that this migration removes from the
-- snapshot: 0004 already dropped tasks, notes, task_tags, note_tags and
-- note_metadata.

-- 0004 declared its keys inline, so Postgres chose their names. Use the names
-- the snapshot expects.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname, v.wanted
    FROM (VALUES
      ('item_tags', 'item_tags_pkey', 'item_tags_item_id_tag_id_pk'),
      ('item_tags', 'item_tags_item_id_fkey', 'item_tags_item_id_items_id_fk'),
      ('item_tags', 'item_tags_tag_id_fkey', 'item_tags_tag_id_tags_id_fk'),
      ('item_metadata', 'item_metadata_item_id_fkey', 'item_metadata_item_id_items_id_fk'),
      ('schedules', 'schedules_item_id_fkey', 'schedules_item_id_items_id_fk'),
      ('schedule_history', 'schedule_history_schedule_id_fkey', 'schedule_history_schedule_id_schedules_id_fk'),
      ('schedule_history', 'schedule_history_created_item_id_fkey', 'schedule_history_created_item_id_items_id_fk')
    ) AS v(tbl, actual, wanted)
    JOIN pg_constraint c ON c.conrelid = to_regclass(v.tbl) AND c.conname = v.actual
    WHERE NOT EXISTS (
      SELECT 1 FROM pg_constraint o WHERE o.conrelid = c.conrelid AND o.conname = v.wanted
    )
  LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname, r.wanted);
  END LOOP;
END $$;--> statement-breakpoint

-- Unknown values were invisible in the app. An item becomes a note, so it shows
-- up again; a schedule stays inactive.
UPDATE "items" SET "type" = 'note' WHERE "type" NOT IN ('task', 'note', 'event');--> statement-breakpoint
UPDATE "schedules" SET "status" = 'dismissed' WHERE "status" NOT IN ('active', 'snoozed', 'dismissed', 'completed');--> statement-breakpoint

-- Rewrite dates in other formats. CHECK constraints apply to every later update
-- of a row, so a bad value left behind would make that row read-only.
DO $$
DECLARE
  iso constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$';
  col record;
  r record;
  fixed text;
BEGIN
  PERFORM set_config('TimeZone', 'UTC', true);

  FOR r IN
    SELECT "id", "date" AS value FROM "items"
    WHERE "date" !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  LOOP
    BEGIN
      fixed := to_char(r.value::date, 'YYYY-MM-DD');
    EXCEPTION WHEN OTHERS THEN
      fixed := NULL;
    END;
    IF fixed !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN fixed := NULL; END IF;
    UPDATE "items" SET "date" = fixed WHERE "id" = r."id";
  END LOOP;

  FOR col IN
    SELECT * FROM (VALUES
      ('items', 'date_completed'),
      ('schedules', 'reminder_time'),
      ('schedules', 'anchor_time'),
      ('schedules', 'snoozed_until')
    ) AS v(tbl, name)
  LOOP
    FOR r IN EXECUTE format('SELECT id, %1$I AS value FROM %2$I WHERE %1$I !~ $1', col.name, col.tbl) USING iso
    LOOP
      BEGIN
        fixed := to_char(r.value::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
      EXCEPTION WHEN OTHERS THEN
        fixed := NULL;
      END;
      IF fixed !~ iso THEN fixed := NULL; END IF;

      IF fixed IS NULL AND col.name = 'date_completed' THEN
        -- Keep the task completed.
        SELECT CASE WHEN "date_updated" ~ iso THEN "date_updated"
          ELSE to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END
        INTO fixed FROM "items" WHERE "id" = r."id";
      ELSIF fixed IS NULL AND col.name = 'reminder_time' THEN
        -- There is no time to fire at.
        fixed := '1970-01-01T00:00:00.000Z';
        UPDATE "schedules" SET "status" = 'dismissed' WHERE "id" = r."id";
      ELSIF fixed IS NULL AND col.name = 'snoozed_until' THEN
        UPDATE "schedules" SET "status" = 'active' WHERE "id" = r."id" AND "status" = 'snoozed';
      END IF;

      EXECUTE format('UPDATE %I SET %I = $1 WHERE id = $2', col.tbl, col.name) USING fixed, r."id";
    END LOOP;
  END LOOP;
END $$;--> statement-breakpoint

-- NOT VALID: the rows are clean, and this cannot fail if one was missed.
-- schedule_history_action_check already exists since 0006.
ALTER TABLE "items" ADD CONSTRAINT "items_type_check" CHECK ("items"."type" IN ('task', 'note', 'event')) NOT VALID;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_date_check" CHECK ("items"."date" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') NOT VALID;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_date_completed_check" CHECK ("items"."date_completed" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$') NOT VALID;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_status_check" CHECK ("schedules"."status" IN ('active', 'snoozed', 'dismissed', 'completed')) NOT VALID;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_reminder_time_check" CHECK ("schedules"."reminder_time" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$') NOT VALID;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_anchor_time_check" CHECK ("schedules"."anchor_time" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$') NOT VALID;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_snoozed_until_check" CHECK ("schedules"."snoozed_until" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$') NOT VALID;--> statement-breakpoint

-- fractional-indexing compares keys by byte.
ALTER TABLE "items" ALTER COLUMN "sort_order" SET DATA TYPE text COLLATE "C";--> statement-breakpoint

-- 0003 and 0004 left integers such as '0' and '62' in sort_order, and the
-- library throws on them. Where a user's items of one type include an invalid
-- key, renumber them all in their current order (integers by value) with the
-- sequence generateNKeysBetween(null, null, n) produces: a0..az, b00..bzz, ...
WITH "checked" AS (
  SELECT "id", "user_id", "type", "sort_order", "date_completed", "date_created",
    "sort_order" ~ '^[0-9]+$' AS "is_integer",
    "sort_order" ~ '^[A-Za-z][0-9A-Za-z]+$'
      AND "sort_order" <> 'A' || repeat('0', 26)
      AND length("sort_order") >= "int_length"
      AND NOT (length("sort_order") > "int_length" AND right("sort_order", 1) = '0') AS "is_valid"
  FROM "items"
  CROSS JOIN LATERAL (
    SELECT CASE WHEN ascii("sort_order") >= 97 THEN ascii("sort_order") - 95 ELSE 92 - ascii("sort_order") END AS "int_length"
  ) AS "head"
),
"ranked" AS (
  SELECT "id", row_number() OVER (
    PARTITION BY "user_id", "type"
    ORDER BY
      "is_integer" DESC,
      CASE WHEN "is_integer" THEN length(ltrim("sort_order", '0')) END,
      "sort_order", "date_completed", "date_created", "id"
  ) - 1 AS "n"
  FROM "checked"
  WHERE ("user_id", "type") IN (SELECT "user_id", "type" FROM "checked" WHERE NOT "is_valid")
),
"sized" AS (
  SELECT "id",
    CASE WHEN "n" < 62 THEN 1 WHEN "n" < 3906 THEN 2 WHEN "n" < 242234 THEN 3 ELSE 4 END AS "width",
    CASE WHEN "n" < 62 THEN "n" WHEN "n" < 3906 THEN "n" - 62 WHEN "n" < 242234 THEN "n" - 3906 ELSE "n" - 242234 END AS "m"
  FROM "ranked"
)
UPDATE "items" SET "sort_order" = chr(96 + "width") || (
  SELECT string_agg(
    substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ("m" / (62 ^ "p")::bigint % 62)::int + 1, 1),
    '' ORDER BY "p" DESC
  )
  FROM generate_series(0, "width" - 1) AS "p"
)
FROM "sized" WHERE "items"."id" = "sized"."id";--> statement-breakpoint

-- Duplicate tag names: the oldest keeps the name, the others become
-- "name (2)", "name (3)", ... The length limit is what an index entry can hold.
DO $$
DECLARE
  r record;
  suffix int;
BEGIN
  LOCK TABLE "tags" IN SHARE ROW EXCLUSIVE MODE;
  UPDATE "tags" SET "name" = left("name", 500) WHERE length("name") > 500;

  FOR r IN
    SELECT "id", "user_id", "name" FROM (
      SELECT "id", "user_id", "name", "date_created",
        row_number() OVER (PARTITION BY "user_id", "name" ORDER BY "date_created", "id") AS "copy"
      FROM "tags"
    ) AS t
    WHERE "copy" > 1
    ORDER BY "date_created", "id"
  LOOP
    suffix := 2;
    WHILE EXISTS (
      SELECT 1 FROM "tags"
      WHERE "user_id" = r."user_id" AND "name" = r."name" || ' (' || suffix || ')'
    ) LOOP
      suffix := suffix + 1;
    END LOOP;
    UPDATE "tags" SET "name" = r."name" || ' (' || suffix || ')' WHERE "id" = r."id";
  END LOOP;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "tags_user_name_unique" ON "tags" USING btree ("user_id","name");--> statement-breakpoint

CREATE INDEX "item_tags_tag_idx" ON "item_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE INDEX "items_user_type_date_idx" ON "items" USING btree ("user_id","type","date");--> statement-breakpoint
CREATE INDEX "items_user_type_updated_idx" ON "items" USING btree ("user_id","type","date_updated");--> statement-breakpoint
CREATE INDEX "items_parent_idx" ON "items" USING btree ("parent_item_id");--> statement-breakpoint
CREATE INDEX "notification_deliveries_pending_idx" ON "notification_deliveries" USING btree ("next_attempt_at") WHERE "notification_deliveries"."sent_at" IS NULL AND "notification_deliveries"."failed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "schedule_history_schedule_idx" ON "schedule_history" USING btree ("schedule_id");--> statement-breakpoint
CREATE INDEX "schedule_history_created_item_idx" ON "schedule_history" USING btree ("created_item_id");--> statement-breakpoint
CREATE INDEX "schedules_item_idx" ON "schedules" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "schedules_status_time_idx" ON "schedules" USING btree ("status","reminder_time");
