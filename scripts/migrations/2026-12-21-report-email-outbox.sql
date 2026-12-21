-- ============================================================================
-- Migration: 2026-12-21-report-email-outbox.sql
-- Purpose:   Persistent email outbox for automatic Shift/Day report emails
--            with deduplication and retry metadata.
-- Safety:    DO NOT run directly on production without testing on staging first.
-- ============================================================================

-- 1. PRE-CHECK (read-only)
SELECT COUNT(*) AS existing_table_count
FROM information_schema.tables
WHERE table_schema = DATABASE()
  AND table_name = 'report_email_outbox';

-- 2. MIGRATION (idempotent)
CREATE TABLE IF NOT EXISTS `report_email_outbox` (
  `id` BIGINT AUTO_INCREMENT PRIMARY KEY,
  `store_id` VARCHAR(60) NOT NULL,
  `report_type` ENUM('SHIFT', 'DAY') NOT NULL,
  `report_id` VARCHAR(120) NOT NULL,
  `version` INT NOT NULL DEFAULT 1,
  `recipient` VARCHAR(190) NOT NULL,
  `subject` VARCHAR(255) NOT NULL,
  `html_body` MEDIUMTEXT NOT NULL,
  `status` ENUM('QUEUED', 'SENT', 'FAILED') NOT NULL DEFAULT 'QUEUED',
  `attempts` INT NOT NULL DEFAULT 0,
  `next_attempt_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_error` TEXT NULL,
  `brevo_message_id` VARCHAR(190) NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `sent_at` TIMESTAMP NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_outbox_dedupe` (`store_id`, `report_type`, `report_id`, `recipient`, `version`),
  INDEX `idx_outbox_due` (`status`, `next_attempt_at`),
  INDEX `idx_outbox_store` (`store_id`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3. POST-CHECK (read-only)
SHOW INDEX FROM `report_email_outbox`;
SELECT status, COUNT(*) AS rows_count
FROM `report_email_outbox`
GROUP BY status;

-- 4. ROLLBACK (manual only — exports/backups recommended before dropping)
-- DROP TABLE IF EXISTS `report_email_outbox`;
