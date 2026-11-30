export type LetterSheetState = "SYNCED" | "PENDING" | "UNCONFIGURED" | "REMOVING" | "REMOVED";

export function letterSheetState(row: { revision: number | null; synced_revision: number | null; removed_at: unknown }, configured = true): LetterSheetState {
  const pending = row.revision !== row.synced_revision;
  if (row.removed_at) return pending ? "REMOVING" : "REMOVED";
  if (!configured) return "UNCONFIGURED";
  return row.revision !== null && !pending ? "SYNCED" : "PENDING";
}
