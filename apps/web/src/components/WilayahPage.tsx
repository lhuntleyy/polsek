import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Baby,
  Building2,
  Church,
  CloudDownload,
  FileDown,
  FileText,
  GraduationCap,
  HeartPulse,
  Home,
  Link2,
  Loader2,
  MapPin,
  MessageCircle,
  Phone,
  Printer,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Table2,
  UserRound,
  Users,
  X
} from "lucide-react";
import { api } from "../lib/api";
import type {
  SchoolLevel,
  WilayahContacts,
  WilayahDetail,
  WilayahSource,
  WilayahSummary,
  WilayahSyncState,
  WorshipKind
} from "../lib/types";

type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;

interface WilayahPageProps {
  isAdmin: boolean;
  onToast: Toast;
}

const SCHOOL_ROWS: Array<{ key: "tk" | "sd" | "smp" | "sma" | "smk" | "universitas"; label: string }> = [
  { key: "tk", label: "TK" },
  { key: "sd", label: "SD" },
  { key: "smp", label: "SMP" },
  { key: "sma", label: "SMA" },
  { key: "smk", label: "SMK" },
  { key: "universitas", label: "Universitas" }
];

const WORSHIP_TILES: Array<{ key: "masjid" | "gereja" | "vihara" | "pura" | "klenteng" | "lainnya"; label: string; always?: boolean }> = [
  { key: "masjid", label: "Masjid", always: true },
  { key: "gereja", label: "Gereja", always: true },
  { key: "vihara", label: "Vihara", always: true },
  { key: "pura", label: "Pura" },
  { key: "klenteng", label: "Klenteng" },
  { key: "lainnya", label: "Dll", always: true }
];

const LEVEL_LABEL: Record<SchoolLevel, string> = {
  TK: "TK / PAUD",
  SD: "SD / MI",
  SMP: "SMP / MTs",
  SMA: "SMA / MA",
  SMK: "SMK",
  PT: "Perguruan tinggi",
  Lainnya: "Lainnya"
};
const LEVEL_ORDER: SchoolLevel[] = ["TK", "SD", "SMP", "SMA", "SMK", "PT", "Lainnya"];

const WORSHIP_LABEL: Record<WorshipKind, string> = {
  masjid: "Masjid",
  musholla: "Musholla",
  gereja: "Gereja",
  vihara: "Vihara",
  pura: "Pura",
  klenteng: "Klenteng",
  lainnya: "Lainnya"
};
const WORSHIP_ORDER: WorshipKind[] = ["masjid", "musholla", "gereja", "vihara", "pura", "klenteng", "lainnya"];

const SECTIONS = [
  { id: "penduduk", label: "Kependudukan" },
  { id: "fasilitas", label: "Fasilitas" },
  { id: "toga", label: "TOGA" },
  { id: "sekolah", label: "Sekolah" },
  { id: "ibadah", label: "Tempat ibadah" }
] as const;

function num(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : value.toLocaleString("id-ID");
}

function sum(values: Array<number | null | undefined>): number {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

function schoolTotal(desa: WilayahSummary): number {
  return SCHOOL_ROWS.reduce((total, row) => {
    const value = desa.fasilitas.sekolah?.[row.key];
    return total + (value?.negeri ?? 0) + (value?.swasta ?? 0);
  }, 0);
}

function worshipTotal(desa: WilayahSummary): number {
  return WORSHIP_TILES.reduce((total, tile) => total + (desa.fasilitas.ibadah?.[tile.key] ?? 0), 0);
}

function fullName(desa: Pick<WilayahSummary, "jenis" | "name">): string {
  return `${desa.jenis === "kelurahan" ? "Kel." : "Desa"} ${desa.name}`;
}

const DATE_TIME = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" });

function formatDateTime(value: string | null): string {
  return value ? DATE_TIME.format(new Date(value)) : "—";
}

/** Nomor 08xx → tautan WhatsApp wa.me/628xx. */
function waLink(phone: string): string {
  return `https://wa.me/62${phone.replace(/^0/, "")}`;
}

function PhoneCell({ phone }: { phone: string | null }) {
  if (!phone) return <span className="muted">—</span>;
  return (
    <span className="wil-phone">
      <a href={`tel:${phone}`} title="Telepon">
        <Phone size={12} /> {phone}
      </a>
      <a href={waLink(phone)} target="_blank" rel="noreferrer" title="Chat WhatsApp" className="wil-wa">
        <MessageCircle size={12} />
      </a>
    </span>
  );
}

export function WilayahPage({ isAdmin, onToast }: WilayahPageProps) {
  const [items, setItems] = useState<WilayahSummary[]>([]);
  const [source, setSource] = useState<WilayahSource | null>(null);
  const [state, setState] = useState<WilayahSyncState | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<"profil" | "rekap" | "laporan">("profil");
  const [query, setQuery] = useState("");
  const [kecamatan, setKecamatan] = useState("all");
  const [sort, setSort] = useState<"nama" | "penduduk">("nama");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WilayahDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(false);
  const detailRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.wilayah();
      setItems(result.items);
      setSource(result.source);
      setState(result.state);
      setSelectedId((current) =>
        current && result.items.some((item) => item.id === current)
          ? current
          : (
              result.items.find((item) => item.kecamatan.toLowerCase() === result.source.sheet.toLowerCase()) ??
              result.items[0]
            )?.id ?? null
      );
    } catch (cause) {
      onToast({
        title: "Gagal memuat data wilayah",
        message: cause instanceof Error ? cause.message : "Coba lagi.",
        type: "danger"
      });
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  // Sinkron otomatis sedang berjalan di server → cek ulang berkala.
  useEffect(() => {
    if (state?.status !== "running") return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [state?.status, load]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setDetailLoading(true);
    api
      .wilayahDetail(selectedId)
      .then((result) => {
        if (!cancelled) setDetail(result.item);
      })
      .catch((cause) => {
        if (!cancelled) {
          onToast({
            title: "Gagal membuka data desa",
            message: cause instanceof Error ? cause.message : "Coba lagi.",
            type: "danger"
          });
        }
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, items, onToast]);

  // Kecamatan sesuai nama sheet (mis. Teluknaga) tampil paling atas.
  const kecamatanRank = useCallback(
    (name: string) => (source?.sheet && name.toLowerCase() === source.sheet.toLowerCase() ? 0 : 1),
    [source?.sheet]
  );
  const kecamatanList = useMemo(
    () =>
      [...new Set(items.map((item) => item.kecamatan))].sort(
        (a, b) => kecamatanRank(a) - kecamatanRank(b) || a.localeCompare(b)
      ),
    [items, kecamatanRank]
  );
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    const list = items.filter(
      (item) =>
        (kecamatan === "all" || item.kecamatan === kecamatan) &&
        (!term || `${item.name} ${item.sourceName} ${item.kecamatan}`.toLowerCase().includes(term))
    );
    return [...list].sort((a, b) =>
      sort === "penduduk"
        ? (b.total ?? 0) - (a.total ?? 0)
        : kecamatanRank(a.kecamatan) - kecamatanRank(b.kecamatan) ||
          a.kecamatan.localeCompare(b.kecamatan) ||
          a.name.localeCompare(b.name)
    );
  }, [items, query, kecamatan, sort, kecamatanRank]);

  const totals = useMemo(
    () => ({
      desa: visible.length,
      penduduk: sum(visible.map((item) => item.total)),
      kk: sum(visible.map((item) => item.kk)),
      rt: sum(visible.map((item) => item.rt)),
      rw: sum(visible.map((item) => item.rw)),
      sekolah: sum(visible.map(schoolTotal)),
      ibadah: sum(visible.map(worshipTotal)),
      toga: sum(visible.map((item) => item.counts.toga))
    }),
    [visible]
  );

  async function runSync() {
    setSyncing(true);
    try {
      const result = await api.syncWilayah();
      setState(result.state);
      if (result.state.status === "ok") {
        const summary = result.state.summary;
        onToast({
          title: "Data wilayah diperbarui",
          message: summary
            ? `${summary.desa} desa · ${summary.toga} TOGA · ${summary.sekolah} sekolah · ${summary.ibadah} tempat ibadah`
            : "Sinkronisasi selesai.",
          type: "success"
        });
      } else {
        onToast({ title: "Sinkronisasi gagal", message: result.state.lastError ?? "Coba lagi.", type: "danger" });
      }
      await load();
    } catch (cause) {
      onToast({
        title: "Sinkronisasi gagal",
        message: cause instanceof Error ? cause.message : "Coba lagi.",
        type: "danger"
      });
    } finally {
      setSyncing(false);
    }
  }

  function jumpTo(id: string) {
    detailRef.current?.querySelector(`#wil-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const busy = syncing || state?.status === "running";

  return (
    <section className="wil-page">
      <header className="panel wil-top">
        <div className="wil-top-title">
          <div className="eyebrow">REKAPITULASI DATA DEMOGRAFI PER WILAYAH</div>
          <h2>
            <Building2 size={18} /> Data Wilayah{source?.sheet ? ` · ${titleCase(source.sheet)}` : ""}
          </h2>
          <SyncStatus state={state} source={source} />
        </div>
        <div className="wil-top-actions">
          <div className="segmented" role="tablist" aria-label="Tampilan">
            <button type="button" className={mode === "profil" ? "is-active" : ""} onClick={() => setMode("profil")}>
              <Home size={12} /> Profil desa
            </button>
            <button type="button" className={mode === "rekap" ? "is-active" : ""} onClick={() => setMode("rekap")}>
              <Table2 size={12} /> Tabel rekap
            </button>
            <button type="button" className={mode === "laporan" ? "is-active" : ""} onClick={() => setMode("laporan")}>
              <FileDown size={12} /> Laporan PDF
            </button>
          </div>
          {isAdmin ? (
            <>
              <button className="btn btn-ghost" type="button" onClick={() => setSourceOpen(true)}>
                <Settings2 size={14} /> Sumber data
              </button>
              <button
                className="btn btn-primary"
                type="button"
                onClick={() => void runSync()}
                disabled={busy || !source?.configured}
                title={source?.configured ? "Tarik data terbaru dari Google Sheets" : "Isi link Google Sheets dulu"}
              >
                {busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                {busy ? "Menyinkron..." : "Sinkron sekarang"}
              </button>
            </>
          ) : null}
        </div>
      </header>

      <div className="wil-kpis">
        <Kpi icon={<MapPin size={15} />} label="Kelurahan/desa" value={num(totals.desa)} />
        <Kpi icon={<Users size={15} />} label="Total penduduk" value={num(totals.penduduk)} accent />
        <Kpi icon={<Home size={15} />} label="Kartu keluarga" value={num(totals.kk)} />
        <Kpi icon={<MapPin size={15} />} label="RT / RW" value={`${num(totals.rt)} / ${num(totals.rw)}`} />
        <Kpi icon={<GraduationCap size={15} />} label="Sekolah" value={num(totals.sekolah)} />
        <Kpi icon={<Church size={15} />} label="Tempat ibadah" value={num(totals.ibadah)} />
        <Kpi icon={<UserRound size={15} />} label="TOGA / TOMAS" value={num(totals.toga)} />
      </div>

      <div className="panel wil-filters">
        <label className="wil-search">
          <Search size={14} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari kelurahan/desa..." />
        </label>
        <div className="chip-wrap">
          <button
            type="button"
            className={`mini-chip ${kecamatan === "all" ? "is-active" : ""}`}
            onClick={() => setKecamatan("all")}
          >
            Semua kecamatan
          </button>
          {kecamatanList.map((name) => (
            <button
              key={name}
              type="button"
              className={`mini-chip ${kecamatan === name ? "is-active" : ""}`}
              onClick={() => setKecamatan(name)}
            >
              Kec. {name}
            </button>
          ))}
        </div>
        <select className="select" value={sort} onChange={(event) => setSort(event.target.value as typeof sort)}>
          <option value="nama">Urut: nama</option>
          <option value="penduduk">Urut: penduduk terbanyak</option>
        </select>
      </div>

      {loading ? (
        <div className="panel data-empty">
          <Loader2 size={16} className="spin" /> Memuat data wilayah...
        </div>
      ) : items.length === 0 ? (
        <EmptyState isAdmin={isAdmin} source={source} state={state} onOpenSource={() => setSourceOpen(true)} />
      ) : mode === "laporan" ? (
        <ReportPanel items={items} kecamatanList={kecamatanList} unitLabel={source?.sheet ?? ""} onToast={onToast} />
      ) : mode === "rekap" ? (
        <RekapTable
          items={visible}
          onOpen={(id) => {
            setSelectedId(id);
            setMode("profil");
          }}
        />
      ) : (
        <div className="wil-body">
          <aside className="panel wil-list" aria-label="Daftar kelurahan/desa">
            {visible.length === 0 ? <div className="data-empty">Tidak ada desa yang cocok.</div> : null}
            {visible.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`wil-item ${item.id === selectedId ? "is-active" : ""}`}
                onClick={() => setSelectedId(item.id)}
              >
                <span className="wil-item-main">
                  <b>
                    {item.name}
                    {item.warnings.length > 0 ? (
                      <AlertTriangle size={12} className="wil-item-warn" aria-label="Ada angka yang perlu dicek" />
                    ) : null}
                  </b>
                  <small>
                    {item.jenis === "kelurahan" ? "Kelurahan" : "Desa"} · Kec. {item.kecamatan}
                  </small>
                </span>
                <span className="wil-item-num">
                  <b>{num(item.total)}</b>
                  <small>jiwa</small>
                </span>
              </button>
            ))}
          </aside>

          <div className="panel wil-detail" ref={detailRef}>
            {detailLoading && !detail ? (
              <div className="data-empty">
                <Loader2 size={16} className="spin" /> Memuat...
              </div>
            ) : detail ? (
              <DesaProfile
                desa={detail}
                loading={detailLoading}
                onJump={jumpTo}
                state={state}
              />
            ) : (
              <div className="data-empty">Pilih kelurahan/desa di kiri.</div>
            )}
          </div>
        </div>
      )}

      {sourceOpen && source ? (
        <SourceModal
          source={source}
          onClose={() => setSourceOpen(false)}
          onSaved={async (next, syncNow) => {
            setSource(next);
            setSourceOpen(false);
            onToast({ title: "Sumber data disimpan", message: `Sheet ${next.sheet}`, type: "success" });
            if (syncNow) await runSync();
            else await load();
          }}
        />
      ) : null}
    </section>
  );
}

function titleCase(value: string): string {
  return value.toLowerCase().replace(/\b\w/g, (char) => char.toUpperCase());
}

function Kpi({ icon, label, value, accent }: { icon: ReactNode; label: string; value: string; accent?: boolean }) {
  return (
    <div className={`panel wil-kpi ${accent ? "is-accent" : ""}`}>
      <span className="wil-kpi-icon">{icon}</span>
      <span className="wil-kpi-label">{label}</span>
      <b>{value}</b>
    </div>
  );
}

function SyncStatus({ state, source }: { state: WilayahSyncState | null; source: WilayahSource | null }) {
  if (!state || !source) return null;
  if (!source.configured) return <p className="wil-sync is-muted">Sumber Google Sheets belum diatur.</p>;
  if (state.status === "running") {
    return (
      <p className="wil-sync is-running">
        <Loader2 size={12} className="spin" /> Sedang menarik data dari Google Sheets...
      </p>
    );
  }
  return (
    <p className={`wil-sync ${state.status === "error" ? "is-error" : ""}`}>
      <CloudDownload size={12} />
      {state.lastSyncAt ? `Sinkron terakhir ${formatDateTime(state.lastSyncAt)}` : "Belum pernah sinkron"}
      {source.autoSync ? " · otomatis tiap hari pukul 02.00" : " · sinkron otomatis mati"}
      {state.status === "error" && state.lastError ? (
        <span className="wil-sync-error">
          <AlertTriangle size={12} /> Percobaan {formatDateTime(state.lastAttemptAt)} gagal: {state.lastError}
        </span>
      ) : null}
    </p>
  );
}

function EmptyState({
  isAdmin,
  source,
  state,
  onOpenSource
}: {
  isAdmin: boolean;
  source: WilayahSource | null;
  state: WilayahSyncState | null;
  onOpenSource: () => void;
}) {
  return (
    <div className="panel wil-empty">
      <Building2 size={30} className="muted" />
      <h3>Belum ada data wilayah</h3>
      {state?.status === "error" && state.lastError ? <p className="wil-sync is-error">{state.lastError}</p> : null}
      {isAdmin ? (
        <>
          <p>
            Tempel link Google Sheets rekap demografi (format Binmas), pilih nama sheet kecamatan (mis. TELUKNAGA), lalu
            sinkronkan. Data akan diperbarui otomatis setiap hari.
          </p>
          <button className="btn btn-primary" type="button" onClick={onOpenSource}>
            <Link2 size={14} /> {source?.configured ? "Ubah sumber data" : "Atur sumber data"}
          </button>
        </>
      ) : (
        <p>Minta admin mengatur sumber data Google Sheets di menu ini.</p>
      )}
    </div>
  );
}

function DesaProfile({
  desa,
  loading,
  onJump,
  state
}: {
  desa: WilayahDetail;
  loading: boolean;
  onJump: (id: string) => void;
  state: WilayahSyncState | null;
}) {
  const laki = desa.laki ?? 0;
  const perempuan = desa.perempuan ?? 0;
  const lakiPct = laki + perempuan > 0 ? Math.round((laki / (laki + perempuan)) * 100) : 50;
  const extraWorship = WORSHIP_TILES.filter((tile) => tile.always || (desa.fasilitas.ibadah?.[tile.key] ?? 0) > 0);

  return (
    <>
      <div className="wil-detail-head">
        <div>
          <div className="eyebrow">KECAMATAN {desa.kecamatan.toUpperCase()}</div>
          <h2>
            {fullName(desa)} {loading ? <Loader2 size={14} className="spin muted" /> : null}
          </h2>
          <span className="wil-meta">
            {desa.luas ? `Luas ${desa.luas} · ` : ""}
            {desa.regionName ? `Terhubung ke polygon peta "${desa.regionName}" · ` : ""}
            Data per {formatDateTime(desa.syncedAt)}
          </span>
        </div>
        <button className="btn btn-ghost" type="button" onClick={() => printDesa(desa)}>
          <Printer size={14} /> Cetak / PDF
        </button>
      </div>

      <nav className="wil-jump" aria-label="Bagian">
        {SECTIONS.map((section) => (
          <button key={section.id} type="button" className="mini-chip" onClick={() => onJump(section.id)}>
            {section.label}
            {section.id === "toga" ? <em className="wil-jump-count">{desa.contacts.toga.length}</em> : null}
            {section.id === "sekolah" ? <em className="wil-jump-count">{desa.contacts.sekolah.length}</em> : null}
            {section.id === "ibadah" ? <em className="wil-jump-count">{desa.contacts.ibadah.length}</em> : null}
          </button>
        ))}
      </nav>

      {desa.warnings.length > 0 ? (
        <div className="wil-warn">
          <AlertTriangle size={14} />
          <div>
            <b>Angka di sumber perlu dicek</b>
            <ul>
              {desa.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      <section className="wil-section" id="wil-penduduk">
        <h3>
          <Users size={15} /> Data kependudukan
        </h3>
        <div className="wil-stats">
          <Stat label="RT" value={num(desa.rt)} />
          <Stat label="RW" value={num(desa.rw)} />
          <Stat label="Kartu keluarga" value={num(desa.kk)} />
          <Stat label="Laki-laki" value={num(desa.laki)} tone="blue" />
          <Stat label="Perempuan" value={num(desa.perempuan)} tone="pink" />
          <Stat label="Total penduduk" value={num(desa.total)} tone="accent" />
        </div>
        {laki + perempuan > 0 ? (
          <div className="wil-gender" aria-label={`Laki-laki ${lakiPct}%, perempuan ${100 - lakiPct}%`}>
            <span style={{ width: `${lakiPct}%` }}>L {lakiPct}%</span>
            <span style={{ width: `${100 - lakiPct}%` }}>P {100 - lakiPct}%</span>
          </div>
        ) : null}
        <h4>Kelompok rentan</h4>
        <div className="wil-stats is-three">
          <Stat icon={<HeartPulse size={14} />} label="Lansia" value={desa.lansia === null ? "Belum diisi" : num(desa.lansia)} muted={desa.lansia === null} />
          <Stat icon={<Baby size={14} />} label="Balita" value={desa.balita === null ? "Belum diisi" : num(desa.balita)} muted={desa.balita === null} />
          <Stat icon={<UserRound size={14} />} label="Ibu hamil" value={desa.ibuHamil === null ? "Belum diisi" : num(desa.ibuHamil)} muted={desa.ibuHamil === null} />
        </div>
      </section>

      <section className="wil-section" id="wil-fasilitas">
        <h3>
          <GraduationCap size={15} /> Fasilitas umum
        </h3>
        <div className="wil-fac">
          <table className="wil-table is-compact">
            <thead>
              <tr>
                <th>Sekolah</th>
                <th>Negeri</th>
                <th>Swasta</th>
                <th>Jumlah</th>
              </tr>
            </thead>
            <tbody>
              {SCHOOL_ROWS.map((row) => {
                const value = desa.fasilitas.sekolah?.[row.key] ?? { negeri: 0, swasta: 0 };
                const total = value.negeri + value.swasta;
                return (
                  <tr key={row.key} className={total === 0 ? "is-zero" : ""}>
                    <td>{row.label}</td>
                    <td>{value.negeri}</td>
                    <td>{value.swasta}</td>
                    <td>
                      <b>{total}</b>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="wil-worship">
            {extraWorship.map((tile) => (
              <div key={tile.key} className={(desa.fasilitas.ibadah?.[tile.key] ?? 0) === 0 ? "is-zero" : ""}>
                <span>{tile.label}</span>
                <b>{desa.fasilitas.ibadah?.[tile.key] ?? 0}</b>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="wil-section" id="wil-toga">
        <h3>
          <UserRound size={15} /> TOGA / TOMAS (tokoh agama & masyarakat berpengaruh)
        </h3>
        {desa.contacts.toga.length === 0 ? (
          <p className="muted">Belum ada data TOGA untuk desa ini.</p>
        ) : (
          <div className="wil-table-wrap">
            <table className="wil-table">
              <thead>
                <tr>
                  <th>No</th>
                  <th>Nama</th>
                  <th>No. HP</th>
                  <th>Alamat</th>
                </tr>
              </thead>
              <tbody>
                {desa.contacts.toga.map((person, index) => (
                  <tr key={`${person.nama}-${index}`}>
                    <td>{index + 1}</td>
                    <td>
                      <b>{person.nama}</b>
                    </td>
                    <td>
                      <PhoneCell phone={person.hp} />
                    </td>
                    <td>{person.alamat ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="wil-section" id="wil-sekolah">
        <h3>
          <GraduationCap size={15} /> Daftar sekolah
        </h3>
        <GroupedTable
          empty="Belum ada daftar sekolah untuk desa ini."
          groups={LEVEL_ORDER.map((level) => ({
            key: level,
            label: LEVEL_LABEL[level],
            rows: desa.contacts.sekolah.filter((school) => school.tingkat === level)
          }))}
          headers={["Nama sekolah", "Alamat", "Kepala sekolah / kesiswaan", "No. HP"]}
          render={(school) => [
            <b key="n">{school.nama}</b>,
            school.alamat ?? "—",
            school.kepala ?? "—",
            <PhoneCell key="p" phone={school.hp} />
          ]}
        />
      </section>

      <section className="wil-section" id="wil-ibadah">
        <h3>
          <Church size={15} /> Tempat ibadah
        </h3>
        <GroupedTable
          empty="Belum ada daftar tempat ibadah untuk desa ini."
          groups={WORSHIP_ORDER.map((kind) => ({
            key: kind,
            label: WORSHIP_LABEL[kind],
            rows: desa.contacts.ibadah.filter((place) => place.jenis === kind)
          }))}
          headers={["Nama tempat ibadah", "Alamat", "Pengurus", "No. HP"]}
          render={(place) => [
            <b key="n">{place.nama}</b>,
            place.alamat ?? "—",
            place.pengurus ?? "—",
            <PhoneCell key="p" phone={place.hp} />
          ]}
        />
      </section>

      <p className="fine-print wil-foot">
        Sumber: Google Sheets rekap demografi Binmas{state?.lastSyncAt ? ` · sinkron ${formatDateTime(state.lastSyncAt)}` : ""}.
        Nomor kontak bersifat terbatas untuk kepentingan dinas.
      </p>

      {createPortal(
        <div className="lp-print-root">
          <WilayahDocument desa={desa} />
        </div>,
        document.body
      )}
    </>
  );
}

function Stat({
  label,
  value,
  tone,
  icon,
  muted
}: {
  label: string;
  value: string;
  tone?: "blue" | "pink" | "accent";
  icon?: ReactNode;
  muted?: boolean;
}) {
  return (
    <div className={`wil-stat ${tone ? `is-${tone}` : ""} ${muted ? "is-muted" : ""}`}>
      <span>
        {icon}
        {label}
      </span>
      <b>{value}</b>
    </div>
  );
}

function GroupedTable<T>({
  groups,
  headers,
  render,
  empty
}: {
  groups: Array<{ key: string; label: string; rows: T[] }>;
  headers: string[];
  render: (row: T) => ReactNode[];
  empty: string;
}) {
  const filled = groups.filter((group) => group.rows.length > 0);
  if (filled.length === 0) return <p className="muted">{empty}</p>;
  return (
    <div className="wil-table-wrap">
      <table className="wil-table">
        <thead>
          <tr>
            <th>No</th>
            {headers.map((header) => (
              <th key={header}>{header}</th>
            ))}
          </tr>
        </thead>
        {filled.map((group) => (
          <tbody key={group.key}>
            <tr className="wil-group">
              <td colSpan={headers.length + 1}>
                {group.label} <span>{group.rows.length}</span>
              </td>
            </tr>
            {group.rows.map((row, index) => (
              <tr key={index}>
                <td>{index + 1}</td>
                {render(row).map((cell, cellIndex) => (
                  <td key={cellIndex}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

function RekapTable({ items, onOpen }: { items: WilayahSummary[]; onOpen: (id: string) => void }) {
  const total = (pick: (item: WilayahSummary) => number | null) => num(sum(items.map(pick)));
  return (
    <div className="panel wil-rekap">
      <div className="wil-table-wrap">
        <table className="wil-table is-rekap">
          <thead>
            <tr>
              <th>No</th>
              <th>Kelurahan/desa</th>
              <th>Kecamatan</th>
              <th>RT</th>
              <th>RW</th>
              <th>KK</th>
              <th>Laki-laki</th>
              <th>Perempuan</th>
              <th>Total penduduk</th>
              <th>Sekolah</th>
              <th>Tempat ibadah</th>
              <th>TOGA</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, index) => (
              <tr key={item.id} className="is-clickable" onClick={() => onOpen(item.id)} tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onOpen(item.id);
                }}
              >
                <td>{index + 1}</td>
                <td>
                  <b>{fullName(item)}</b>
                  {item.warnings.length > 0 ? <AlertTriangle size={12} className="wil-item-warn" /> : null}
                </td>
                <td>{item.kecamatan}</td>
                <td>{num(item.rt)}</td>
                <td>{num(item.rw)}</td>
                <td>{num(item.kk)}</td>
                <td>{num(item.laki)}</td>
                <td>{num(item.perempuan)}</td>
                <td>
                  <b>{num(item.total)}</b>
                </td>
                <td>{schoolTotal(item)}</td>
                <td>{worshipTotal(item)}</td>
                <td>{item.counts.toga}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td />
              <td>
                <b>Jumlah</b>
              </td>
              <td />
              <td>{total((item) => item.rt)}</td>
              <td>{total((item) => item.rw)}</td>
              <td>{total((item) => item.kk)}</td>
              <td>{total((item) => item.laki)}</td>
              <td>{total((item) => item.perempuan)}</td>
              <td>
                <b>{total((item) => item.total)}</b>
              </td>
              <td>{total(schoolTotal)}</td>
              <td>{total(worshipTotal)}</td>
              <td>{total((item) => item.counts.toga)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

function SourceModal({
  source,
  onClose,
  onSaved
}: {
  source: WilayahSource;
  onClose: () => void;
  onSaved: (source: WilayahSource, syncNow: boolean) => Promise<void>;
}) {
  const [url, setUrl] = useState(source.url ?? "");
  const [sheet, setSheet] = useState(source.sheet || "TELUKNAGA");
  const [autoSync, setAutoSync] = useState(source.autoSync);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const syncNow = useRef(true);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (url.trim() && !/docs\.google\.com\/spreadsheets\/d\//.test(url)) {
      setError("Tempel link Google Sheets (docs.google.com/spreadsheets/d/...).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.saveWilayahSource({ url: url.trim(), sheet: sheet.trim(), autoSync });
      await onSaved(result.source, syncNow.current && Boolean(url.trim()));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menyimpan.");
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Sumber data wilayah">
      <form className="modal-card manual-card" onSubmit={submit}>
        <header className="modal-head">
          <div>
            <div className="eyebrow">DATA WILAYAH</div>
            <h3>
              <Link2 size={16} /> Sumber Google Sheets
            </h3>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} title="Tutup">
            <X size={16} />
          </button>
        </header>
        <div className="modal-body manual-grid">
          <label className="field field-wide">
            <span>Link Google Sheets</span>
            <input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://docs.google.com/spreadsheets/d/..."
            />
          </label>
          <label className="field">
            <span>Nama sheet *</span>
            <input required value={sheet} onChange={(event) => setSheet(event.target.value)} placeholder="TELUKNAGA" />
          </label>
          <label className="check-item field">
            <input type="checkbox" checked={autoSync} onChange={(event) => setAutoSync(event.target.checked)} />
            <span className="check-box">✓</span>
            <span className="check-label">Sinkron otomatis tiap hari (pukul 02.00)</span>
          </label>
          <div className="officer-groups field-wide">
            <b>Cara kerja</b>
            <p>
              Spreadsheet harus dibagikan sebagai <b>“Siapa saja yang memiliki link dapat melihat”</b>. Saat sinkron,
              server mengunduh file xlsx <b>langsung ke memori</b>, membaca sheet yang dipilih, menyimpan hasilnya, lalu
              membuang file tersebut — <b>tidak ada file xlsx yang disimpan</b>. Nomor HP kontak disimpan terenkripsi.
            </p>
          </div>
        </div>
        {error ? <div className="login-error modal-error">{error}</div> : null}
        <footer className="modal-foot">
          <span className="fine-print">Perubahan tercatat di audit log.</span>
          <div className="modal-actions">
            <button className="btn btn-ghost" type="button" onClick={onClose} disabled={busy}>
              Batal
            </button>
            <button
              className="btn btn-ghost"
              type="submit"
              disabled={busy}
              onClick={() => {
                syncNow.current = false;
              }}
            >
              <Save size={14} /> Simpan saja
            </button>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={busy}
              onClick={() => {
                syncNow.current = true;
              }}
            >
              {busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
              Simpan & sinkron
            </button>
          </div>
        </footer>
      </form>
    </div>,
    document.body
  );
}

type ReportKind = "ringkas" | "lengkap";

/** Menu Laporan PDF: seluruh wilkum atau per kecamatan, versi ringkas / lengkap. */
function ReportPanel({
  items,
  kecamatanList,
  unitLabel,
  onToast
}: {
  items: WilayahSummary[];
  kecamatanList: string[];
  unitLabel: string;
  onToast: Toast;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const scopes: Array<{ id: string; kecamatan: string | null; title: string; subtitle: string; list: WilayahSummary[] }> = [
    {
      id: "all",
      kecamatan: null,
      title: "Seluruh wilayah hukum",
      subtitle: `Polsek ${titleCase(unitLabel || "")} · ${kecamatanList.length} kecamatan`,
      list: items
    },
    ...kecamatanList.map((name) => ({
      id: name,
      kecamatan: name,
      title: `Kecamatan ${name}`,
      subtitle: "Laporan per kecamatan",
      list: items.filter((item) => item.kecamatan === name)
    }))
  ];

  async function download(kecamatan: string | null, isi: ReportKind, key: string) {
    setBusy(key);
    try {
      const { blob, filename } = await api.wilayahReport({ kecamatan, isi });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      onToast({ title: "PDF siap", message: filename, type: "success" });
    } catch (cause) {
      onToast({
        title: "Gagal membuat PDF",
        message: cause instanceof Error ? cause.message : "Coba lagi.",
        type: "danger"
      });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="wil-report">
      <div className="panel wil-report-info">
        <FileText size={18} />
        <div>
          <b>Generate laporan PDF data wilayah hukum</b>
          <p>
            <b>Ringkas</b>: ringkasan, rekap per kecamatan, demografi & fasilitas tiap desa, sebaran penduduk, dan catatan
            kualitas data. <b>Lengkap</b>: ditambah profil tiap desa beserta daftar TOGA, sekolah, dan tempat ibadah
            (memuat nomor HP — dokumen terbatas). Kop surat & tanda tangan Kapolsek diambil dari pengaturan kop LP.
          </p>
        </div>
      </div>
      <div className="wil-report-grid">
        {scopes.map((scope) => (
          <article key={scope.id} className={`panel wil-report-card ${scope.kecamatan === null ? "is-main" : ""}`}>
            <header>
              <div className="eyebrow">{scope.kecamatan === null ? "LAPORAN KESELURUHAN" : "LAPORAN KECAMATAN"}</div>
              <h3>{scope.title}</h3>
              <span>{scope.subtitle}</span>
            </header>
            <dl>
              <div>
                <dt>Desa/kel.</dt>
                <dd>{num(scope.list.length)}</dd>
              </div>
              <div>
                <dt>Penduduk</dt>
                <dd>{num(sum(scope.list.map((item) => item.total)))}</dd>
              </div>
              <div>
                <dt>KK</dt>
                <dd>{num(sum(scope.list.map((item) => item.kk)))}</dd>
              </div>
              <div>
                <dt>TOGA</dt>
                <dd>{num(sum(scope.list.map((item) => item.counts.toga)))}</dd>
              </div>
            </dl>
            <div className="wil-report-actions">
              {(["ringkas", "lengkap"] as const).map((isi) => {
                const key = `${scope.id}:${isi}`;
                return (
                  <button
                    key={isi}
                    type="button"
                    className={`btn ${isi === "ringkas" ? "btn-primary" : "btn-ghost"}`}
                    disabled={busy !== null}
                    onClick={() => void download(scope.kecamatan, isi, key)}
                  >
                    {busy === key ? <Loader2 size={14} className="spin" /> : <FileDown size={14} />}
                    {isi === "ringkas" ? "PDF ringkas" : "PDF lengkap"}
                  </button>
                );
              })}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

/** Dokumen cetak per desa, mengikuti format rekap demografi. */
function WilayahDocument({ desa }: { desa: WilayahDetail }) {
  const contacts: WilayahContacts = desa.contacts;
  const school = (key: (typeof SCHOOL_ROWS)[number]["key"]) => desa.fasilitas.sekolah?.[key] ?? { negeri: 0, swasta: 0 };
  return (
    <div className="lp-doc wil-doc">
      <h1>REKAPITULASI DATA DEMOGRAFI PER WILAYAH</h1>
      <p className="wil-doc-sub">
        Kecamatan {desa.kecamatan} · {fullName(desa)}
        {desa.luas ? ` · Luas ${desa.luas}` : ""}
      </p>
      <table className="wil-doc-table">
        <tbody>
          <tr>
            <th>RT</th>
            <td>{num(desa.rt)}</td>
            <th>RW</th>
            <td>{num(desa.rw)}</td>
            <th>KK</th>
            <td>{num(desa.kk)}</td>
          </tr>
          <tr>
            <th>Laki-laki</th>
            <td>{num(desa.laki)}</td>
            <th>Perempuan</th>
            <td>{num(desa.perempuan)}</td>
            <th>Total penduduk</th>
            <td>{num(desa.total)}</td>
          </tr>
          <tr>
            <th>Lansia</th>
            <td>{num(desa.lansia)}</td>
            <th>Balita</th>
            <td>{num(desa.balita)}</td>
            <th>Ibu hamil</th>
            <td>{num(desa.ibuHamil)}</td>
          </tr>
        </tbody>
      </table>
      <h2>Data fasilitas umum</h2>
      <table className="wil-doc-table">
        <tbody>
          {SCHOOL_ROWS.map((row) => (
            <tr key={row.key}>
              <th>{row.label}</th>
              <td colSpan={5}>
                {school(row.key).negeri} negeri, {school(row.key).swasta} swasta
              </td>
            </tr>
          ))}
          <tr>
            <th>Tempat ibadah</th>
            <td colSpan={5}>
              {WORSHIP_TILES.map((tile) => `${tile.label}: ${desa.fasilitas.ibadah?.[tile.key] ?? 0}`).join(" · ")}
            </td>
          </tr>
        </tbody>
      </table>
      <h2>TOGA / TOMAS berpengaruh</h2>
      <DocList
        headers={["Nama", "No. HP", "Alamat"]}
        rows={contacts.toga.map((item) => [item.nama, item.hp ?? "-", item.alamat ?? "-"])}
      />
      <h2>Daftar sekolah</h2>
      <DocList
        headers={["Tingkat", "Nama sekolah", "Alamat", "Kepala sekolah", "No. HP"]}
        rows={contacts.sekolah.map((item) => [item.tingkat, item.nama, item.alamat ?? "-", item.kepala ?? "-", item.hp ?? "-"])}
      />
      <h2>Daftar tempat ibadah</h2>
      <DocList
        headers={["Jenis", "Nama", "Alamat", "Pengurus", "No. HP"]}
        rows={contacts.ibadah.map((item) => [
          WORSHIP_LABEL[item.jenis],
          item.nama,
          item.alamat ?? "-",
          item.pengurus ?? "-",
          item.hp ?? "-"
        ])}
      />
      <p className="wil-doc-foot">Data per {formatDateTime(desa.syncedAt)} · dokumen terbatas untuk kepentingan dinas.</p>
    </div>
  );
}

function DocList({ headers, rows }: { headers: string[]; rows: string[][] }) {
  if (rows.length === 0) return <p className="wil-doc-empty">Belum ada data.</p>;
  return (
    <table className="wil-doc-table is-list">
      <thead>
        <tr>
          <th>No</th>
          {headers.map((header) => (
            <th key={header}>{header}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr key={index}>
            <td>{index + 1}</td>
            {row.map((cell, cellIndex) => (
              <td key={cellIndex}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function printDesa(desa: WilayahDetail) {
  const previousTitle = document.title;
  document.title = `Data Wilayah ${fullName(desa)}`.replace(/[\\/:*?"<>|]+/g, "-");
  document.body.classList.add("lp-printing");
  const cleanup = () => {
    document.body.classList.remove("lp-printing");
    document.title = previousTitle;
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.print();
  window.setTimeout(cleanup, 1000);
}
