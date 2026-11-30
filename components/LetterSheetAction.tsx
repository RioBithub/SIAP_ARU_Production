"use client";

import { useState } from "react";
import { useAppDialog } from "@/components/AppDialogProvider";
import type { LetterSheetState } from "@/lib/letter-sheet-status";

const labels: Record<LetterSheetState, string> = {
  SYNCED: "Tersinkron", PENDING: "Menunggu sinkron", UNCONFIGURED: "Belum terhubung",
  REMOVING: "Menunggu penghapusan", REMOVED: "Dihapus dari Sheets",
};

export function LetterSheetBadge({ state }: { state: LetterSheetState }) {
  return <span className={state === "SYNCED" ? "badge green" : "badge gray"}>{labels[state]}</span>;
}

export default function LetterSheetAction({ id, state, onChanged }: {
  id: string; state: LetterSheetState; onChanged: () => Promise<void>;
}) {
  const dialog = useAppDialog();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (state === "REMOVED") return null;

  async function remove() {
    if (state !== "REMOVING" && !await dialog.confirm({
      title: "Hapus permanen dari Google Sheets?",
      message: "Baris surat yang dibuat SIAP di tab per jenis akan dihapus dan tautan unduhnya dicabut.",
      confirmLabel: "Hapus dari Sheets", tone: "danger",
    })) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/letters/" + encodeURIComponent(id) + "/sheet", { method: "DELETE" });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.ok) throw new Error(result?.error || "Baris Sheets belum dapat dihapus.");
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Baris Sheets belum dapat dihapus.");
    } finally {
      setBusy(false);
    }
  }

  return <div>
    <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void remove()}>
      {busy ? "Menghapus dari Sheets…" : state === "REMOVING" ? "Ulangi Hapus dari Sheets" : "Hapus Permanen dari Sheets"}
    </button>
    {error && <div className="error" role="alert">{error}</div>}
  </div>;
}
