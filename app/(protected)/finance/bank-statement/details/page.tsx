import BankDetailsClient from "@/components/BankDetailsClient";
import { requireRoles } from "@/lib/auth";
import { isBankDetailDate } from "@/lib/bank-detail-workbook";
import { getBankDetailAccounts, getBankDetails, type BankDetailReport } from "@/lib/bank-details";
import { FINANCE_VIEW_ROLES } from "@/lib/types";

export default async function Page({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const user = await requireRoles(FINANCE_VIEW_ROLES);
  const { accounts, defaultPeriod } = await getBankDetailAccounts();
  const account = accounts.find(row => row.id === searchParams.account_id) ?? accounts[0];
  const suggested = account?.suggested_period ?? defaultPeriod;
  const { from, to } = searchParams;
  const fromQuery = typeof from === "string" && isBankDetailDate(from) ? from : null;
  const toQuery = typeof to === "string" && isBankDetailDate(to) ? to : null;
  const period = { from: fromQuery ?? suggested.from, to: toQuery ?? suggested.to };
  let report: BankDetailReport | null = null;
  let error = "";
  if (account) {
    try {
      report = await getBankDetails(account.id, period.from, period.to);
    } catch (cause) {
      error = cause instanceof Error && !("code" in cause) ? cause.message : "Rincian rekening koran gagal dimuat.";
    }
  }
  return <BankDetailsClient
    key={`${account?.id}-${period.from}-${period.to}`}
    user={user}
    accounts={accounts}
    initialAccountId={account?.id ?? ""}
    initialPeriod={period}
    initialReport={report}
    initialError={error}
    initialSuggested={!fromQuery && !toQuery}
  />;
}
