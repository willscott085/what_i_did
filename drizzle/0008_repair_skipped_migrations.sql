-- 0005 and 0007 have journal timestamps older than a migration before them, so
-- drizzle skipped them on databases that had already applied that migration.
-- Re-apply both. Safe to run when they are already in place.

-- 0005: cascade delete on items.parent_item_id.
-- Orphaned subtasks become top-level items so the constraint can be created.
UPDATE "items" SET "parent_item_id" = NULL
WHERE "parent_item_id" IS NOT NULL
  AND "parent_item_id" NOT IN (SELECT "id" FROM "items");--> statement-breakpoint
ALTER TABLE "items" DROP CONSTRAINT IF EXISTS "items_parent_item_id_fkey";--> statement-breakpoint
ALTER TABLE "items" DROP CONSTRAINT IF EXISTS "items_parent_item_id_items_id_fk";--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_parent_item_id_items_id_fk" FOREIGN KEY ("parent_item_id") REFERENCES "public"."items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint

-- 0007: one push subscription per endpoint, keeping the newest.
DELETE FROM "push_subscriptions" a
USING "push_subscriptions" b
WHERE a."endpoint" = b."endpoint"
  AND (a."date_created", a."id") < (b."date_created", b."id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "push_subscriptions_endpoint_unique" ON "push_subscriptions" USING btree ("endpoint");
