"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAppDialog } from "@/components/AppDialogProvider";
import AttachmentActions from "@/components/AttachmentActions";
import BusinessDocumentFields from "@/components/BusinessDocumentFields";
import CorrespondenceLayoutFields from "@/components/CorrespondenceLayoutFields";
import Modal from "@/components/Modal";
import LetterSheetAction, { LetterSheetBadge } from "@/components/LetterSheetAction";
import { isBusinessDocument } from "@/lib/business-documents";
import { emptyCorrespondenceLayout, type SignatureAccount } from "@/lib/correspondence-layout";
import { NOTA_NUMBER_CODES } from "@/lib/correspondence-number-source";
import { REGISTER_ACC_API as api, type RegisterAccDirection, type RegisterAccEntry } from "@/lib/register-acc-types";
import type { RegisterAccSync } from "@/lib/register-acc-sheets";
import type { SessionUser } from "@/lib/types";
import { jakartaDate } from "@/lib/v11-workflow";
import styles from "./RegisterAccClient.module.css";

type DocumentType = { code: string; name: string };
type Format = { id: string; code: string; name: string; document_type: string; is_active: number };
type CreateMode = "GENERATED" | "UPLOAD";
type NumberPreview = { query: string; rendered?: string; error?: string };
type ImportResult = { inserted: number; duplicates: number; invalid: number; issues: string[]; sync: RegisterAccSync };

async function requestData<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  const json = await response.json().catch(() => null);
  if (!response.ok || !json?.ok) throw new Error(json?.error || "Register ACC belum dapat diproses.");
  return json.data;
}

function dateLabel(date: string) {
  return date.split("-").reverse().join("/");
}

function signatureLabel(signed: boolean) {
  return signed ? "Sudah ditandatangani" : "Belum ditandatangani";
}

function SignBadge({ signed }: { signed: boolean }) {
  return <span className={signed ? "badge green" : "badge orange"}>{signatureLabel(signed)}</span>;
}

function RegisterBadge({ cancelled }: { cancelled: boolean }) {
  return <span className={cancelled ? "badge red" : "badge blue"}>{cancelled ? "Dibatalkan" : "Terdaftar"}</span>;
}

export default function RegisterAccClient({ user }: { user: SessionUser }) {
  const dialog = useAppDialog();
  const [rows, setRows] = useState<RegisterAccEntry[]>([]);
  const [formats, setFormats] = useState<Format[]>([]);
  const [types, setTypes] = useState<DocumentType[]>([]);
  const [signerAccounts, setSignerAccounts] = useState<SignatureAccount[]>([user]);
  const [setupError, setSetupError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [message, setMessage] = useState("");
  const [warning, setWarning] = useState("");
  const [error, setError] = useState("");
  const [modalError, setModalError] = useState("");
  const [createMode, setCreateMode] = useState<CreateMode | null>(null);
  const [requestKey, setRequestKey] = useState("");
  const [direction, setDirection] = useState<RegisterAccDirection>("OUTGOING");
  const [documentType, setDocumentType] = useState("SURAT_UMUM");
  const [formatId, setFormatId] = useState("");
  const [letterDate, setLetterDate] = useState(jakartaDate);
  const [letterNumber, setLetterNumber] = useState("");
  const [numberPreview, setNumberPreview] = useState<NumberPreview | null>(null);
  const [layout, setLayout] = useState(emptyCorrespondenceLayout);
  const [importOpen, setImportOpen] = useState(false);
  const [importResult, setImportResult] = useState<ImportResult | null>(null);
  const [selected, setSelected] = useState<RegisterAccEntry | null>(null);

  const outgoing = direction === "OUTGOING";
  const letterType = outgoing ? documentType : "NOTA_DINAS";
  const availableFormats = outgoing
    ? formats.filter(format => format.document_type === documentType)
    : formats.filter(format => NOTA_NUMBER_CODES.some(code => code === format.code))
      .sort((a, b) => NOTA_NUMBER_CODES.findIndex(code => code === a.code) - NOTA_NUMBER_CODES.findIndex(code => code === b.code));
  const selectedFormat = availableFormats.find(format => format.id === formatId) ?? availableFormats[0];
  const hasExistingNumber = Boolean(letterNumber.trim());
  const previewQuery = createMode && selectedFormat && letterDate && !hasExistingNumber
    ? new URLSearchParams({ format_id: selectedFormat.id, date: letterDate, document_type: letterType }).toString()
    : "";
  const currentPreview = numberPreview?.query === previewQuery ? numberPreview : null;

  const load = useCallback(async (query: string) => {
    setLoading(true);
    try {
      setRows(await requestData<RegisterAccEntry[]>(api + "?" + new URLSearchParams({ q: query })));
      setAppliedQuery(query);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Daftar register belum dapat dimuat.");
    } finally {
      setLoading(false);
    }
  }, []);

  const openEntry = useCallback(async (id: string) => {
    setModalError("");
    try {
      const [entry] = await requestData<RegisterAccEntry[]>(api + "?" + new URLSearchParams({ id }));
      if (entry) setSelected(entry);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Rincian surat belum dapat dimuat.");
    }
  }, []);

  useEffect(() => {
    void load("");
    const id = new URLSearchParams(window.location.search).get("letter_id");
    if (id) void openEntry(id);
    void Promise.all([
      requestData<Format[]>("/api/admin/number-formats"),
      requestData<DocumentType[]>("/api/admin/document-types?direction=OUTGOING&active=1"),
      requestData<SignatureAccount[]>("/api/users/lookup"),
    ]).then(([numberFormats, documentTypes, accounts]) => {
      const active = numberFormats.filter(format => Number(format.is_active));
      const usable = documentTypes.filter(type => active.some(format => format.document_type === type.code));
      setFormats(active);
      setTypes(usable);
      setDocumentType(usable.find(type => type.code === "SURAT_UMUM")?.code ?? usable[0]?.code ?? "");
      setSignerAccounts(accounts);
    }).catch(cause => setSetupError(cause instanceof Error ? cause.message : "Pengaturan persuratan belum dapat dimuat."));
  }, [load, openEntry]);

  useEffect(() => {
    setNumberPreview(null);
    if (!previewQuery) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void requestData<{ rendered: string }>("/api/admin/number-formats/preview?" + previewQuery, { signal: controller.signal })
        .then(({ rendered }) => {
          if (!controller.signal.aborted) setNumberPreview({ query: previewQuery, rendered });
        }).catch(cause => {
          if (!controller.signal.aborted) setNumberPreview({
            query: previewQuery,
            error: cause instanceof Error ? cause.message : "Perkiraan nomor belum dapat dimuat.",
          });
        });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [previewQuery]);

  function clearFeedback() {
    setError("");
    setWarning("");
    setMessage("");
    setModalError("");
  }

  function startCreate(mode: CreateMode) {
    clearFeedback();
    setCreateMode(mode);
    setRequestKey(window.crypto.randomUUID());
    setDirection("OUTGOING");
    setFormatId("");
    setLetterDate(jakartaDate());
    setLetterNumber("");
    setLayout(emptyCorrespondenceLayout());
  }

  function showSync(result: RegisterAccSync) {
    setWarning(result.state === "SYNCED" ? "" : result.message || "Sinkronisasi Google Sheets menunggu giliran.");
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!createMode || !selectedFormat || busy) return;
    clearFeedback();
    const form = new FormData(event.currentTarget);
    const fields = Object.fromEntries(form);
    const metadata = {
      ...fields, file: undefined, source: createMode, direction, document_type: letterType,
      number_format_id: selectedFormat.id, request_key: requestKey, signed: fields.signed === "1",
      document_layout: createMode === "GENERATED" ? layout : undefined,
      business: typeof fields.business === "string" ? JSON.parse(fields.business) : undefined,
    };
    const body = new FormData();
    body.set("metadata", JSON.stringify(metadata));
    const file = form.get("file");
    if (file instanceof File && file.size) body.set("file", file);
    setBusy(true);
    try {
      const result = await requestData<{ id: string; number: string; sync: RegisterAccSync }>(api, { method: "POST", body });
      setCreateMode(null);
      setMessage("Surat " + result.number + " sudah terdaftar.");
      showSync(result.sync);
      setQ("");
      await load("");
      await openEntry(result.id);
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : "Surat belum dapat disimpan.");
    } finally {
      setBusy(false);
    }
  }

  async function importExcel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setModalError("");
    setBusy(true);
    try {
      const result = await requestData<ImportResult>(api + "/excel", { method: "POST", body: new FormData(form) });
      form.reset();
      setImportResult(result);
      showSync(result.sync);
      setQ("");
      await load("");
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : "Excel belum dapat diimpor.");
    } finally {
      setBusy(false);
    }
  }

  async function uploadPdf(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setModalError("");
    setBusy(true);
    try {
      const { sync } = await requestData<{ sync: RegisterAccSync }>(api + "/" + selected.id + "/pdf", { method: "POST", body: data });
      form.reset();
      setMessage(data.get("signed") === "1" ? "PDF bertanda tangan tersimpan di register yang sama." : "PDF tersimpan di register.");
      showSync(sync);
      await load(appliedQuery);
      await openEntry(selected.id);
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : "PDF belum dapat disimpan.");
    } finally {
      setBusy(false);
    }
  }

  async function syncNow() {
    clearFeedback();
    setBusy(true);
    try {
      const result = await requestData<RegisterAccSync>(api + "/sync", { method: "POST" });
      showSync(result);
      if (result.state === "SYNCED") setMessage(result.synced ? result.synced + " entri disinkronkan ke Google Sheets." : "Register sudah sinkron.");
      await load(appliedQuery);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Register belum dapat disinkronkan.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelEntry() {
    if (!selected || selected.cancelled || busy) return;
    const confirmed = await dialog.confirm({
      title: "Batalkan surat terdaftar?",
      message: selected.letter_number + " · " + selected.subject,
      detail: "Nomor, berkas, dan entri di Google Sheets tetap tercatat dengan status Dibatalkan.",
      confirmLabel: "Batalkan surat",
      tone: "danger",
    });
    if (!confirmed) return;
    setModalError("");
    setBusy(true);
    try {
      const { sync } = await requestData<{ sync: RegisterAccSync }>(api + "/" + selected.id + "/cancel", { method: "POST" });
      setMessage("Surat dibatalkan dan tetap tercatat di register.");
      showSync(sync);
      await load(appliedQuery);
      await openEntry(selected.id);
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : "Surat belum dapat dibatalkan.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="page">
    <header className={"page-head " + styles.header}>
      <div><h2>Register ACC</h2><p>Surat Keluar dan Nota Dinas langsung tercatat saat disimpan.</p></div>
      <div className={styles.createOptions}>
        <div>
          <button className="btn btn-primary" aria-describedby="register-create-hint" disabled={busy} onClick={() => startCreate("GENERATED")}>Buat Surat</button>
          <span id="register-create-hint" className="hint">Tulis surat dari template SIAP.</span>
        </div>
        <div>
          <button className="btn btn-secondary" aria-describedby="register-upload-hint" disabled={busy} onClick={() => startCreate("UPLOAD")}>Daftarkan PDF</button>
          <span id="register-upload-hint" className="hint">Unggah PDF yang sudah Anda miliki.</span>
        </div>
      </div>
    </header>

    {message && <p className="success" role="status">{message}</p>}
    {warning && <p className="notice" role="status">{warning}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    <section className={"card " + styles.card} aria-label="Daftar Register ACC">
      <div className={styles.toolbar}>
        <form className={styles.search} onSubmit={event => { event.preventDefault(); setError(""); void load(q.trim()); }}>
          <input className="input" aria-label="Cari di register" placeholder="Cari nomor, perihal, atau tujuan" maxLength={100} value={q} onChange={event => setQ(event.target.value)}/>
          <button className="btn btn-secondary" disabled={loading}>Cari</button>
        </form>
        <div className={styles.actions}>
          <button className="btn btn-secondary" disabled={busy} onClick={() => { clearFeedback(); setImportResult(null); setImportOpen(true); }}>Impor Excel</button>
          <a className="btn btn-secondary" href={api + "/excel?" + new URLSearchParams({ q: appliedQuery })}>Unduh Excel</a>
          {rows.some(row => row.sheets === "PENDING") && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void syncNow()}>Sinkronkan Sheets</button>}
        </div>
      </div>
      <div className="table-wrap"><table className="table">
        <thead><tr><th scope="col">Surat</th><th scope="col">Tanggal</th><th scope="col">Tujuan</th><th scope="col">Status</th><th scope="col">Tanda tangan</th><th scope="col">Google Sheets</th><th scope="col">Aksi</th></tr></thead>
        <tbody>
          {rows.map(row => <tr key={row.id}>
            <td className={styles.subject}><button type="button" className={styles.textButton} onClick={() => void openEntry(row.id)}>{row.subject}</button>
              <small className="muted">{row.letter_number} · {row.document_type_name}</small></td>
            <td className="nowrap">{dateLabel(row.letter_date)}</td>
            <td>{row.recipient}</td><td><RegisterBadge cancelled={row.cancelled}/></td><td><SignBadge signed={row.signed}/></td><td><LetterSheetBadge state={row.sheets}/></td>
            <td><button type="button" className="btn btn-secondary nowrap" onClick={() => void openEntry(row.id)}>Buka</button></td>
          </tr>)}
          {!rows.length && <tr><td colSpan={7} className={styles.empty}>{loading ? "Memuat register…" : appliedQuery ? "Surat yang dicari belum ditemukan." : "Belum ada surat terdaftar."}</td></tr>}
        </tbody>
      </table></div>
    </section>

    {createMode && <Modal title={createMode === "GENERATED" ? "Buat Surat" : "Daftarkan PDF"}
      subtitle={createMode === "GENERATED"
        ? "Isi surat di SIAP. Draf PDF dibuat sekaligus didaftarkan saat disimpan."
        : "Daftarkan PDF draf atau PDF yang sudah ditandatangani."}
      onClose={() => { if (!busy) setCreateMode(null); }}>
      <form className="form-grid" onSubmit={create}>
        <label className="field"><span>Arah surat</span>
          <select className="select" value={direction} disabled={busy} onChange={event => { setDirection(event.target.value as RegisterAccDirection); setFormatId(""); }}>
            <option value="OUTGOING">Surat Keluar</option><option value="INTERNAL">Nota Dinas</option>
          </select>
        </label>
        {outgoing && <label className="field"><span>Jenis Surat Keluar</span>
          <select className="select" value={documentType} disabled={busy} required onChange={event => { setDocumentType(event.target.value); setFormatId(""); }}>
            {types.map(type => <option key={type.code} value={type.code}>{type.name}</option>)}
          </select>
        </label>}
        <label className="field"><span>Format nomor</span>
          <select className="select" value={selectedFormat?.id ?? ""} required disabled={busy} onChange={event => setFormatId(event.target.value)}>
            {!selectedFormat && <option value="">Format belum tersedia</option>}
            {availableFormats.map(format => <option key={format.id} value={format.id}>{format.name}</option>)}
          </select>
        </label>
        <label className="field"><span>Nomor surat yang sudah ada</span>
          <input className="input" name="letter_number" maxLength={255} placeholder="Kosongkan untuk nomor otomatis" disabled={busy}
            value={letterNumber} onChange={event => setLetterNumber(event.target.value)}/>
          {hasExistingNumber && <span className="hint">Nomor ini akan dicatat saat disimpan.</span>}
        </label>
        <label className="field"><span>Tanggal surat</span><input className="input" name="letter_date" type="date" value={letterDate}
          onChange={event => setLetterDate(event.target.value)} required disabled={busy}/></label>
        <label className="field"><span>Sifat</span><select className="select" name="confidentiality" disabled={busy}>
          <option value="BIASA">Biasa</option><option value="PENTING">Penting</option><option value="RAHASIA">Rahasia</option>
        </select></label>
        {!hasExistingNumber && <div className={"field full notice " + styles.numberPreview} role="status">
          <b>Perkiraan nomor surat</b>
          {currentPreview?.rendered && <strong>{currentPreview.rendered}</strong>}
          <span>{currentPreview?.error || (currentPreview?.rendered ? "Nomor resmi ditetapkan saat surat disimpan."
            : previewQuery ? "Menghitung perkiraan nomor…" : "Pilih format nomor dan tanggal surat.")}</span>
        </div>}
        <label className="field full"><span>Perihal</span><input className="input" name="subject" maxLength={500} required disabled={busy}/></label>
        <label className="field full"><span>Tujuan surat</span><input className="input" name="recipient" maxLength={255} required disabled={busy}/></label>

        {createMode === "GENERATED" && outgoing && isBusinessDocument(documentType) &&
          <BusinessDocumentFields key={documentType} documentType={documentType} outgoing/>}
        <label className="field full"><span>{createMode === "GENERATED" ? "Isi surat" : "Ringkasan"}</span>
          <textarea className="textarea" name="summary" maxLength={5000} required={createMode === "GENERATED" && layout.blocks.length === 0} disabled={busy}/>
        </label>
        {createMode === "GENERATED"
          ? <CorrespondenceLayoutFields layout={layout} onChange={setLayout} outgoing={outgoing} signerAccounts={signerAccounts} disabled={busy}/>
          : <>
            <label className="field full"><span>File PDF</span><input className="input" type="file" name="file" accept=".pdf,application/pdf" required disabled={busy}/></label>
            <label className="field full"><span>Status tanda tangan</span>
              <select className="select" name="signed" disabled={busy}>
                <option value="0">Belum ditandatangani</option><option value="1">Sudah ditandatangani</option>
              </select>
            </label>
          </>}
        {(setupError || modalError) && <p className="error field full" role="alert">{modalError || setupError}</p>}
        <div className={"field full " + styles.formActions}><button className="btn btn-primary" disabled={busy || !selectedFormat}>
          {busy ? "Menyimpan…" : createMode === "GENERATED" ? "Buat PDF dan Daftarkan" : "Daftarkan Surat"}
        </button></div>
      </form>
    </Modal>}

    {importOpen && <Modal title="Impor Excel Register ACC" onClose={() => { if (!busy) setImportOpen(false); }}>
      <form className="form-grid" onSubmit={importExcel}>
        <p className="field full muted">Gunakan template Register ACC atau workbook Form Persuratan ARU.</p>
        <label className="field full"><span>File Excel</span><input className="input" name="file" type="file" accept=".xls,.xlsx" required disabled={busy}/></label>
        <div className={"field full " + styles.formActions}>
          <a className="btn btn-secondary" href={api + "/excel?template=1"}>Unduh Template</a>
          <button className="btn btn-primary" disabled={busy}>{busy ? "Mengimpor…" : "Impor"}</button>
        </div>
      </form>
      {modalError && <p className="error" role="alert">{modalError}</p>}
      {importResult && <div className="notice" role="status">
        <b>{importResult.inserted} terdaftar · {importResult.duplicates} sudah ada · {importResult.invalid} perlu diperiksa</b>
        {!!importResult.issues.length && <ul>{importResult.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
      </div>}
    </Modal>}

    {selected && <Modal title={selected.letter_number} subtitle={selected.document_type_name + " · " + dateLabel(selected.letter_date)}
      onClose={() => { if (!busy) setSelected(null); }}>
      <div className={styles.detail}>
        <div className={styles.actions}><RegisterBadge cancelled={selected.cancelled}/><SignBadge signed={selected.signed}/><LetterSheetBadge state={selected.sheets}/></div>
        <h4>{selected.subject}</h4>
        <dl className={styles.meta}><dt>Tujuan</dt><dd>{selected.recipient}</dd><dt>Dicatat oleh</dt><dd>{selected.creator}</dd><dt>Sifat</dt><dd>{selected.confidentiality}</dd></dl>
        {selected.summary && <p className={styles.body}>{selected.summary}</p>}
        {selected.draft_pdf && <div className="kpi-row"><b>PDF utama</b><AttachmentActions id={selected.draft_pdf.id} name={selected.draft_pdf.name}
          word={selected.generated ? { letterId: selected.id, sourceId: selected.draft_pdf.id } : undefined}/></div>}
        {selected.signed_pdf && <div className="kpi-row"><b>PDF bertanda tangan</b><AttachmentActions id={selected.signed_pdf.id} name={selected.signed_pdf.name}/></div>}
        {selected.external_file_url && <a className="btn btn-secondary" href={selected.external_file_url} rel="noreferrer" target="_blank">Buka Dokumen dari Excel ↗</a>}
        {!selected.cancelled && <form className={"form-grid " + styles.upload} onSubmit={uploadPdf}>
          <label className="field full"><span>{selected.signed_pdf ? "Ganti PDF bertanda tangan" : "Unggah PDF"}</span>
            <input className="input" name="file" type="file" accept=".pdf,application/pdf" required disabled={busy}/>
          </label>
          <label className="field"><span>Status PDF</span><select className="select" name="signed" defaultValue="1" disabled={busy}>
            <option value="1">Sudah ditandatangani</option><option value="0">Belum ditandatangani</option>
          </select></label>
          <div className={styles.formActions}><button className="btn btn-primary" disabled={busy}>{busy ? "Menyimpan…" : "Simpan PDF"}</button></div>
        </form>}
        <div className={styles.actions}>
          {!selected.cancelled && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void cancelEntry()}>Batalkan surat</button>}
          {user.role === "ROOT_ADMIN" && <LetterSheetAction key={selected.id} id={selected.id} state={selected.sheets}
            onChanged={async () => { await load(appliedQuery); await openEntry(selected.id); }}/>}
        </div>
        {modalError && <p className="error" role="alert">{modalError}</p>}
      </div>
    </Modal>}
  </main>;
}
