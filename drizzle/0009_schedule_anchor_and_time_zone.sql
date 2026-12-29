ALTER TABLE "schedules" ADD COLUMN "anchor_time" text;--> statement-breakpoint
UPDATE "schedules" SET "anchor_time" = "reminder_time";--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "time_zone" text;
