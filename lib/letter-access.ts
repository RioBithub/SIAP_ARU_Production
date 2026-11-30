import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import { db } from "@/lib/db";
import type { SessionUser } from "@/lib/types";
import { REGISTER_ACC_ROLES, REGISTER_ACC_STATUS } from "@/lib/register-acc-types";
import { hasSecretariatRole } from "@/lib/correspondence-workflow";

export function letterAccess(user: SessionUser) {
  if (user.role === "ROOT_ADMIN") return { clause: "l.deleted_at IS NULL", params: [] };
  const registerAccess = REGISTER_ACC_ROLES.includes(user.role) ? "" : ` AND l.status<>'${REGISTER_ACC_STATUS}'`;
  const sharedRole = hasSecretariatRole(user) ? "SECRETARIAT" : user.role;
  return {
    clause: `(l.deleted_at IS NULL${registerAccess} AND (
      l.is_public=1 OR l.created_by=? OR l.current_owner_user_id=?
      OR (l.current_owner_user_id IS NULL AND l.\`current_role\` IN (?,?))
      OR EXISTS (SELECT 1 FROM siap_dispositions d WHERE d.letter_id=l.id
        AND (d.to_user_id=? OR d.from_user_id=? OR d.current_owner_user_id=?))
      OR EXISTS (
        SELECT 1 FROM siap_disposition_actions result
        JOIN siap_dispositions d ON d.id=result.disposition_id
        WHERE result.result_letter_id=l.id
          AND (d.to_user_id=? OR d.from_user_id=? OR d.current_owner_user_id=?
            OR EXISTS (SELECT 1 FROM siap_disposition_actions review
              WHERE review.disposition_id=d.id AND review.actor_user_id=?))
      )
      OR (l.status IN ('APPROVED','COMPLETED') AND EXISTS (
          SELECT 1 FROM siap_v11_letters v JOIN siap_v11_managers m ON m.scope='KSU'
          WHERE v.letter_id=l.id AND m.user_id=? AND ?='MANAGER'
            AND ((l.direction='INCOMING' AND l.document_type='INVOICE_MASUK')
              OR (l.direction='INTERNAL' AND v.kind IN ('PERSEKOT','PAYMENT_REQUEST')))
        ))
      OR (l.direction='INTERNAL' AND EXISTS (
        SELECT 1 FROM siap_v11_letters vn WHERE vn.letter_id=l.id
          AND (vn.nota_author_user_id=? OR (vn.nota_signature_assistant_user_id=? AND ?='SECRETARIAT'
            AND l.status IN ('DRAFT','RETURNED_STAFF')) OR (vn.nota_drafter_user_id=? AND ?='STAFF'))
      ))
      OR (l.direction='INTERNAL' AND l.status IN ('APPROVED','COMPLETED') AND EXISTS (
        SELECT 1 FROM siap_v11_nota_recipients r WHERE r.letter_id=l.id AND r.recipient_user_id=?
      ))
      OR EXISTS (SELECT 1 FROM siap_letter_actions a WHERE a.letter_id=l.id AND a.actor_user_id=?
        AND (l.direction<>'INTERNAL' OR a.action NOT IN ('UPLOAD_NOTA_SIGNATURE','RESPONSE')))
    ))`,
    params: [user.id, user.id, user.role, sharedRole, user.id, user.id, user.id,
      user.id, user.id, user.id, user.id, user.id, user.role, user.id, user.id, sharedRole,
      user.id, user.role, user.id, user.id],
  };
}

export async function getAccessibleLetter(user: SessionUser, id: string, conn: Pick<PoolConnection, "query"> = db, lock = false) {
  const access = letterAccess(user);
  const [rows] = await conn.query<RowDataPacket[]>(
    `SELECT l.* FROM siap_letters l WHERE l.id=? AND ${access.clause} LIMIT 1` + (lock ? " FOR UPDATE" : ""),
    [id, ...access.params]
  );
  return rows[0] ?? null;
}
