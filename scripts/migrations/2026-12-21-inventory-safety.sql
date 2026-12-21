-- ============================================================================
-- LottoTrack Pro — Inventory Safety Migration (2026-12-21)
-- Covers audit items: #5, #6, #11, #25
--
-- IMPORTANT:
--   1. DO NOT run this directly on production without running it on STAGING first.
--   2. Take a verified MySQL backup (mysqldump + binlog position) BEFORE running.
--   3. Run Section 1 (PRE-CHECKS) first and review every result manually.
--   4. Confirm exact FK and index names on the live DB before executing Section 2.
--   5. App code works BOTH before and after this migration.
-- ============================================================================

-- ============================================================================
-- SECTION 1: READ-ONLY PRE-CHECKS (run these first, do not skip)
-- ============================================================================

-- 1a. (#5) Inspect live foreign key names and delete rules on the 5 tables
SELECT
  rc.TABLE_NAME,
  rc.CONSTRAINT_NAME,
  rc.REFERENCED_TABLE_NAME,
  rc.DELETE_RULE,
  kcu.COLUMN_NAME,
  kcu.REFERENCED_COLUMN_NAME
FROM information_schema.REFERENTIAL_CONSTRAINTS rc
JOIN information_schema.KEY_COLUMN_USAGE kcu
  ON kcu.CONSTRAINT_SCHEMA = rc.CONSTRAINT_SCHEMA
 AND kcu.CONSTRAINT_NAME = rc.CONSTRAINT_NAME
 AND kcu.TABLE_NAME = rc.TABLE_NAME
WHERE rc.CONSTRAINT_SCHEMA = DATABASE()
  AND rc.TABLE_NAME IN (
    'day_box_sales',
    'shift_box_sales',
    'store_ticket_requests',
    'store_approved_tickets',
    'ticket_stock_allocations'
  )
ORDER BY rc.TABLE_NAME, rc.CONSTRAINT_NAME;

-- 1b. (#6) Inspect existing unique indexes on store_inventory
SHOW INDEX FROM `store_inventory`;

-- 1c. (#6) Check for duplicate (store_id, pack_number) rows (must return 0 rows)
SELECT `store_id`, `pack_number`, COUNT(*) AS `dup_count`
FROM `store_inventory`
GROUP BY `store_id`, `pack_number`
HAVING COUNT(*) > 1;

-- 1d. (#6) Check for pack_number shared across different stores (informational)
SELECT `pack_number`, GROUP_CONCAT(DISTINCT `store_id`) AS `stores`, COUNT(*) AS `row_count`
FROM `store_inventory`
GROUP BY `pack_number`
HAVING COUNT(DISTINCT `store_id`) > 1;

-- 1e. (#11) Check active_dispensers columns and row count (including empty/null rows preserved on boot)
SHOW COLUMNS FROM `active_dispensers`;
SELECT
  COUNT(*) AS `total_rows`,
  SUM(CASE WHEN `game_name` IS NULL OR `game_name` IN ('EMPTY', 'Empty Slot') OR `pack_number` IS NULL OR `pack_number` = '---' THEN 1 ELSE 0 END) AS `empty_or_legacy_rows`
FROM `active_dispensers`;

-- 1f. (#25) Check for blank or unexpected status values in store_pending_tickets
SELECT `status`, COUNT(*) AS `cnt`
FROM `store_pending_tickets`
GROUP BY `status`;

SELECT `id`, `store_id`, `barcode`, `pack_number`, `status`, `updated_at`
FROM `store_pending_tickets`
WHERE `status` = '' OR `status` IS NULL
   OR `status` NOT IN ('PENDING_SETUP', 'CONFIGURED', 'COMPLETED', 'RETURNED')
LIMIT 100;


-- ============================================================================
-- SECTION 2: MIGRATION (run on STAGING first, then PRODUCTION after approval)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- #5: Replace ON DELETE CASCADE with ON DELETE RESTRICT on 5 inventory/report FKs
-- Adjust constraint names if Section 1a shows different live names.
-- ----------------------------------------------------------------------------
ALTER TABLE `day_box_sales`
  DROP FOREIGN KEY `fk_day_box_report`,
  ADD CONSTRAINT `fk_day_box_report`
    FOREIGN KEY (`report_id`) REFERENCES `daily_reports` (`id`)
    ON DELETE RESTRICT;

ALTER TABLE `shift_box_sales`
  DROP FOREIGN KEY `fk_shift_box_report`,
  ADD CONSTRAINT `fk_shift_box_report`
    FOREIGN KEY (`shift_id`) REFERENCES `shift_reports` (`id`)
    ON DELETE RESTRICT;

ALTER TABLE `store_ticket_requests`
  DROP FOREIGN KEY `fk_req_game`,
  ADD CONSTRAINT `fk_req_game`
    FOREIGN KEY (`game_id`) REFERENCES `lottery_ticket_catalog` (`game_id`)
    ON DELETE RESTRICT;

ALTER TABLE `store_approved_tickets`
  DROP FOREIGN KEY `fk_appr_game`,
  ADD CONSTRAINT `fk_appr_game`
    FOREIGN KEY (`game_id`) REFERENCES `lottery_ticket_catalog` (`game_id`)
    ON DELETE RESTRICT;

ALTER TABLE `ticket_stock_allocations`
  DROP FOREIGN KEY `fk_alloc_game`,
  ADD CONSTRAINT `fk_alloc_game`
    FOREIGN KEY (`game_id`) REFERENCES `lottery_ticket_catalog` (`game_id`)
    ON DELETE RESTRICT;

-- ----------------------------------------------------------------------------
-- #6: Scope store_inventory unique key to (store_id, pack_number)
-- Adjust `pack_number` index name if Section 1b shows a different unique key name.
-- Run ONLY if Section 1c returned 0 duplicate (store_id, pack_number) rows.
-- ----------------------------------------------------------------------------
ALTER TABLE `store_inventory`
  DROP INDEX `pack_number`,
  ADD UNIQUE KEY `uk_store_inv_store_pack` (`store_id`, `pack_number`);

-- ----------------------------------------------------------------------------
-- #11: Add nullable store_id column + index to active_dispensers
-- Additive & backward-compatible with current app code.
-- Backfill existing legacy rows only after confirming which store owns them
-- (currently syncStateToNormalizedTables syncs store_amigo only).
-- Note: server.js migrateCleanData no longer executes destructive DELETE FROM
-- statements on day_box_sales, shift_box_sales, or active_dispensers at startup.
-- ----------------------------------------------------------------------------
ALTER TABLE `active_dispensers`
  ADD COLUMN `store_id` VARCHAR(60) NULL AFTER `box_number`,
  ADD INDEX `idx_dispenser_store` (`store_id`);

-- Optional backfill ONLY after senior developer verifies active_dispensers contains only store_amigo rows:
-- UPDATE `active_dispensers` SET `store_id` = 'store_amigo' WHERE `store_id` IS NULL;

-- ----------------------------------------------------------------------------
-- #25: Extend store_pending_tickets.status ENUM to include COMPLETED & RETURNED
-- Matches server.js writes (previously non-strict MySQL could coerce them to '').
-- ----------------------------------------------------------------------------
ALTER TABLE `store_pending_tickets`
  MODIFY COLUMN `status` ENUM('PENDING_SETUP', 'CONFIGURED', 'COMPLETED', 'RETURNED') NOT NULL DEFAULT 'PENDING_SETUP';


-- ============================================================================
-- SECTION 3: POST-CHECK VERIFICATION
-- ============================================================================

SELECT TABLE_NAME, CONSTRAINT_NAME, DELETE_RULE
FROM information_schema.REFERENTIAL_CONSTRAINTS
WHERE CONSTRAINT_SCHEMA = DATABASE()
  AND TABLE_NAME IN (
    'day_box_sales',
    'shift_box_sales',
    'store_ticket_requests',
    'store_approved_tickets',
    'ticket_stock_allocations'
  )
ORDER BY TABLE_NAME;

SHOW INDEX FROM `store_inventory` WHERE Key_name = 'uk_store_inv_store_pack';
SHOW COLUMNS FROM `active_dispensers` LIKE 'store_id';
SHOW COLUMNS FROM `store_pending_tickets` LIKE 'status';


-- ============================================================================
-- SECTION 4: ROLLBACK (use only if reverting this migration)
-- ============================================================================

/*
-- Rollback #25 (ONLY safe if 0 rows have status IN ('COMPLETED', 'RETURNED')):
-- SELECT COUNT(*) FROM `store_pending_tickets` WHERE `status` IN ('COMPLETED', 'RETURNED');
ALTER TABLE `store_pending_tickets`
  MODIFY COLUMN `status` ENUM('PENDING_SETUP', 'CONFIGURED') NOT NULL DEFAULT 'PENDING_SETUP';

-- Rollback #11:
ALTER TABLE `active_dispensers`
  DROP INDEX `idx_dispenser_store`,
  DROP COLUMN `store_id`;

-- Rollback #6 (ONLY safe if 0 duplicate pack_number rows exist across stores):
-- SELECT `pack_number`, COUNT(*) FROM `store_inventory` GROUP BY `pack_number` HAVING COUNT(*) > 1;
ALTER TABLE `store_inventory`
  DROP INDEX `uk_store_inv_store_pack`,
  ADD UNIQUE KEY `pack_number` (`pack_number`);

-- Rollback #5 (restores ON DELETE CASCADE):
ALTER TABLE `day_box_sales`
  DROP FOREIGN KEY `fk_day_box_report`,
  ADD CONSTRAINT `fk_day_box_report`
    FOREIGN KEY (`report_id`) REFERENCES `daily_reports` (`id`)
    ON DELETE CASCADE;

ALTER TABLE `shift_box_sales`
  DROP FOREIGN KEY `fk_shift_box_report`,
  ADD CONSTRAINT `fk_shift_box_report`
    FOREIGN KEY (`shift_id`) REFERENCES `shift_reports` (`id`)
    ON DELETE CASCADE;

ALTER TABLE `store_ticket_requests`
  DROP FOREIGN KEY `fk_req_game`,
  ADD CONSTRAINT `fk_req_game`
    FOREIGN KEY (`game_id`) REFERENCES `lottery_ticket_catalog` (`game_id`)
    ON DELETE CASCADE;

ALTER TABLE `store_approved_tickets`
  DROP FOREIGN KEY `fk_appr_game`,
  ADD CONSTRAINT `fk_appr_game`
    FOREIGN KEY (`game_id`) REFERENCES `lottery_ticket_catalog` (`game_id`)
    ON DELETE CASCADE;

ALTER TABLE `ticket_stock_allocations`
  DROP FOREIGN KEY `fk_alloc_game`,
  ADD CONSTRAINT `fk_alloc_game`
    FOREIGN KEY (`game_id`) REFERENCES `lottery_ticket_catalog` (`game_id`)
    ON DELETE CASCADE;
*/
