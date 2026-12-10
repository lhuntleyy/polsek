import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  FilePlus2,
  Loader2,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Upload,
  X
} from "lucide-react";
import { api } from "../lib/api";
import type { Region, Role } from "../lib/types";
import {
  AGAMA_OPTIONS,
  REPORT_KIND_LABEL,
  emptyMissing,
  emptyPerson,
  emptyReport,
  formatIncidentTime,
  isMissingPerson,
  type Letterhead,
  type LpPerson,
  type MissingPersonData,
  type CrimeType,
  type PoliceReportData,
  type PoliceReportSummary,
  type ReportData,
  type ReportKind
} from "../lib/lp";
import { formatWib, formatWibDate } from "../lib/format";
import { KehilanganDocument } from "./KehilanganDocument";
import { LpDocument } from "./LpDocument";

type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;

interface PoliceReportPageProps {
  role: Role;
  /** Daftar kelurahan/desa (polygon wilkum) untuk kolom TKP wajib. */
  regions: Region[];
  onToast: Toast;
}

type Mode =
  | { kind: "list" }
  | { kind: "edit"; id?: string; reportKind?: ReportKind }
  | { kind: "view"; id: string }
  | { kind: "letterhead" };

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : "Coba lagi.";
}

export function PoliceReportPage({ role, regions, onToast }: PoliceReportPageProps) {
  const canEdit = ["admin", "pawas", "piket"].includes(role);
  const isAdmin = role === "admin";
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [letterhead, setLetterhead] = useState<Letterhead | null>(null);
  const [crimeTypes, setCrimeTypes] = useState<CrimeType[]>([]);

  useEffect(() => {
    api
      .letterhead()
      .then((result) => setLetterhead(result.letterhead))
      .catch((cause) => onToast({ title: "Gagal memuat kop surat", message: errorText(cause), type: "danger" }));
    api
      .crimeTypes()
      .then((result) => setCrimeTypes(result.items))
      .catch(() => setCrimeTypes([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="view is-active" data-view-panel="lp" style={{ overflowY: "auto" }}>
      <div className="page-head">
        <div>
          <div className="eyebrow">SPKT · PRO JUSTITIA</div>
          <h2>
            Laporan Polisi <span className="muted">· Model A/B</span>
          </h2>
          <p>Pilih jenis laporan, isi formulir, pratinjau, lalu cetak atau simpan sebagai PDF.</p>
        </div>
        <div className="page-actions">
          <div className="segmented">
            <button
              type="button"
              className={mode.kind !== "letterhead" ? "is-active" : ""}
              onClick={() => setMode({ kind: "list" })}
            >
              Daftar LP
            </button>
            {isAdmin ? (
              <button
                type="button"
                className={mode.kind === "letterhead" ? "is-active" : ""}
                onClick={() => setMode({ kind: "letterhead" })}
              >
                Kop Surat
              </button>
            ) : null}
          </div>
          {canEdit && mode.kind === "list" ? (
            <>
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => setMode({ kind: "edit", reportKind: "lp" })}
              >
                <FilePlus2 size={14} /> LP Tindak Pidana
              </button>
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => setMode({ kind: "edit", reportKind: "kehilangan_orang" })}
              >
                <FilePlus2 size={14} /> Kehilangan Orang
              </button>
            </>
          ) : null}
        </div>
      </div>

      {!letterhead ? (
        <div className="panel data-empty">Memuat...</div>
      ) : mode.kind === "list" ? (
        <ReportList
          regions={regions}
          canEdit={canEdit}
          canDelete={canEdit}
          isAdmin={isAdmin}
          onOpen={(id) => setMode({ kind: "view", id })}
          onEdit={(id) => setMode({ kind: "edit", id })}
          onToast={onToast}
        />
      ) : mode.kind === "edit" ? (
        <ReportForm
          id={mode.id}
          reportKind={mode.reportKind ?? "lp"}
          letterhead={letterhead}
          regions={regions}
          crimeTypes={crimeTypes}
          onCancel={() => setMode(mode.id ? { kind: "view", id: mode.id } : { kind: "list" })}
          onSaved={(id) => setMode({ kind: "view", id })}
          onToast={onToast}
        />
      ) : mode.kind === "view" ? (
        <ReportView
          id={mode.id}
          letterhead={letterhead}
          canEdit={canEdit}
          onBack={() => setMode({ kind: "list" })}
          onEdit={() => setMode({ kind: "edit", id: mode.id })}
          onToast={onToast}
        />
      ) : (
        <LetterheadForm
          letterhead={letterhead}
          onSaved={(next) => {
            setLetterhead(next);
            setMode({ kind: "list" });
          }}
          onToast={onToast}
        />
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ list */

function ReportList({
  regions,
  canEdit,
  canDelete,
  isAdmin,
  onOpen,
  onEdit,
  onToast
}: {
  regions: Region[];
  canEdit: boolean;
  canDelete: boolean;
  isAdmin: boolean;
  onOpen: (id: string) => void;
  onEdit: (id: string) => void;
  onToast: Toast;
}) {
  const [items, setItems] = useState<PoliceReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const regionName = useMemo(() => new Map(regions.map((region) => [region.id, region.name])), [regions]);
  const [search, setSearch] = useState("");

  async function load(term = search) {
    setLoading(true);
    try {
      setItems((await api.policeReports(term)).items);
    } catch (cause) {
      onToast({ title: "Gagal memuat LP", message: errorText(cause), type: "danger" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void load(search), 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  /** Admin menghapus langsung; pawas/piket mengajukan permintaan yang harus disetujui. */
  async function remove(item: PoliceReportSummary) {
    let reason: string | undefined;
    if (isAdmin) {
      const answer = window.prompt(
        `Hapus permanen LP ${item.reportNo}?\nData LP tidak bisa dikembalikan.\n\nKetik HAPUS untuk melanjutkan.`,
        ""
      );
      if (answer === null) return;
      if (answer.trim().toUpperCase() !== "HAPUS") {
        onToast({ title: "Penghapusan dibatalkan", message: "Konfirmasi tidak sesuai.", type: "info" });
        return;
      }
    } else {
      const answer = window.prompt(
        `Ajukan penghapusan LP ${item.reportNo}?\nLP baru terhapus setelah disetujui admin.\n\nTulis alasan penghapusan:`,
        ""
      );
      if (answer === null) return;
      reason = answer.trim() || undefined;
    }
    try {
      const result = await api.deletePoliceReport(item.id, reason);
      if (result.pending) {
        onToast({ title: "Menunggu persetujuan", message: result.message ?? "Permintaan hapus dikirim ke admin.", type: "info" });
        void load();
        return;
      }
      setItems((previous) => previous.filter((row) => row.id !== item.id));
      onToast({ title: "LP dihapus", message: item.reportNo, type: "success" });
    } catch (cause) {
      onToast({ title: "Gagal menghapus LP", message: errorText(cause), type: "danger" });
    }
  }

  return (
    <div className="panel data-panel">
      <div className="data-toolbar">
        <label className="search-box">
          <Search className="icon" />
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Cari nomor, nama pelapor, nama orang hilang, atau jenis kejadian..."
          />
        </label>
        <div className="data-toolbar-meta">
          <button className="filter-btn" type="button" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={12} />
          </button>
          <span className="mono">{items.length} LP</span>
        </div>
      </div>
      <div className="table-wrap">
        {loading && items.length === 0 ? (
          <div className="data-empty">Memuat Laporan Polisi...</div>
        ) : items.length === 0 ? (
          <div className="data-empty">
            {search ? "Tidak ada laporan yang cocok." : "Belum ada laporan. Pilih jenis laporan di kanan atas untuk mulai."}
          </div>
        ) : (
          <table className="data-table reports-table">
            <thead>
              <tr>
                <th>Nomor</th>
                <th>Jenis</th>
                <th>Pelapor</th>
                <th>Kejadian</th>
                <th>Kel./Desa</th>
                <th>Waktu kejadian</th>
                <th>Dibuat</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="is-clickable" onClick={() => onOpen(item.id)}>
                  <td className="mono" style={{ whiteSpace: "normal", maxWidth: 300 }}>
                    {item.reportNo}
                  </td>
                  <td>
                    {REPORT_KIND_LABEL[item.kind] ?? item.kind}
                    {item.kind === "lp" ? <span className="cell-sub">Model {item.model}</span> : null}
                  </td>
                  <td>{item.reporterName}</td>
                  <td>
                    {item.incident || "—"}
                    {item.crimeType ? <span className="cell-sub">{item.crimeType}</span> : null}
                  </td>
                  <td>{item.regionId ? (regionName.get(item.regionId) ?? "—") : "—"}</td>
                  <td className="cell-sub" style={{ whiteSpace: "normal", maxWidth: 220 }}>
                    {item.incidentAt ? formatIncidentTime(item.incidentAt) : "—"}
                    {item.kind === "kehilangan_orang" && item.incidentAt ? " (waktu lapor)" : ""}
                  </td>
                  <td className="mono">
                    {formatWibDate(item.createdAt)} {formatWib(item.createdAt)}
                    <span className="cell-sub">{item.createdBy ?? "—"}</span>
                  </td>
                  <td onClick={(event) => event.stopPropagation()}>
                    <div className="row-actions">
                      <button className="filter-btn" type="button" onClick={() => onOpen(item.id)}>
                        <Printer size={12} /> Cetak
                      </button>
                      {canEdit ? (
                        <button className="filter-btn" type="button" onClick={() => onEdit(item.id)}>
                          <Pencil size={12} /> Edit
                        </button>
                      ) : null}
                      {item.deletionPending ? (
                        <span className="del-status is-pending" title={`Diajukan ${item.deletionPending.requestedBy ?? "petugas"}`}>
                          Menunggu hapus
                        </span>
                      ) : canDelete ? (
                        <button
                          className="filter-btn btn-danger-ghost"
                          type="button"
                          title={isAdmin ? "Hapus LP" : "Ajukan hapus (perlu persetujuan admin)"}
                          onClick={() => void remove(item)}
                        >
                          <Trash2 size={12} />
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ view + print */

function ReportView({
  id,
  letterhead,
  canEdit,
  onBack,
  onEdit,
  onToast
}: {
  id: string;
  letterhead: Letterhead;
  canEdit: boolean;
  onBack: () => void;
  onEdit: () => void;
  onToast: Toast;
}) {
  const [report, setReport] = useState<ReportData | null>(null);

  useEffect(() => {
    api
      .policeReport(id)
      .then((result) => setReport(result.report.data))
      .catch((cause) => onToast({ title: "Gagal membuka LP", message: errorText(cause), type: "danger" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (!report) return <div className="panel data-empty">Memuat LP...</div>;

  return (
    <>
      <div className="lp-toolbar">
        <button className="btn btn-ghost" type="button" onClick={onBack}>
          <ArrowLeft size={14} /> Daftar
        </button>
        {canEdit ? (
          <button className="btn btn-ghost" type="button" onClick={onEdit}>
            <Pencil size={14} /> Edit
          </button>
        ) : null}
        <button className="btn btn-primary" type="button" onClick={() => printReport(report)}>
          <Printer size={14} /> Cetak / Simpan PDF
        </button>
        <span className="fine-print">Untuk PDF: pilih tujuan “Simpan sebagai PDF” di jendela cetak.</span>
      </div>
      <div className="lp-paper">
        <ReportDocument report={report} letterhead={letterhead} />
      </div>
      {createPortal(
        <div className="lp-print-root">
          <ReportDocument report={report} letterhead={letterhead} />
        </div>,
        document.body
      )}
    </>
  );
}

function ReportDocument({ report, letterhead }: { report: ReportData; letterhead: Letterhead }) {
  return isMissingPerson(report) ? (
    <KehilanganDocument report={report} letterhead={letterhead} />
  ) : (
    <LpDocument report={report} letterhead={letterhead} />
  );
}

/** Cetak hanya dokumennya: dashboard disembunyikan lewat CSS @media print. */
function printReport(report: ReportData) {
  const previousTitle = document.title;
  // Nama file PDF default mengikuti judul halaman.
  const label = isMissingPerson(report) ? "Laporan Kehilangan Orang" : "Laporan Polisi";
  document.title = `${label} ${report.reportNo}`.replace(/[\\/:*?"<>|]+/g, "-");
  document.body.classList.add("lp-printing");
  const cleanup = () => {
    document.body.classList.remove("lp-printing");
    document.title = previousTitle;
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
  // Beberapa browser tidak memicu afterprint; bersihkan setelah dialog ditutup.
  window.setTimeout(cleanup, 1000);
}

/* ------------------------------------------------------------------ form */

interface FormProps {
  id?: string;
  letterhead: Letterhead;
  regions: Region[];
  crimeTypes: CrimeType[];
  onCancel: () => void;
  onSaved: (id: string) => void;
  onToast: Toast;
}

/** Muat data (edit) atau siapkan draf kosong + nomor otomatis (baru), lalu pilih formulir sesuai jenis. */
function ReportForm({ reportKind, ...props }: FormProps & { reportKind: ReportKind }) {
  const { id, letterhead, onToast } = props;
  const [initial, setInitial] = useState<ReportData | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (id) {
          const result = await api.policeReport(id);
          if (!cancelled) setInitial(result.report.data);
        } else if (reportKind === "kehilangan_orang") {
          const next = await api.nextPoliceReportNo("B", "kehilangan_orang");
          if (!cancelled) setInitial(emptyMissing(letterhead, next.reportNo));
        } else {
          const next = await api.nextPoliceReportNo("B");
          if (!cancelled) setInitial(emptyReport(letterhead, next.reportNo));
        }
      } catch (cause) {
        onToast({ title: "Gagal menyiapkan formulir", message: errorText(cause), type: "danger" });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, reportKind]);

  if (!initial) return <div className="panel data-empty">Menyiapkan formulir...</div>;
  return isMissingPerson(initial) ? (
    <MissingForm {...props} initial={initial} />
  ) : (
    <LpForm {...props} initial={initial} />
  );
}

/** Cari tiket SIGAP dari nomor (lengkap atau akhiran) lalu ambil draf isiannya. */
async function prefillTicket(term: string) {
  const found = (await api.tickets({ q: term, limit: 5 })).items;
  const ticket =
    found.find((item) => item.ticketNo.toUpperCase() === term.toUpperCase()) ??
    found.find((item) => item.ticketNo.toUpperCase().endsWith(term.toUpperCase())) ??
    found[0];
  if (!ticket) return null;
  return api.policeReportPrefill(ticket.id);
}

function LpForm({
  id,
  initial,
  letterhead,
  regions,
  crimeTypes,
  onCancel,
  onSaved,
  onToast
}: FormProps & { initial: PoliceReportData }) {
  const [report, setReport] = useState<PoliceReportData>(initial);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [ticketRef, setTicketRef] = useState("");
  const [prefilling, setPrefilling] = useState(false);

  const update = (patch: Partial<PoliceReportData>) => setReport({ ...report, ...patch });
  const setPelapor = (patch: Partial<PoliceReportData["pelapor"]>) =>
    update({ pelapor: { ...report.pelapor, ...patch } });
  const sortedRegions = [...regions].sort((a, b) => a.name.localeCompare(b.name, "id"));
  // Jenis lama yang sudah dihapus admin tetap tampil agar LP lama tidak berubah.
  const crimeOptions =
    report.jenisKejahatan && !crimeTypes.some((item) => item.name === report.jenisKejahatan)
      ? [...crimeTypes, { name: report.jenisKejahatan, pasal: "" }]
      : crimeTypes;

  /** Pilih jenis kejahatan: isi "Apa yang terjadi" & "Tindak pidana apa" bila masih kosong/bawaan. */
  function chooseCrimeType(name: string) {
    const chosen = crimeTypes.find((item) => item.name === name);
    const previous = crimeTypes.find((item) => item.name === report.jenisKejahatan);
    const pasalUntouched = !report.tindakPidana.trim() || report.tindakPidana === previous?.pasal;
    const incidentUntouched =
      !report.peristiwa.apaYangTerjadi.trim() ||
      report.peristiwa.apaYangTerjadi === previous?.name.toUpperCase();
    setReport({
      ...report,
      jenisKejahatan: name,
      tindakPidana: chosen?.pasal && pasalUntouched ? chosen.pasal : report.tindakPidana,
      peristiwa: {
        ...report.peristiwa,
        apaYangTerjadi: chosen && incidentUntouched ? chosen.name.toUpperCase() : report.peristiwa.apaYangTerjadi
      }
    });
  }
  const setPeristiwa = (patch: Partial<PoliceReportData["peristiwa"]>) =>
    update({ peristiwa: { ...report.peristiwa, ...patch } });
  const setRingkasan = (patch: Partial<PoliceReportData["ringkasan"]>) =>
    update({ ringkasan: { ...report.ringkasan, ...patch } });
  const setSign = (patch: Partial<PoliceReportData["penandatangan"]>) =>
    update({ penandatangan: { ...report.penandatangan, ...patch } });

  async function changeModel(model: "A" | "B") {
    if (!report) return;
    let reportNo = report.reportNo;
    // Nomor otomatis ikut model hanya untuk LP baru.
    if (!id) {
      try {
        reportNo = (await api.nextPoliceReportNo(model)).reportNo;
      } catch {
        reportNo = report.reportNo.replace(/^LP\/[AB]\//, `LP/${model}/`);
      }
    }
    setReport({ ...report, model, reportNo });
  }

  async function prefillFromTicket() {
    if (!report) return;
    const term = ticketRef.trim();
    if (!term) return;
    setPrefilling(true);
    try {
      const result = await prefillTicket(term);
      if (!result) {
        onToast({ title: "Tiket tidak ditemukan", message: term, type: "info" });
        return;
      }
      const { prefill, ticketNo } = result;
      setReport({
        ...report,
        ticketId: prefill.ticketId,
        regionId: report.regionId ?? prefill.regionId,
        pelapor: {
          ...report.pelapor,
          nama: report.pelapor.nama || prefill.pelapor.nama,
          hp: report.pelapor.hp || prefill.pelapor.hp
        },
        peristiwa: { ...report.peristiwa, ...prefill.peristiwa },
        uraian: report.uraian || prefill.uraian
      });
      onToast({ title: "Data tiket dimasukkan", message: `${ticketNo} · periksa & lengkapi`, type: "success" });
    } catch (cause) {
      onToast({ title: "Gagal mengambil data tiket", message: errorText(cause), type: "danger" });
    } finally {
      setPrefilling(false);
    }
  }

  async function save() {
    if (!report) return;
    if (!report.reportNo.trim()) {
      onToast({ title: "Nomor LP wajib diisi", message: "Isi nomor laporan polisi.", type: "danger" });
      return;
    }
    if (!report.regionId) {
      onToast({
        title: "Kelurahan/desa wajib dipilih",
        message: "Pilih kelurahan/desa TKP (dipakai untuk pemetaan LP).",
        type: "danger"
      });
      return;
    }
    setBusy(true);
    try {
      const result = await api.savePoliceReport({ ...report, kind: "lp" }, id);
      onToast({ title: id ? "LP diperbarui" : "LP disimpan", message: report.reportNo, type: "success" });
      onSaved(result.id);
    } catch (cause) {
      onToast({ title: "Gagal menyimpan LP", message: errorText(cause), type: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`lp-editor ${preview ? "has-preview" : ""}`}>
      <div className="lp-form">
        <div className="lp-toolbar">
          <button className="btn btn-ghost" type="button" onClick={onCancel} disabled={busy}>
            <X size={14} /> Batal
          </button>
          <button className="btn btn-ghost" type="button" onClick={() => setPreview((value) => !value)}>
            {preview ? "Tutup pratinjau" : "Pratinjau"}
          </button>
          <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 className="spin" size={14} /> : <Save size={14} />} Simpan
          </button>
        </div>

        <FormCard title="Nomor & model">
          <div className="lp-grid-form">
            <label className="field">
              <span>Model</span>
              <select
                className="select"
                value={report.model}
                onChange={(event) => void changeModel(event.target.value as "A" | "B")}
              >
                <option value="B">Model B — laporan masyarakat</option>
                <option value="A">Model A — temuan petugas</option>
              </select>
            </label>
            <label className="field field-wide">
              <span>Nomor LP</span>
              <input value={report.reportNo} onChange={(event) => update({ reportNo: event.target.value })} />
            </label>
            {!id ? (
              <div className="field field-wide">
                <span>Isi dari tiket SIGAP (opsional)</span>
                <div className="lp-inline">
                  <input
                    value={ticketRef}
                    onChange={(event) => setTicketRef(event.target.value)}
                    placeholder="Nomor tiket, mis. TELUKNAGA-261127-001"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void prefillFromTicket();
                      }
                    }}
                  />
                  <button
                    className="btn btn-ghost"
                    type="button"
                    onClick={() => void prefillFromTicket()}
                    disabled={prefilling}
                  >
                    {prefilling ? <Loader2 className="spin" size={14} /> : <Upload size={14} />} Ambil
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </FormCard>

        <FormCard title={report.model === "A" ? "Yang melaporkan (petugas)" : "Yang melaporkan"}>
          <PersonFields value={report.pelapor} onChange={(patch) => setPelapor(patch)} />
          <div className="lp-grid-form">
            <TextField label="Nomor HP" value={report.pelapor.hp} onChange={(hp) => setPelapor({ hp })} />
            <TextField label="Telepon" value={report.pelapor.telp} onChange={(telp) => setPelapor({ telp })} />
            <TextField label="Email" value={report.pelapor.email} onChange={(email) => setPelapor({ email })} />
            <TextField
              label="Akun media sosial"
              value={report.pelapor.medsos}
              onChange={(medsos) => setPelapor({ medsos })}
            />
          </div>
        </FormCard>

        <FormCard title="Peristiwa yang terjadi">
          <div className="lp-grid-form">
            <label className="field">
              <span>Waktu kejadian</span>
              <input
                type="datetime-local"
                value={report.peristiwa.waktuKejadian}
                onChange={(event) => setPeristiwa({ waktuKejadian: event.target.value })}
              />
            </label>
            <label className="field">
              <span>Waktu dilaporkan</span>
              <input
                type="datetime-local"
                value={report.peristiwa.waktuDilaporkan}
                onChange={(event) => setPeristiwa({ waktuDilaporkan: event.target.value })}
              />
            </label>
            <label className="field">
              <span>Kelurahan/desa TKP *</span>
              <select
                className={`select ${report.regionId ? "" : "is-required"}`}
                required
                value={report.regionId ?? ""}
                onChange={(event) => update({ regionId: event.target.value || null })}
              >
                <option value="">— pilih kelurahan/desa —</option>
                {sortedRegions.map((region) => (
                  <option key={region.id} value={region.id}>
                    {region.name}
                  </option>
                ))}
              </select>
            </label>
            <TextField
              wide
              label="Tempat kejadian (jalan, RT/RW, kelurahan, kecamatan, kota)"
              value={report.peristiwa.tempatKejadian}
              onChange={(tempatKejadian) => setPeristiwa({ tempatKejadian })}
            />
            <TextField
              label="Apa yang terjadi"
              value={report.peristiwa.apaYangTerjadi}
              placeholder="mis. PENCURIAN DENGAN KEKERASAN"
              onChange={(apaYangTerjadi) => setPeristiwa({ apaYangTerjadi })}
            />
            <TextField
              label="Siapa terlapor"
              value={report.peristiwa.terlapor}
              onChange={(terlapor) => setPeristiwa({ terlapor })}
            />
          </div>
        </FormCard>

        <PeopleCard
          title="Korban"
          people={report.korban}
          onChange={(korban) => update({ korban })}
          addLabel="Tambah korban"
        />

        <FormCard title="Tindak pidana">
          <label className="field">
            <span>Jenis kejahatan</span>
            <select
              className="select"
              value={report.jenisKejahatan}
              onChange={(event) => chooseCrimeType(event.target.value)}
            >
              <option value="">— pilih jenis kejahatan —</option>
              {crimeOptions.map((item) => (
                <option key={item.name} value={item.name}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <AreaField
            label="Tindak pidana apa (nama tindak pidana & pasal)"
            value={report.tindakPidana}
            rows={3}
            onChange={(tindakPidana) => update({ tindakPidana })}
          />
        </FormCard>

        <PeopleCard
          title="Saksi-saksi"
          people={report.saksi}
          onChange={(saksi) => update({ saksi })}
          addLabel="Tambah saksi"
        />

        <FormCard title="Barang bukti">
          <ListEditor
            items={report.barangBukti}
            placeholder="mis. 1 lembar hasil visum"
            onChange={(barangBukti) => update({ barangBukti })}
          />
        </FormCard>

        <FormCard title="Uraian singkat yang dilaporkan">
          <AreaField label="Uraian" value={report.uraian} rows={9} onChange={(uraian) => update({ uraian })} />
          <div className="lp-grid-form">
            <TextField
              label="Kondisi korban"
              value={report.ringkasan.kondisiKorban}
              onChange={(kondisiKorban) => setRingkasan({ kondisiKorban })}
            />
            <TextField
              label="Kerugian"
              value={report.ringkasan.kerugian}
              placeholder="mis. Rp.30.000.000"
              onChange={(kerugian) => setRingkasan({ kerugian })}
            />
            <TextField label="Motif" value={report.ringkasan.motif} onChange={(motif) => setRingkasan({ motif })} />
            <TextField
              label="Sasaran kejahatan"
              value={report.ringkasan.sasaran}
              onChange={(sasaran) => setRingkasan({ sasaran })}
            />
            <TextField
              label="Modus operandi"
              value={report.ringkasan.modus}
              onChange={(modus) => setRingkasan({ modus })}
            />
          </div>
        </FormCard>

        <FormCard title="Tindakan yang dilakukan">
          <ListEditor items={report.tindakan} onChange={(tindakan) => update({ tindakan })} />
        </FormCard>

        <FormCard title="Penandatangan">
          <div className="lp-grid-form">
            <TextField label="Kota" value={report.penandatangan.kota} onChange={(kota) => setSign({ kota })} />
            <label className="field">
              <span>Tanggal</span>
              <input
                type="date"
                value={report.penandatangan.tanggal}
                onChange={(event) => setSign({ tanggal: event.target.value })}
              />
            </label>
            <AreaField
              wide
              label="Mengetahui — jabatan (satu baris per baris cetak)"
              value={report.penandatangan.mengetahuiJabatan}
              rows={2}
              onChange={(mengetahuiJabatan) => setSign({ mengetahuiJabatan })}
            />
            <TextField
              label="Mengetahui — nama"
              value={report.penandatangan.mengetahuiNama}
              onChange={(mengetahuiNama) => setSign({ mengetahuiNama })}
            />
            <TextField
              label="Mengetahui — pangkat & NRP"
              value={report.penandatangan.mengetahuiPangkat}
              onChange={(mengetahuiPangkat) => setSign({ mengetahuiPangkat })}
            />
            <TextField
              label="Penerima laporan — nama"
              value={report.penandatangan.penerimaNama}
              onChange={(penerimaNama) => setSign({ penerimaNama })}
            />
            <TextField
              label="Penerima laporan — pangkat & NRP"
              value={report.penandatangan.penerimaPangkat}
              onChange={(penerimaPangkat) => setSign({ penerimaPangkat })}
            />
            <AreaField
              wide
              label="Mengetahui Kapolsek — jabatan (kosongkan bila tidak dipakai)"
              value={report.penandatangan.kapolsekJabatan}
              rows={2}
              onChange={(kapolsekJabatan) => setSign({ kapolsekJabatan })}
            />
            <TextField
              label="Kapolsek — nama"
              value={report.penandatangan.kapolsekNama}
              onChange={(kapolsekNama) => setSign({ kapolsekNama })}
            />
            <TextField
              label="Kapolsek — pangkat & NRP"
              value={report.penandatangan.kapolsekPangkat}
              onChange={(kapolsekPangkat) => setSign({ kapolsekPangkat })}
            />
          </div>
        </FormCard>
      </div>

      {preview ? (
        <div className="lp-preview">
          <div className="lp-paper">
            <LpDocument report={report} letterhead={letterhead} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Perkecil foto di browser (maks 600 px, JPEG) agar ringan disimpan & dicetak. */
function shrinkPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Foto tidak bisa dibaca"));
    reader.onload = () => {
      const image = new Image();
      image.onerror = () => reject(new Error("Format foto tidak didukung"));
      image.onload = () => {
        const scale = Math.min(1, 600 / Math.max(image.width, image.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        const context = canvas.getContext("2d");
        if (!context) return reject(new Error("Browser tidak mendukung pengolahan foto"));
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

function MissingForm({
  id,
  initial,
  letterhead,
  onCancel,
  onSaved,
  onToast
}: FormProps & { initial: MissingPersonData }) {
  const [report, setReport] = useState<MissingPersonData>(initial);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [ticketRef, setTicketRef] = useState("");
  const [prefilling, setPrefilling] = useState(false);

  const update = (patch: Partial<MissingPersonData>) => setReport({ ...report, ...patch });
  const setPelapor = (patch: Partial<MissingPersonData["pelapor"]>) =>
    update({ pelapor: { ...report.pelapor, ...patch } });
  const setHilang = (patch: Partial<MissingPersonData["orangHilang"]>) =>
    update({ orangHilang: { ...report.orangHilang, ...patch } });
  const setSign = (patch: Partial<MissingPersonData["penandatangan"]>) =>
    update({ penandatangan: { ...report.penandatangan, ...patch } });

  async function pickPhoto(file: File | undefined) {
    if (!file) return;
    try {
      setHilang({ fotoDataUrl: await shrinkPhoto(file) });
    } catch (cause) {
      onToast({ title: "Foto gagal dipakai", message: errorText(cause), type: "danger" });
    }
  }

  async function prefillFromTicket() {
    const term = ticketRef.trim();
    if (!term) return;
    setPrefilling(true);
    try {
      const result = await prefillTicket(term);
      if (!result) {
        onToast({ title: "Tiket tidak ditemukan", message: term, type: "info" });
        return;
      }
      const { prefill, ticketNo } = result;
      setReport({
        ...report,
        ticketId: prefill.ticketId,
        waktuLapor: prefill.peristiwa.waktuDilaporkan || report.waktuLapor,
        pelapor: {
          ...report.pelapor,
          nama: report.pelapor.nama || prefill.pelapor.nama,
          hp: report.pelapor.hp || prefill.pelapor.hp
        },
        orangHilang: {
          ...report.orangHilang,
          keterangan: report.orangHilang.keterangan || prefill.uraian
        }
      });
      onToast({ title: "Data tiket dimasukkan", message: `${ticketNo} · periksa & lengkapi`, type: "success" });
    } catch (cause) {
      onToast({ title: "Gagal mengambil data tiket", message: errorText(cause), type: "danger" });
    } finally {
      setPrefilling(false);
    }
  }

  async function save() {
    if (!report.reportNo.trim()) {
      onToast({ title: "Nomor surat wajib diisi", message: "Isi nomor surat.", type: "danger" });
      return;
    }
    setBusy(true);
    try {
      const result = await api.savePoliceReport(report, id);
      onToast({ title: id ? "Laporan diperbarui" : "Laporan disimpan", message: report.reportNo, type: "success" });
      onSaved(result.id);
    } catch (cause) {
      onToast({ title: "Gagal menyimpan laporan", message: errorText(cause), type: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`lp-editor ${preview ? "has-preview" : ""}`}>
      <div className="lp-form">
        <div className="lp-toolbar">
          <button className="btn btn-ghost" type="button" onClick={onCancel} disabled={busy}>
            <X size={14} /> Batal
          </button>
          <button className="btn btn-ghost" type="button" onClick={() => setPreview((value) => !value)}>
            {preview ? "Tutup pratinjau" : "Pratinjau"}
          </button>
          <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 className="spin" size={14} /> : <Save size={14} />} Simpan
          </button>
        </div>

        <FormCard title="Kehilangan Orang / Keluarga atau Meninggalkan Rumah">
          <div className="lp-grid-form">
            <TextField
              wide
              label="Nomor surat"
              value={report.reportNo}
              onChange={(reportNo) => update({ reportNo })}
            />
            <label className="field">
              <span>Waktu pelapor datang</span>
              <input
                type="datetime-local"
                value={report.waktuLapor}
                onChange={(event) => update({ waktuLapor: event.target.value })}
              />
            </label>
            {!id ? (
              <div className="field field-wide">
                <span>Isi dari tiket SIGAP (opsional)</span>
                <div className="lp-inline">
                  <input
                    value={ticketRef}
                    onChange={(event) => setTicketRef(event.target.value)}
                    placeholder="Nomor tiket, mis. TELUKNAGA-261127-001"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void prefillFromTicket();
                      }
                    }}
                  />
                  <button
                    className="btn btn-ghost"
                    type="button"
                    onClick={() => void prefillFromTicket()}
                    disabled={prefilling}
                  >
                    {prefilling ? <Loader2 className="spin" size={14} /> : <Upload size={14} />} Ambil
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </FormCard>

        <FormCard title="1. Pelapor">
          <PersonFields value={report.pelapor} onChange={(patch) => setPelapor(patch)} />
          <div className="lp-grid-form">
            <TextField label="Nomor HP" value={report.pelapor.hp} onChange={(hp) => setPelapor({ hp })} />
            <TextField label="Telepon" value={report.pelapor.telp} onChange={(telp) => setPelapor({ telp })} />
          </div>
        </FormCard>

        <FormCard title="2. Orang yang hilang / meninggalkan rumah">
          <PersonFields value={report.orangHilang} onChange={(patch) => setHilang(patch)} />
          <AreaField
            label="Ciri-ciri (tinggi badan, kulit, rambut, pakaian terakhir, dll.)"
            value={report.orangHilang.ciri}
            rows={3}
            onChange={(ciri) => setHilang({ ciri })}
          />
          <AreaField
            label="Keterangan (kapan & bagaimana meninggalkan rumah)"
            value={report.orangHilang.keterangan}
            rows={4}
            onChange={(keterangan) => setHilang({ keterangan })}
          />
          <div className="lp-inline">
            {report.orangHilang.fotoDataUrl ? (
              <img className="lp-photo-thumb" src={report.orangHilang.fotoDataUrl} alt="Foto orang hilang" />
            ) : null}
            <label className="btn btn-ghost">
              <Upload size={14} /> {report.orangHilang.fotoDataUrl ? "Ganti foto" : "Tambah foto"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={(event) => void pickPhoto(event.target.files?.[0])}
              />
            </label>
            {report.orangHilang.fotoDataUrl ? (
              <button className="btn btn-ghost" type="button" onClick={() => setHilang({ fotoDataUrl: null })}>
                <X size={14} /> Hapus foto
              </button>
            ) : null}
          </div>
          <p className="fine-print">Foto dicetak di kanan atas surat. Ukuran otomatis diperkecil.</p>
        </FormCard>

        <FormCard title="Penandatangan">
          <div className="lp-grid-form">
            <TextField label="Kota" value={report.penandatangan.kota} onChange={(kota) => setSign({ kota })} />
            <label className="field">
              <span>Tanggal</span>
              <input
                type="date"
                value={report.penandatangan.tanggal}
                onChange={(event) => setSign({ tanggal: event.target.value })}
              />
            </label>
            <AreaField
              label="Jabatan (satu baris per baris cetak)"
              value={report.penandatangan.jabatan}
              rows={2}
              onChange={(jabatan) => setSign({ jabatan })}
            />
            <TextField label="Nama" value={report.penandatangan.nama} onChange={(nama) => setSign({ nama })} />
            <TextField
              label="Pangkat & NRP"
              value={report.penandatangan.pangkat}
              onChange={(pangkat) => setSign({ pangkat })}
            />
          </div>
        </FormCard>
      </div>

      {preview ? (
        <div className="lp-preview">
          <div className="lp-paper">
            <KehilanganDocument report={report} letterhead={letterhead} />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function FormCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="panel lp-card">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
  wide
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  wide?: boolean;
}) {
  return (
    <label className={`field ${wide ? "field-wide" : ""}`}>
      <span>{label}</span>
      <input value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function AreaField({
  label,
  value,
  onChange,
  rows = 4,
  wide = true
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
  wide?: boolean;
}) {
  return (
    <label className={`field ${wide ? "field-wide" : ""}`}>
      <span>{label}</span>
      <textarea className="textarea" rows={rows} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function PersonFields({
  value,
  onChange
}: {
  value: LpPerson;
  onChange: (patch: Partial<LpPerson>) => void;
}) {
  return (
    <div className="lp-grid-form">
      <TextField label="Nama" value={value.nama} onChange={(nama) => onChange({ nama })} />
      <TextField label="Nomor identitas (NIK)" value={value.nik} onChange={(nik) => onChange({ nik })} />
      <label className="field">
        <span>Jenis kelamin</span>
        <select
          className="select"
          value={value.jenisKelamin}
          onChange={(event) => onChange({ jenisKelamin: event.target.value as LpPerson["jenisKelamin"] })}
        >
          <option value="">—</option>
          <option value="Laki-laki">Laki-laki</option>
          <option value="Perempuan">Perempuan</option>
        </select>
      </label>
      <TextField
        label="Kewarganegaraan"
        value={value.kewarganegaraan}
        onChange={(kewarganegaraan) => onChange({ kewarganegaraan })}
      />
      <TextField label="Tempat lahir" value={value.tempatLahir} onChange={(tempatLahir) => onChange({ tempatLahir })} />
      <label className="field">
        <span>Tanggal lahir</span>
        <input
          type="date"
          value={value.tanggalLahir}
          onChange={(event) => onChange({ tanggalLahir: event.target.value })}
        />
      </label>
      <TextField label="Pekerjaan" value={value.pekerjaan} onChange={(pekerjaan) => onChange({ pekerjaan })} />
      <label className="field">
        <span>Agama</span>
        <select className="select" value={value.agama} onChange={(event) => onChange({ agama: event.target.value })}>
          <option value="">—</option>
          {AGAMA_OPTIONS.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </select>
      </label>
      <TextField label="Suku" value={value.suku} onChange={(suku) => onChange({ suku })} />
      <TextField wide label="Alamat" value={value.alamat} onChange={(alamat) => onChange({ alamat })} />
    </div>
  );
}

function PeopleCard({
  title,
  people,
  onChange,
  addLabel
}: {
  title: string;
  people: LpPerson[];
  onChange: (people: LpPerson[]) => void;
  addLabel: string;
}) {
  return (
    <FormCard title={title}>
      {people.length === 0 ? <p className="fine-print">Belum ada {title.toLowerCase()}.</p> : null}
      {people.map((person, index) => (
        <div className="lp-person" key={index}>
          <div className="lp-person-head">
            <b>
              {title} {index + 1}
            </b>
            <button
              className="filter-btn btn-danger-ghost"
              type="button"
              onClick={() => onChange(people.filter((_, i) => i !== index))}
            >
              <Trash2 size={12} /> Hapus
            </button>
          </div>
          <PersonFields
            value={person}
            onChange={(patch) => onChange(people.map((item, i) => (i === index ? { ...item, ...patch } : item)))}
          />
        </div>
      ))}
      <button className="btn btn-ghost" type="button" onClick={() => onChange([...people, emptyPerson()])}>
        <Plus size={14} /> {addLabel}
      </button>
    </FormCard>
  );
}

function ListEditor({
  items,
  onChange,
  placeholder
}: {
  items: string[];
  onChange: (items: string[]) => void;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const value = draft.trim();
    if (!value) return;
    onChange([...items, value]);
    setDraft("");
  };
  return (
    <div className="lp-list-editor">
      {items.map((item, index) => (
        <div className="lp-inline" key={index}>
          <span className="lp-index">{index + 1}.</span>
          <input
            value={item}
            onChange={(event) => onChange(items.map((row, i) => (i === index ? event.target.value : row)))}
          />
          <button
            className="icon-btn"
            type="button"
            title="Hapus"
            onClick={() => onChange(items.filter((_, i) => i !== index))}
          >
            <X size={13} />
          </button>
        </div>
      ))}
      <div className="lp-inline">
        <span className="lp-index">{items.length + 1}.</span>
        <input
          value={draft}
          placeholder={placeholder ?? "Tambah baris..."}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <button className="btn btn-ghost" type="button" onClick={add}>
          <Plus size={14} />
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ letterhead */

const MAX_LOGO_BYTES = 300 * 1024;

function LetterheadForm({
  letterhead,
  onSaved,
  onToast
}: {
  letterhead: Letterhead;
  onSaved: (letterhead: Letterhead) => void;
  onToast: Toast;
}) {
  const [draft, setDraft] = useState<Letterhead>(letterhead);
  const [busy, setBusy] = useState(false);
  const sample = useMemo(() => {
    const report = emptyReport(draft, `LP/B/1/I/2026/${draft.numberSuffix}`);
    report.pelapor.nama = "NAMA PELAPOR";
    return report;
  }, [draft]);

  const set = (patch: Partial<Letterhead>) => setDraft({ ...draft, ...patch });

  function pickLogo(file: File | undefined) {
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      onToast({ title: "Format logo tidak didukung", message: "Gunakan PNG, JPG, atau WEBP.", type: "danger" });
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      onToast({ title: "Logo terlalu besar", message: "Maksimal 300 KB.", type: "danger" });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => set({ logoDataUrl: String(reader.result) });
    reader.readAsDataURL(file);
  }

  async function save() {
    setBusy(true);
    try {
      const cleaned = { ...draft, lines: draft.lines.map((line) => line.trim()).filter(Boolean) };
      if (cleaned.lines.length === 0) cleaned.lines = ["KEPOLISIAN NEGARA REPUBLIK INDONESIA"];
      const result = await api.saveLetterhead(cleaned);
      onToast({ title: "Kop surat disimpan", message: "Dipakai untuk semua LP.", type: "success" });
      onSaved(result.letterhead);
    } catch (cause) {
      onToast({ title: "Gagal menyimpan kop surat", message: errorText(cause), type: "danger" });
    } finally {
      setBusy(false);
    }
  }

  const lines = [...draft.lines, "", "", "", "", ""].slice(0, 5);

  return (
    <div className="lp-editor has-preview">
      <div className="lp-form">
        <div className="lp-toolbar">
          <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={busy}>
            {busy ? <Loader2 className="spin" size={14} /> : <Save size={14} />} Simpan kop surat
          </button>
        </div>
        <FormCard title="Kop (kiri atas)">
          <div className="lp-grid-form">
            {lines.map((line, index) => (
              <TextField
                wide
                key={index}
                label={`Baris ${index + 1}`}
                value={line}
                placeholder={index === 0 ? "KEPOLISIAN NEGARA REPUBLIK INDONESIA" : ""}
                onChange={(value) => {
                  const next = [...lines];
                  next[index] = value;
                  set({ lines: next });
                }}
              />
            ))}
          </div>
        </FormCard>
        <FormCard title="Logo (tengah)">
          <div className="lp-inline">
            {draft.logoDataUrl ? <img className="lp-logo-thumb" src={draft.logoDataUrl} alt="Logo" /> : null}
            <label className="btn btn-ghost">
              <Upload size={14} /> Pilih gambar
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={(event) => pickLogo(event.target.files?.[0])}
              />
            </label>
            {draft.logoDataUrl ? (
              <button className="btn btn-ghost" type="button" onClick={() => set({ logoDataUrl: null })}>
                <X size={14} /> Hapus logo
              </button>
            ) : null}
          </div>
          <p className="fine-print">PNG/JPG/WEBP maksimal 300 KB. Latar transparan paling rapi saat dicetak.</p>
        </FormCard>
        <FormCard title="Nomor LP">
          <TextField
            wide
            label="Akhiran nomor (setelah tahun)"
            value={draft.numberSuffix}
            placeholder="SPKT/POLSEK .../POLRES .../POLDA ..."
            onChange={(numberSuffix) => set({ numberSuffix })}
          />
          <p className="fine-print">Contoh hasil: LP/B/1/I/2026/{draft.numberSuffix || "..."}</p>
        </FormCard>
        <FormCard title="Surat kehilangan orang">
          <div className="lp-grid-form">
            <TextField
              wide
              label="Akhiran nomor surat (setelah tahun)"
              value={draft.lostNumberSuffix}
              placeholder="SPKT/Sek .../Restro .../PMJ"
              onChange={(lostNumberSuffix) => set({ lostNumberSuffix })}
            />
            <TextField
              wide
              label="Nama kantor (dipakai di kalimat “telah datang ke …”)"
              value={draft.officeName}
              placeholder="Kantor Kepolisian Sektor ..."
              onChange={(officeName) => set({ officeName })}
            />
            <AreaField
              label="Jabatan penanda tangan (satu baris per baris cetak)"
              value={draft.lostSignerTitle}
              rows={2}
              onChange={(lostSignerTitle) => set({ lostSignerTitle })}
            />
          </div>
          <p className="fine-print">
            Contoh nomor: B/1/I/2026/{draft.lostNumberSuffix || "..."}. Nama & pangkat penanda tangan memakai
            “Penerima laporan” di bawah.
          </p>
        </FormCard>
        <FormCard title="Penandatangan bawaan">
          <div className="lp-grid-form">
            <TextField label="Kota penandatanganan" value={draft.city} onChange={(city) => set({ city })} />
            <AreaField
              label="Mengetahui — jabatan (satu baris per baris cetak)"
              value={draft.signerTitle}
              rows={2}
              onChange={(signerTitle) => set({ signerTitle })}
            />
            <TextField label="Mengetahui — nama" value={draft.signerName} onChange={(signerName) => set({ signerName })} />
            <TextField
              label="Mengetahui — pangkat & NRP"
              value={draft.signerRank}
              onChange={(signerRank) => set({ signerRank })}
            />
            <TextField
              label="Penerima laporan — nama"
              value={draft.receiverName}
              onChange={(receiverName) => set({ receiverName })}
            />
            <TextField
              label="Penerima laporan — pangkat & NRP"
              value={draft.receiverRank}
              onChange={(receiverRank) => set({ receiverRank })}
            />
            <AreaField
              label="Mengetahui Kapolsek — jabatan, mis. KAPOLSEK TELUKNAGA (kosongkan bila tidak dipakai)"
              value={draft.kapolsekTitle}
              rows={2}
              onChange={(kapolsekTitle) => set({ kapolsekTitle })}
            />
            <TextField
              label="Kapolsek — nama"
              value={draft.kapolsekName}
              onChange={(kapolsekName) => set({ kapolsekName })}
            />
            <TextField
              label="Kapolsek — pangkat & NRP"
              value={draft.kapolsekRank}
              onChange={(kapolsekRank) => set({ kapolsekRank })}
            />
          </div>
          <p className="fine-print">Nilai ini otomatis terisi di setiap LP baru dan masih bisa diubah per LP.</p>
        </FormCard>
      </div>
      <div className="lp-preview">
        <div className="lp-paper">
          <LpDocument report={sample} letterhead={draft} />
        </div>
      </div>
    </div>
  );
}
