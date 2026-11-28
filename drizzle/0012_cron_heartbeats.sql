-- Dead-man signal for the external scheduler (cron-job.org): each cron route records the time of its last successful
-- run here, and /api/health reports "degraded" when the 5-minute jobs have not run for 30 minutes. One row per job.

CREATE TABLE IF NOT EXISTS "cron_heartbeats" (
  "name" text PRIMARY KEY,
  "last_success_at" timestamp with time zone NOT NULL
);--> statement-breakpoint

ALTER TABLE "cron_heartbeats" ENABLE ROW LEVEL SECURITY;
