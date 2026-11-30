export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.NODE_ENV === "production" &&
      process.env.NEXT_PHASE !== "phase-production-build" && process.env.ARU_SHEETS_SERVICE_ACCOUNT_FILE) {
    const { startLetterSheetSync } = await import("@/lib/letter-sheet-sync");
    startLetterSheetSync();
  }
}
