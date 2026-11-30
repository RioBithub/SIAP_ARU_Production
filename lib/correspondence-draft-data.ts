import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { senderTitle, signatureAccountName, type CorrespondenceLayout, type DraftSignatureSlot,
  type SignatureAccount } from "@/lib/correspondence-layout";
import { renderCorrespondencePdf } from "@/lib/correspondence-pdf";
import { correspondenceDocumentStem, type CorrespondenceDocumentInput } from "@/lib/correspondence-document";
import { insertLetterAttachment, type StoredLetterFile } from "@/lib/letter-uploads";
import type { SessionUser } from "@/lib/types";
import { saveProof } from "@/lib/v11-data";

export async function resolveCorrespondenceSigners(conn: Pick<PoolConnection, "query">, layout: CorrespondenceLayout) {
  if (!layout.signers.length) return layout;

  const [accounts] = await conn.query<(SignatureAccount & RowDataPacket)[]>(
    "SELECT id,name,alias,role,unit_name FROM siap_users WHERE is_active=1",
  );
  const byId = new Map(accounts.map(account => [account.id, account]));
  const byName = new Map<string, SignatureAccount | null>();
  const nameKey = (name: string) => name.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("id-ID");
  for (const account of accounts) {
    for (const name of [account.name, account.alias]) {
      const key = name && nameKey(name);
      if (!key) continue;
      const previous = byName.get(key);
      if (previous === undefined) byName.set(key, account);
      else if (previous?.id !== account.id) byName.set(key, null);
    }
  }

  return {
    ...layout,
    signers: layout.signers.map(person => {
      const account = person.user_id ? byId.get(person.user_id) : byName.get(nameKey(person.name));
      if (!account) {
        if (!person.name) throw new Error("Pilih akun penandatangan yang aktif atau isi nama penandatangan.");
        return person;
      }
      return {
        ...person, user_id: account.id, name: signatureAccountName(account),
        title: person.title || senderTitle(account).slice(0, 150),
      };
    }),
  };
}

type StoredDraft = {
  layout: CorrespondenceLayout;
  slots: DraftSignatureSlot[];
  attachmentId: string | null;
  documentSnapshot: Omit<CorrespondenceDocumentInput, "layout"> | null;
};
export async function correspondenceDraft(conn: Pick<PoolConnection, "query">, letterId: string): Promise<StoredDraft | null> {
  const [[row]] = await conn.query<RowDataPacket[]>(
    `SELECT generated_attachment_id,layout_json,signature_slots_json,document_snapshot
     FROM siap_correspondence_drafts WHERE letter_id=?`,
    [letterId],
  );
  return row ? {
    layout: JSON.parse(row.layout_json), slots: JSON.parse(row.signature_slots_json), attachmentId: row.generated_attachment_id,
    documentSnapshot: row.document_snapshot ? JSON.parse(row.document_snapshot) : null,
  } : null;
}

export function wordSourceId(draft: StoredDraft | null, sourceId: string | null | undefined, sourceKind?: string | null) {
  return sourceId && (draft?.attachmentId === sourceId || sourceKind === "GENERATED") ? sourceId : null;
}

export async function saveCorrespondencePdf(conn: PoolConnection, input: CorrespondenceDocumentInput & {
  id: string; userId: string;
}, staged: StoredLetterFile[]) {
  const { id: letterId, userId, layout: requestedLayout, ...snapshot } = input;
  const internal = input.direction === "INTERNAL";
  if (!input.body && !input.layout.blocks.length) throw new Error("Isi dokumen atau tambahkan tabel sebelum membuat PDF.");
  if (!internal && !input.layout.signers.length) throw new Error("Isi minimal satu penandatangan Surat Keluar.");
  if (!input.recipient) throw new Error("Pilih tujuan dokumen terlebih dahulu.");
  const layout = await resolveCorrespondenceSigners(conn, requestedLayout);
  const { bytes, slots } = await renderCorrespondencePdf({ ...snapshot, layout });
  const name = correspondenceDocumentStem(input, letterId) + ".pdf";
  const file = await saveProof(new File([new Uint8Array(bytes)], name, { type: "application/pdf" }), true, "ORIGINAL");
  staged.push(file);
  const id = await insertLetterAttachment(conn, letterId, userId, file, "ORIGINAL");
  await conn.execute(
    `INSERT INTO siap_correspondence_drafts (letter_id,generated_attachment_id,layout_json,signature_slots_json,document_snapshot)
      VALUES (?,?,?,?,?)
      ON DUPLICATE KEY UPDATE generated_attachment_id=VALUES(generated_attachment_id),
        layout_json=VALUES(layout_json),signature_slots_json=VALUES(signature_slots_json),document_snapshot=VALUES(document_snapshot)`,
    [letterId, id, JSON.stringify(layout), JSON.stringify(slots), JSON.stringify(snapshot)],
  );
  await conn.execute("UPDATE siap_letters SET active_original_attachment_id=? WHERE id=?", [id, letterId]);
  return { id, name };
}

export function canEditOutgoingDraft(user: SessionUser, letter: RowDataPacket) {
  return letter.direction === "OUTGOING" && ["DRAFT", "RETURNED_STAFF"].includes(letter.status) &&
    (user.role === "ROOT_ADMIN" || letter.created_by === user.id);
}
