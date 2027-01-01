CREATE TABLE "agent_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"position" bigint GENERATED ALWAYS AS IDENTITY (sequence name "agent_calls_position_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" text NOT NULL,
	"tool" text NOT NULL,
	"actor" text NOT NULL,
	"date" text NOT NULL,
	"size" integer DEFAULT 0 NOT NULL,
	"undoes" text[]
);
--> statement-breakpoint
CREATE TABLE "agent_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"call_id" text NOT NULL,
	"table_name" text NOT NULL,
	"operation" text NOT NULL,
	"row_key" jsonb NOT NULL,
	"old_values" jsonb,
	"new_values" jsonb,
	CONSTRAINT "agent_changes_operation_check" CHECK ("agent_changes"."operation" IN ('insert', 'update', 'delete'))
);
--> statement-breakpoint
ALTER TABLE "agent_changes" ADD CONSTRAINT "agent_changes_call_id_agent_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."agent_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_calls_user_date_idx" ON "agent_calls" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "agent_changes_call_idx" ON "agent_changes" USING btree ("call_id");--> statement-breakpoint

-- The rest is written by hand: drizzle-kit knows neither triggers nor
-- deferrable foreign keys. It reads and changes no existing row.

-- Undo puts rows back in any order, so it defers these keys until its end.
-- For every other write nothing changes: INITIALLY IMMEDIATE checks them as
-- before, and a cascade is never deferred. Found by table and not by name, so
-- that an unexpected name cannot make this fail.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conrelid::regclass AS tbl, conname FROM pg_constraint
    WHERE contype = 'f' AND conrelid IN (
      '"public"."items"'::regclass,
      '"public"."item_tags"'::regclass,
      '"public"."item_metadata"'::regclass,
      '"public"."schedules"'::regclass,
      '"public"."schedule_history"'::regclass
    )
  LOOP
    EXECUTE format('ALTER TABLE %s ALTER CONSTRAINT %I DEFERRABLE INITIALLY IMMEDIATE', r.tbl, r.conname);
  END LOOP;
END $$;--> statement-breakpoint

-- Copies one changed row to agent_changes. The arguments are the columns of the
-- table's primary key.
CREATE FUNCTION "public"."agent_journal"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  old_row jsonb := to_jsonb(OLD);
  new_row jsonb := to_jsonb(NEW);
  key_values jsonb;
BEGIN
  SELECT jsonb_object_agg(k, coalesce(old_row, new_row) -> k) INTO key_values
  FROM unnest(TG_ARGV) AS k;

  IF TG_OP = 'UPDATE' THEN
    IF NOT new_row @> key_values THEN
      RAISE EXCEPTION 'An agent cannot change the key of a row in %', TG_TABLE_NAME;
    END IF;
    SELECT jsonb_object_agg(o.key, o.value), jsonb_object_agg(o.key, new_row -> o.key)
    INTO old_row, new_row
    FROM jsonb_each(old_row) AS o
    WHERE o.value IS DISTINCT FROM new_row -> o.key;
    IF old_row IS NULL THEN RETURN NULL; END IF;
  END IF;

  INSERT INTO "public"."agent_changes" ("call_id", "table_name", "operation", "row_key", "old_values", "new_values")
  VALUES (current_setting('app.agent_call'), TG_TABLE_NAME, lower(TG_OP), key_values, old_row, new_row);
  RETURN NULL;
END $$;--> statement-breakpoint

-- Only a transaction that sets app.agent_call is recorded. The condition is on
-- the trigger, so the owner's writes never run the function. On a connection
-- that an agent has used the setting is '', not null.
CREATE TRIGGER "agent_journal" AFTER INSERT OR UPDATE OR DELETE ON "public"."tags" FOR EACH ROW WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal"('id');--> statement-breakpoint
CREATE TRIGGER "agent_journal" AFTER INSERT OR UPDATE OR DELETE ON "public"."items" FOR EACH ROW WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal"('id');--> statement-breakpoint
CREATE TRIGGER "agent_journal" AFTER INSERT OR UPDATE OR DELETE ON "public"."item_tags" FOR EACH ROW WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal"('item_id', 'tag_id');--> statement-breakpoint
CREATE TRIGGER "agent_journal" AFTER INSERT OR UPDATE OR DELETE ON "public"."item_metadata" FOR EACH ROW WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal"('item_id');--> statement-breakpoint
CREATE TRIGGER "agent_journal" AFTER INSERT OR UPDATE OR DELETE ON "public"."schedules" FOR EACH ROW WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal"('id');--> statement-breakpoint
CREATE TRIGGER "agent_journal" AFTER INSERT OR UPDATE OR DELETE ON "public"."schedule_history" FOR EACH ROW WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal"('id');--> statement-breakpoint

-- TRUNCATE runs no row triggers, so an agent cannot use it at all.
CREATE FUNCTION "public"."agent_journal_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'An agent cannot truncate %', TG_TABLE_NAME;
END $$;--> statement-breakpoint
CREATE TRIGGER "agent_journal_truncate" BEFORE TRUNCATE ON "public"."tags" FOR EACH STATEMENT WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal_truncate"();--> statement-breakpoint
CREATE TRIGGER "agent_journal_truncate" BEFORE TRUNCATE ON "public"."items" FOR EACH STATEMENT WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal_truncate"();--> statement-breakpoint
CREATE TRIGGER "agent_journal_truncate" BEFORE TRUNCATE ON "public"."item_tags" FOR EACH STATEMENT WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal_truncate"();--> statement-breakpoint
CREATE TRIGGER "agent_journal_truncate" BEFORE TRUNCATE ON "public"."item_metadata" FOR EACH STATEMENT WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal_truncate"();--> statement-breakpoint
CREATE TRIGGER "agent_journal_truncate" BEFORE TRUNCATE ON "public"."schedules" FOR EACH STATEMENT WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal_truncate"();--> statement-breakpoint
CREATE TRIGGER "agent_journal_truncate" BEFORE TRUNCATE ON "public"."schedule_history" FOR EACH STATEMENT WHEN (NULLIF(current_setting('app.agent_call', true), '') IS NOT NULL) EXECUTE FUNCTION "public"."agent_journal_truncate"();
