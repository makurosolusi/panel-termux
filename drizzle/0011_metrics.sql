-- 0.9.0 detailed metrics (CPU clock proxy, per-site/service usage, tunnel, Postgres). New columns are nullable: old
-- rows simply have no reading. SQLite has no ADD COLUMN IF NOT EXISTS: the drizzle journal is the guard (as 0009/0010).
-- process_sample is WITHOUT ROWID like check_result: the composite PK is the table; pruned with metric_sample (7 days).
CREATE TABLE IF NOT EXISTS `process_sample` (
	`kind` text NOT NULL,
	`name` text NOT NULL,
	`at` integer NOT NULL,
	`cpu_pct` real,
	`rss_mb` real,
	PRIMARY KEY(`kind`, `name`, `at`)
) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `process_sample_at_idx` ON `process_sample` (`at`);--> statement-breakpoint
ALTER TABLE `metric_sample` ADD `battery_current_ma` integer;--> statement-breakpoint
ALTER TABLE `metric_sample` ADD `cpu_freq_pct` real;--> statement-breakpoint
ALTER TABLE `metric_sample` ADD `tunnel_req_per_min` real;--> statement-breakpoint
ALTER TABLE `metric_sample` ADD `tunnel_err_per_min` real;--> statement-breakpoint
ALTER TABLE `metric_sample` ADD `pg_size_mb` integer;--> statement-breakpoint
ALTER TABLE `metric_sample` ADD `pg_connections` integer;