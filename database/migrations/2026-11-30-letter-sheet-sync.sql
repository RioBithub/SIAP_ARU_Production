CREATE TABLE IF NOT EXISTS siap_letter_sheet_sync (
  letter_id CHAR(36) PRIMARY KEY,
  revision INT UNSIGNED NOT NULL DEFAULT 1,
  synced_revision INT UNSIGNED NOT NULL DEFAULT 0,
  spreadsheet_id VARCHAR(128) NULL,
  public_token CHAR(43) CHARACTER SET ascii COLLATE ascii_bin NULL UNIQUE,
  removed_at DATETIME(6) NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  next_attempt_at DATETIME(6) NOT NULL,
  INDEX idx_siap_letter_sheet_pending (next_attempt_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @siap_letter_sheet_backfill = IF(
  EXISTS (SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='siap_letters' AND COLUMN_NAME='legacy_import_key'),
  'INSERT IGNORE INTO siap_letter_sheet_sync (letter_id,next_attempt_at) SELECT id,UTC_TIMESTAMP(6) FROM siap_letters
   WHERE legacy_import_key IS NULL AND deleted_at IS NULL
   AND (direction=''OUTGOING'' OR (direction=''INTERNAL'' AND document_type=''NOTA_DINAS''))',
  'SELECT 1'
);
PREPARE siap_letter_sheet_stmt FROM @siap_letter_sheet_backfill;
EXECUTE siap_letter_sheet_stmt;
DEALLOCATE PREPARE siap_letter_sheet_stmt;
