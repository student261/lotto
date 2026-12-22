-- ============================================================================
-- LottoTrack Pro — Guided Tour Migration (2026-12-22)
-- Feature: First-time Owner Guided Tour completion flag (store_users.tour_seen)
--
-- IMPORTANT:
--   1. DO NOT run directly on production without running on STAGING first.
--   2. Take a verified MySQL backup BEFORE running on live.
--   3. Run Section 1 (PRE-CHECKS) first and review results.
--   4. server.js also runs ensureColumn(db, 'store_users', 'tour_seen',
--      'TINYINT(1) NOT NULL DEFAULT 1') at startup (server.js:986).
--   5. Existing users default to 1 (already seen, so existing stores are never
--      shown the new-owner tour). New store owners created after deployment are
--      inserted explicitly with tour_seen = 0 (server.js:6545, 6988, 9090-9093).
-- ============================================================================

-- ============================================================================
-- SECTION 1: READ-ONLY PRE-CHECKS (run these first)
-- ============================================================================

-- 1a. Verify whether store_users.tour_seen already exists in the target schema
SELECT
  COLUMN_NAME,
  COLUMN_TYPE,
  IS_NULLABLE,
  COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE()
  AND TABLE_NAME = 'store_users'
  AND COLUMN_NAME = 'tour_seen';

-- 1b. Inspect existing store_users roles before adding DEFAULT 1
SELECT `role`, COUNT(*) AS `user_count`
FROM `store_users`
GROUP BY `role`
ORDER BY `role`;


-- ============================================================================
-- SECTION 2: MIGRATION (idempotent; safe whether ensureColumn ran or not)
-- ============================================================================

SET @has_tour_seen := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'store_users'
    AND COLUMN_NAME = 'tour_seen'
);

SET @ddl_add_tour_seen := IF(
  @has_tour_seen = 0,
  'ALTER TABLE `store_users` ADD COLUMN `tour_seen` TINYINT(1) NOT NULL DEFAULT 1',
  'SELECT ''store_users.tour_seen already exists — no change'' AS status'
);

PREPARE stmt_add_tour_seen FROM @ddl_add_tour_seen;
EXECUTE stmt_add_tour_seen;
DEALLOCATE PREPARE stmt_add_tour_seen;


-- ============================================================================
-- SECTION 3: READ-ONLY POST-CHECKS (verify after running Section 2)
-- ============================================================================

SHOW COLUMNS FROM `store_users` LIKE 'tour_seen';

SELECT
  COUNT(*) AS `total_users`,
  SUM(CASE WHEN `tour_seen` = 1 THEN 1 ELSE 0 END) AS `seen_users`,
  SUM(CASE WHEN `tour_seen` = 0 THEN 1 ELSE 0 END) AS `unseen_users`
FROM `store_users`;


-- ============================================================================
-- SECTION 4: ROLLBACK (run manually ONLY if rolling back the tour feature)
-- Note: Only drop after rolling back server.js, otherwise startup ensureColumn()
--       will recreate the column on next boot.
-- ============================================================================

-- SET @has_tour_seen_rb := (
--   SELECT COUNT(*)
--   FROM information_schema.COLUMNS
--   WHERE TABLE_SCHEMA = DATABASE()
--     AND TABLE_NAME = 'store_users'
--     AND COLUMN_NAME = 'tour_seen'
-- );
-- SET @ddl_drop_tour_seen := IF(
--   @has_tour_seen_rb > 0,
--   'ALTER TABLE `store_users` DROP COLUMN `tour_seen`',
--   'SELECT ''store_users.tour_seen already absent — no change'' AS status'
-- );
-- PREPARE stmt_drop_tour_seen FROM @ddl_drop_tour_seen;
-- EXECUTE stmt_drop_tour_seen;
-- DEALLOCATE PREPARE stmt_drop_tour_seen;
