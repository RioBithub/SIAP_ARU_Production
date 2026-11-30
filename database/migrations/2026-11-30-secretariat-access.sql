SET @siap_secretariat_sql = IF(
  EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='siap_users' AND COLUMN_NAME='secretariat_access'
  ),
  'SELECT 1',
  'ALTER TABLE siap_users ADD COLUMN secretariat_access TINYINT(1) NOT NULL DEFAULT 0'
);
PREPARE siap_secretariat_stmt FROM @siap_secretariat_sql;
EXECUTE siap_secretariat_stmt;
DEALLOCATE PREPARE siap_secretariat_stmt;
