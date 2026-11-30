SET @siap_bank_trash_ddl = IF(
  EXISTS (SELECT 1 FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='siap_bank_accounts' AND COLUMN_NAME='trashed_at'),
  'SELECT 1',
  'ALTER TABLE siap_bank_accounts ADD COLUMN trashed_at DATETIME(6) NULL'
);
PREPARE siap_bank_trash_stmt FROM @siap_bank_trash_ddl;
EXECUTE siap_bank_trash_stmt;
DEALLOCATE PREPARE siap_bank_trash_stmt;
