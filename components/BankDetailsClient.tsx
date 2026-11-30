"use client";

import { useMemo, useState, type FormEvent } from "react";
import { bankDetailStatusLabels } from "@/lib/bank-detail-status";
import type { BankDetailAccountOption, BankDetailReport } from "@/lib/bank-details";
import { bankImportKind } from "@/lib/bank-import-kind";
import { canEditFinance } from "@/lib/permissions";
import type { SessionUser } from "@/lib/types";
import styles from "./BankDetailsClient.module.css";

const endpoint = "/api/finance/bank-statement/details";
const statementPath = "/finance/bank-statement";
const money = new Intl.NumberFormat("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const filterLabels = { ALL: "Semua mutasi", ...bankDetailStatusLabels };
const filters = ["ALL", "LINKED", "MISSING", "AMBIGUOUS"] as const;

type Filter = typeof filters[number];
type Period = BankDetailReport["period"];
type Props = {
  user: SessionUser;
  accounts: BankDetailAccountOption[];
  initialAccountId: string;
  initialPeriod: Period;
  initialReport: BankDetailReport | null;
  initialError: string;
  initialSuggested: boolean;
};

async function responseData<T>(response: Response): Promise<T> {
  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.ok) throw new Error(json?.error || "Permintaan rincian gagal.");
  return json.data;
}

const dateLabel = (value: string) => value.split("-").reverse().join("/");
const query = (id: string, period: Period) => new URLSearchParams({ account_id: id, ...period }).toString();

export default function BankDetailsClient({
  user, accounts, initialAccountId, initialPeriod, initialReport, initialError, initialSuggested,
}: Props) {
  const [accountId, setAccountId] = useState(initialAccountId);
  const [period, setPeriod] = useState(initialPeriod);
  const [useSuggested, setUseSuggested] = useState(initialSuggested);
  const [report, setReport] = useState(initialReport);
  const [filter, setFilter] = useState<Filter>("ALL");
  const [busy, setBusy] = useState<"report" | "upload" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(initialError);
  const account = accounts.find(row => row.id === accountId);
  const current = report?.account.id === accountId ? report.account : account;
  const locked = Number(current?.finance_locked) === 1;
  const canUpload = current && bankImportKind(current.bank_name) && canEditFinance(user.role) && (user.role === "ROOT_ADMIN" || !locked);

  async function load(id: string, nextPeriod: Period) {
    const search = query(id, nextPeriod);
    const next = await responseData<BankDetailReport>(await fetch(endpoint + "?" + search, { cache: "no-store" }));
    setReport(next);
    setFilter("ALL");
    window.history.replaceState(null, "", "?" + search);
  }

  async function apply(id: string, nextPeriod: Period) {
    setBusy("report");
    setMessage("");
    setError("");
    try {
      await load(id, nextPeriod);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Laporan gagal dimuat.");
    } finally {
      setBusy(null);
    }
  }

  function selectAccount(id: string) {
    const next = accounts.find(row => row.id === id);
    if (!next) return;
    const nextPeriod = useSuggested ? next.suggested_period : period;
    setAccountId(id);
    setPeriod(nextPeriod);
    setReport(null);
    void apply(id, nextPeriod);
  }

  function changeDate(field: keyof Period, value: string) {
    setPeriod(previous => ({ ...previous, [field]: value }));
    setUseSuggested(false);
  }

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = new FormData(form);
    body.set("account_id", accountId);
    setBusy("upload");
    setMessage("");
    setError("");
    try {
      const result = await responseData<{ inserted: number; duplicates: number; from: string; to: string }>(
        await fetch(endpoint, { method: "POST", body }));
      form.reset();
      setMessage(result.inserted
        ? `${result.inserted} baris rincian ditambahkan. ${result.duplicates} baris yang sudah ada dilewati.`
        : `Semua ${result.duplicates} baris sudah ada.`);
      const nextPeriod = { from: result.from, to: result.to };
      setPeriod(nextPeriod);
      setUseSuggested(false);
      await load(accountId, nextPeriod);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Excel gagal diimpor.");
    } finally {
      setBusy(null);
    }
  }

  const { counts, details, unlinked } = useMemo(() => {
    const transactions = report?.transactions ?? [];
    const counts = { ALL: transactions.length, LINKED: 0, MISSING: 0, AMBIGUOUS: 0 };
    for (const row of transactions) counts[row.status]++;
    const books = report?.rows ?? [];
    return {
      counts,
      details: new Map(books.map(row => [row.id, row])),
      unlinked: books.filter(row => row.status !== "LINKED"),
    };
  }, [report]);
  const visible = filter === "ALL" ? report?.transactions : report?.transactions.filter(row => row.status === filter);

  return <main className="page">
    <div className="page-head"><div>
      <h2>Rincian Rekening Koran</h2>
      <p>Lihat mutasi rekening dan rincian Buku Bank pada transaksi yang sudah cocok.</p>
    </div></div>
    {message && <div className={`success ${styles.space}`} role="status">{message}</div>}
    {error && <div className={`error ${styles.space}`} role="alert">{error}</div>}

    {accounts.length > 0 ? <section className={`card ${styles.space}`} aria-label="Filter rekening dan periode">
      <form className={styles.filters} onSubmit={event => { event.preventDefault(); void apply(accountId, period); }}>
        <label className="field"><span>Rekening</span>
          <select className="select" value={accountId} disabled={!!busy} onChange={event => selectAccount(event.target.value)}>
            {accounts.map(row => <option value={row.id} key={row.id}>{row.bank_name} · {row.account_number} · {row.account_name}</option>)}
          </select>
        </label>
        <label className="field"><span>Dari tanggal</span>
          <input className="input" type="date" value={period.from} required disabled={!!busy} onChange={event => changeDate("from", event.target.value)}/>
        </label>
        <label className="field"><span>Sampai tanggal</span>
          <input className="input" type="date" value={period.to} required disabled={!!busy} onChange={event => changeDate("to", event.target.value)}/>
        </label>
        <button className="btn btn-primary" disabled={!!busy}>{busy === "report" ? "Memuat…" : "Tampilkan"}</button>
      </form>
    </section> : <div className={`card ${styles.empty}`}>Belum ada rekening bank aktif.</div>}

    {current && locked && <p className={`notice ${styles.space}`}>Rekening dikunci untuk Finance. Mutasi, rincian, dan unduhan tetap tersedia.</p>}
    {canUpload && <details className={`card ${styles.disclosure} ${styles.space}`} key={accountId}>
      <summary>Impor rincian dari Excel</summary>
      <form className={`card-body ${styles.upload}`} onSubmit={upload}>
        <label className="field"><span>Laporan Buku Bank</span>
          <input className="input" type="file" name="file" accept=".xls,.xlsx" required disabled={!!busy}/>
          <small className="hint">.xls atau .xlsx, maksimal 10 MB. Pastikan bank dan nomor rekening sesuai.</small>
        </label>
        <button className="btn btn-primary" disabled={!!busy}>{busy === "upload" ? "Mengimpor…" : "Impor rincian"}</button>
      </form>
    </details>}

    {busy === "report" && !report && <div className={`card ${styles.empty}`} role="status">Memuat mutasi rekening…</div>}
    {report && <>
      <section className={`card ${styles.report} ${styles.space}`} aria-labelledby="bank-details-transactions" aria-busy={busy === "report"}>
        <div className={`card-head ${styles.reportHead}`}><div>
          <h3 id="bank-details-transactions">Mutasi Rekening Koran</h3>
          <p>{dateLabel(report.period.from)} – {dateLabel(report.period.to)} · {report.account.currency}</p>
        </div>
          <div className={styles.reportActions}>
            {user.role === "ROOT_ADMIN" && <a className="btn btn-secondary"
              href={statementPath + "?" + query(report.account.id, report.period) + "&manage_account=1"}>Kelola rekening</a>}
            <a className="btn btn-secondary" href={endpoint + "?" + query(report.account.id, report.period) + "&export=1"}>Unduh Excel</a>
          </div>
        </div>
        {counts.ALL > 0 && <div className={styles.statusFilters} role="group" aria-label="Saring status rincian">
          {filters.filter(status => status !== "AMBIGUOUS" || counts.AMBIGUOUS > 0).map(status =>
            <button type="button" className={styles.statusFilter} key={status} aria-pressed={filter === status}
              onClick={() => setFilter(status)}>{filterLabels[status]} <strong>{counts[status]}</strong></button>)}
        </div>}
        <div className="table-wrap"><table className={`table ${styles.statement}`}>
          <thead><tr><th scope="col">Tanggal</th><th scope="col">Mutasi</th><th scope="col">Debit</th>
            <th scope="col">Kredit</th><th scope="col">Saldo</th><th scope="col">Rincian Buku Bank</th></tr></thead>
          <tbody>
            {visible?.map(row => {
              const day = row.transaction_at.slice(0, 10);
              const detail = row.detail_id ? details.get(row.detail_id) : undefined;
              return <tr key={row.id}>
                <td className="nowrap">{dateLabel(day)}</td>
                <td className={styles.description}>
                  {row.balance === null ? row.description :
                    <a className={styles.link} href={statementPath + "?" + query(report.account.id, { from: day, to: day }) + "#transaction-" + row.id}>{row.description}</a>}
                  {row.reference_no && <small className={`muted ${styles.metadata}`}>Ref. {row.reference_no}</small>}
                </td>
                <td className={`mono ${styles.number}`}>{row.debit_amount ? money.format(row.debit_amount) : "–"}</td>
                <td className={`mono ${styles.number}`}>{row.credit_amount ? money.format(row.credit_amount) : "–"}</td>
                <td className={`mono ${styles.number}`}>{row.balance === null
                  ? <span aria-label="Saldo awal belum tersedia" title="Saldo awal belum tersedia">–</span>
                  : money.format(row.balance)}</td>
                <td className={styles.detail}>
                  {detail ? <details className={styles.bookDetail}>
                    <summary>
                      {detail.description}
                      {detail.proof_no && <small className={`muted ${styles.metadata}`}>No. bukti {detail.proof_no}</small>}
                    </summary>
                    <dl>
                      <dt>Debet buku</dt><dd>{money.format(detail.debit_amount)}</dd>
                      <dt>Kredit buku</dt><dd>{money.format(detail.credit_amount)}</dd>
                      <dt>Saldo buku</dt><dd>{money.format(detail.balance)}</dd>
                    </dl>
                  </details> : <span className={`badge ${row.status === "AMBIGUOUS" ? "purple" : "orange"}`}>{bankDetailStatusLabels[row.status]}</span>}
                </td>
              </tr>;
            })}
            {!visible?.length && <tr><td colSpan={6} className={styles.empty}>
              {counts.ALL === 0 ? "Belum ada mutasi rekening pada periode ini." : "Tidak ada mutasi dengan status ini."}
            </td></tr>}
          </tbody>
        </table></div>
      </section>

      {unlinked.length > 0 && <details className={`card ${styles.disclosure} ${styles.space}`} key={query(report.account.id, report.period)} open={counts.ALL === 0 || undefined}>
        <summary>Rincian Buku Bank belum tertaut <span className="muted">({unlinked.length})</span></summary>
        <div className="table-wrap"><table className="table">
          <thead><tr><th scope="col">Tanggal</th><th scope="col">Keterangan Buku Bank</th><th scope="col">No. Bukti</th>
            <th scope="col">Debet Buku</th><th scope="col">Kredit Buku</th><th scope="col">Saldo Buku</th><th scope="col">Status</th></tr></thead>
          <tbody>{unlinked.map(row => <tr key={row.id}>
            <td className="nowrap">{dateLabel(row.entry_date)}</td><td>{row.description}</td><td>{row.proof_no || "–"}</td>
            <td className="mono nowrap">{money.format(row.debit_amount)}</td><td className="mono nowrap">{money.format(row.credit_amount)}</td>
            <td className="mono nowrap">{money.format(row.balance)}</td>
            <td><span className={`badge ${row.status === "AMBIGUOUS" ? "purple" : "gray"}`}>{bankDetailStatusLabels[row.status]}</span></td>
          </tr>)}</tbody>
        </table></div>
      </details>}
      {report.imports.length > 0 && <details className={`card ${styles.disclosure}`}>
        <summary>Riwayat Impor Rincian <span className="muted">({report.imports.length})</span></summary>
        <div className="table-wrap"><table className="table">
          <thead><tr><th scope="col">File sumber</th><th scope="col">Periode</th><th scope="col">Ditambahkan</th><th scope="col">Dilewati</th></tr></thead>
          <tbody>{report.imports.map(item => <tr key={item.id}>
            <td>{item.document_id ? <a className={styles.link} href={`/api/finance/bank-documents/${item.document_id}/download`}>{item.original_name}</a> : item.original_name}</td>
            <td>{dateLabel(item.period_from)} – {dateLabel(item.period_to)}</td><td>{item.inserted_count}</td><td>{item.duplicate_count}</td>
          </tr>)}</tbody>
        </table></div>
      </details>}
    </>}
  </main>;
}
