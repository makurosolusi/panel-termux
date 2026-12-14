-- 0.12.1 the phone's own DNS failure (name did not resolve) is stored with the probe, so the panel does not blame the tunnel.
-- Nullable: old rows have no reading. SQLite has no ADD COLUMN IF NOT EXISTS: the drizzle journal is the guard (as 0009-0011).
ALTER TABLE `check_result` ADD `dns` integer;
