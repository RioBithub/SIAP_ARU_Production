import type { Role } from "@/lib/types";
import type { LetterSheetState } from "@/lib/letter-sheet-status";

export const REGISTER_ACC_STATUS = "REGISTERED_ACC";
export const REGISTER_ACC_ROLES: Role[] = ["ROOT_ADMIN", "STAFF", "MANAGER"];
export const REGISTER_ACC_PATH = "/letters/register-acc";
export const REGISTER_ACC_API = "/api/letters/register-acc";

export type RegisterAccDirection = "OUTGOING" | "INTERNAL";
export type RegisterAccSource = "GENERATED" | "UPLOAD" | "EXCEL";
export type RegisterAccAttachment = { id: string; name: string };

export type RegisterAccEntry = {
  id: string;
  direction: RegisterAccDirection;
  document_type: string;
  document_type_name: string;
  format_code: string;
  letter_number: string;
  letter_date: string;
  subject: string;
  recipient: string;
  summary: string | null;
  confidentiality: string;
  creator: string;
  source: RegisterAccSource;
  signed: boolean;
  cancelled: boolean;
  draft_pdf: RegisterAccAttachment | null;
  signed_pdf: RegisterAccAttachment | null;
  generated: boolean;
  external_file_url: string | null;
  sheets: LetterSheetState;
};
