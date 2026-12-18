ALTER TABLE "teams" ADD COLUMN "meety_defaults" jsonb;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "role" text;--> statement-breakpoint
ALTER TABLE "usage_events" ADD COLUMN "calls" integer DEFAULT 1 NOT NULL;