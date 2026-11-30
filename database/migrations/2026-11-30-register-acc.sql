CREATE TABLE IF NOT EXISTS siap_register_acc (
  letter_id CHAR(36) NOT NULL PRIMARY KEY,
  number_key VARCHAR(255) NOT NULL,
  request_key CHAR(36) NULL,
  source ENUM('GENERATED','UPLOAD','EXCEL') NOT NULL,
  signed TINYINT(1) NOT NULL DEFAULT 0,
  signed_attachment_id CHAR(36) NULL,
  cancelled_at DATETIME(6) NULL,
  cancelled_by CHAR(36) NULL,
  sheet_revision INT UNSIGNED NOT NULL DEFAULT 1,
  sheet_synced_revision INT UNSIGNED NOT NULL DEFAULT 0,
  sheet_spreadsheet_id VARCHAR(128) NULL,
  UNIQUE KEY uq_siap_register_acc_number (number_key),
  UNIQUE KEY uq_siap_register_acc_request (request_key),
  CONSTRAINT fk_register_acc_letter FOREIGN KEY (letter_id) REFERENCES siap_letters(id) ON DELETE CASCADE,
  CONSTRAINT fk_register_acc_cancelled_by FOREIGN KEY (cancelled_by) REFERENCES siap_users(id),
  CONSTRAINT fk_register_acc_signed FOREIGN KEY (signed_attachment_id) REFERENCES siap_attachments(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
