CREATE TABLE "realtime_meeting_stats" (
	"meeting_id" text NOT NULL,
	"worker_id" text NOT NULL,
	"team_id" text,
	"hops" jsonb NOT NULL,
	"stt_seconds" double precision DEFAULT 0 NOT NULL,
	"stt_down" integer DEFAULT 0 NOT NULL,
	"stt_limit" integer DEFAULT 0 NOT NULL,
	"ended" boolean DEFAULT false NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "realtime_meeting_stats_meeting_id_worker_id_pk" PRIMARY KEY("meeting_id","worker_id")
);
--> statement-breakpoint
CREATE TABLE "realtime_ticket_uses" (
	"nonce" text PRIMARY KEY NOT NULL,
	"meeting_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "realtime_meeting_stats" ADD CONSTRAINT "realtime_meeting_stats_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;