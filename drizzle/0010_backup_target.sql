-- Backup target per run (PLAN/10 N11). Every run before 0.8.0 went to S3, so the default backfills them. SQLite has no
-- ADD COLUMN IF NOT EXISTS: the drizzle journal is the guard (pending migrations run in one transaction, so a crash
-- rolls back the ALTER together with its journal row; same as 0009).
ALTER TABLE `backup_run` ADD `target` text DEFAULT 's3' NOT NULL;
--> statement-breakpoint
-- Installs that already had S3 configured keep it as the active target; new installs default to Google Drive.
-- Non-secret settings are stored as plain text (settings.service). OR IGNORE keeps a value the owner already set.
INSERT OR IGNORE INTO `setting` (`key`, `value`)
SELECT 'backup.target', 's3'
WHERE EXISTS (SELECT 1 FROM `setting` WHERE `key` = 'backup.s3_bucket');
