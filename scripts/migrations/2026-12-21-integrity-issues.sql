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
    'PACK_REAPPEARED_AFTER_CLOSED',
    'REPORT_TOTAL_MISMATCH',
    'CLOSING_COUNT_MISMATCH'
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

-- Post-check:
--   DESCRIBE `integrity_issues`;
