-- Migration: Create integrity_issues table for nightly read-only store report integrity checks.
-- Do NOT run automatically on production. Review and run on staging first.
--
-- Pre-check (read-only):
--   SHOW TABLES LIKE 'integrity_issues';
--
-- Rollback (ONLY if reverting this feature and losing logged findings is acceptable):
--   DROP TABLE IF EXISTS `integrity_issues`;

CREATE TABLE IF NOT EXISTS `integrity_issues` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `issue_key` VARCHAR(190) NOT NULL,
  `store_id` VARCHAR(60) NOT NULL,
  `store_name` VARCHAR(120) NULL,
  `issue_type` ENUM(
    'OPEN_LOWER_THAN_PREV_CLOSE',
    'OPEN_LOWER_THAN_LAST_CLOSE',
    'PACK_REAPPEARED_AFTER_CLOSED',
    'REPORT_TOTAL_MISMATCH',
    'CLOSING_COUNT_MISMATCH',
    'STALE_SOLDOUT_CONFLICT',
    'INTEGRITY_OVERRIDE'
  ) NOT NULL,
  `shift_id` VARCHAR(120) NULL,
  `shift_number` INT NULL,
  `shift_date` VARCHAR(40) NULL,
  `box_number` INT NULL,
  `pack_number` VARCHAR(60) NULL,
  `game_name` VARCHAR(120) NULL,
  `expected_value` VARCHAR(80) NULL,
  `actual_value` VARCHAR(80) NULL,
  `estimated_diff_dollars` DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  `message` VARCHAR(500) NOT NULL,
  `detected_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_integrity_issue_key` (`issue_key`),
  INDEX `idx_integrity_store_date` (`store_id`, `detected_at`),
  INDEX `idx_integrity_type` (`issue_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- If integrity_issues was already created earlier with only the original 4 ENUM values,
-- expand issue_type safely (idempotent; skips if already updated).
SET @needs_integrity_enum_update := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'integrity_issues'
    AND COLUMN_NAME = 'issue_type'
    AND (
      COLUMN_TYPE NOT LIKE '%INTEGRITY_OVERRIDE%'
      OR COLUMN_TYPE NOT LIKE '%STALE_SOLDOUT_CONFLICT%'
      OR COLUMN_TYPE NOT LIKE '%OPEN_LOWER_THAN_LAST_CLOSE%'
    )
);

SET @ddl_update_integrity_enum := IF(
  @needs_integrity_enum_update > 0,
  'ALTER TABLE `integrity_issues` MODIFY COLUMN `issue_type` ENUM(''OPEN_LOWER_THAN_PREV_CLOSE'',''OPEN_LOWER_THAN_LAST_CLOSE'',''PACK_REAPPEARED_AFTER_CLOSED'',''REPORT_TOTAL_MISMATCH'',''CLOSING_COUNT_MISMATCH'',''STALE_SOLDOUT_CONFLICT'',''INTEGRITY_OVERRIDE'') NOT NULL',
  'SELECT ''integrity_issues.issue_type ENUM already up to date — no change'' AS status'
);

PREPARE stmt_update_integrity_enum FROM @ddl_update_integrity_enum;
EXECUTE stmt_update_integrity_enum;
DEALLOCATE PREPARE stmt_update_integrity_enum;

-- Post-check:
--   SHOW COLUMNS FROM `integrity_issues` LIKE 'issue_type';
--   DESCRIBE `integrity_issues`;
