import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Check,
  CalendarClock,
  CalendarDays,
  Clock,
  Camera,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  FileDown,
  FlaskConical,
  Hourglass,
  ImageOff,
  Map as MapIcon,
  Tags,
  Building2,
  Link2,
  LocateFixed,
  Images,
  Loader2,
  MapPin,
  Pencil,
  Plus,
  Search,
  Settings2,
  ShieldCheck,
  Trash2,
  UserRound,
  X
} from "lucide-react";
import { api } from "../lib/api";
import type { ActivityOption, ActivityPhoto, ActivityReport, CoverageSummary, Role, User } from "../lib/types";

type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;

interface KegiatanPageProps {
  user: User;
  onToast: Toast;
}

const PAGE_SIZE = 24;
const MAX_PHOTOS = 12;

const ROLE_OPTIONS: Array<{ role: Role; label: string }> = [
  { role: "admin", label: "Admin" },
  { role: "kapolsek", label: "Kapolsek" },
  { role: "pawas", label: "Pawas" },
  { role: "piket", label: "Piket SPKT" },
  { role: "urc", label: "URC / Patroli" },
  { role: "bhabin", label: "Bhabinkamtibmas" }
];

interface OptionLists {
  jenis: ActivityOption[];
  divisi: ActivityOption[];
}

const EMPTY_OPTIONS: OptionLists = { jenis: [], divisi: [] };

/** Daftar pilihan aktif + nilai lama laporan (bila pilihannya sudah dihapus admin). */
function withCurrent(list: ActivityOption[], ids: string[], names: string[]): ActivityOption[] {
  const missing = ids
    .map((id, index) => ({ id, name: names[index] ?? "Pilihan lama" }))
    .filter((item) => !list.some((option) => option.id === item.id));
  return [
    ...list,
    ...missing.map((item) => ({
      id: item.id,
      kind: list[0]?.kind ?? ("jenis" as const),
      name: `${item.name} (sudah dihapus)`,
      sortOrder: 9999,
      active: false,
      used: 0
    }))
  ];
}

/** Pilihan ganda berbentuk chip (nyaman disentuh di HP). */
function OptionPicker({
  label,
  required,
  options,
  value,
  onChange
}: {
  label: string;
  required: boolean;
  options: ActivityOption[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((item) => item !== id) : [...value, id]);
  return (
    <div className="keg-field">
      <span>
        {label}
        {required ? " *" : ""} <em>{value.length ? `(${value.length} dipilih)` : "(boleh lebih dari satu)"}</em>
      </span>
      {options.length === 0 ? (
        <small>Belum ada daftar. Admin bisa menambahkannya di menu Sistem.</small>
      ) : (
        <div className="keg-picker" role="group" aria-label={label}>
          {options.map((option) => {
            const on = value.includes(option.id);
            return (
              <button
                key={option.id}
                type="button"
                className={`keg-pick ${on ? "is-on" : ""} ${option.active ? "" : "is-old"}`}
                aria-pressed={on}
                onClick={() => toggle(option.id)}
              >
                {on ? <Check size={13} /> : null}
                {option.name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const MONTHS = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

// ---------------------------------------------------------------- tanggal

function isoDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseIso(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year ?? 1970, (month ?? 1) - 1, day ?? 1);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** Senin–Minggu dari minggu yang memuat tanggal ini. */
function weekRange(value: string): { from: string; to: string } {
  const date = parseIso(value);
  const monday = addDays(date, -((date.getDay() + 6) % 7));
  return { from: isoDate(monday), to: isoDate(addDays(monday, 6)) };
}

function monthRange(year: number, month: number): { from: string; to: string } {
  return { from: isoDate(new Date(year, month, 1)), to: isoDate(new Date(year, month + 1, 0)) };
}

const HARI = new Intl.DateTimeFormat("id-ID", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const PENDEK = new Intl.DateTimeFormat("id-ID", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const TGL = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" });
const WAKTU = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" });

/** "08:00","10:30" → "08.00 – 10.30" (tanda +1 bila melewati tengah malam). */
function jamText(mulai: string | null, selesai: string | null): string {
  const fmt = (value: string) => value.replace(":", ".");
  if (!mulai && !selesai) return "";
  if (mulai && !selesai) return `${fmt(mulai)} – selesai`;
  if (!mulai && selesai) return `s.d. ${fmt(selesai)}`;
  return `${fmt(mulai as string)} – ${fmt(selesai as string)}${(selesai as string) < (mulai as string) ? " (+1 hari)" : ""}`;
}

/** "-6.068410, 106.646752" → { lat, lng } (null bila tidak valid). */
function parseLatLng(value: string): { lat: number; lng: number } | null {
  const match = value.trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

function formatLatLng(lat: number | null, lng: number | null): string {
  return lat !== null && lng !== null ? `${lat.toFixed(6)}, ${lng.toFixed(6)}` : "";
}

function hariTanggal(value: string): string {
  return value ? HARI.format(parseIso(value)) : "-";
}

function rangeText(range: { from: string; to: string }): string {
  return range.from === range.to
    ? HARI.format(parseIso(range.from))
    : `${TGL.format(parseIso(range.from))} – ${TGL.format(parseIso(range.to))}`;
}

type QuickPeriod = "semua" | "minggu" | "bulan" | "tahun";

function quickRange(period: QuickPeriod): { from?: string; to?: string } {
  const today = new Date();
  if (period === "minggu") return weekRange(isoDate(today));
  if (period === "bulan") return monthRange(today.getFullYear(), today.getMonth());
  if (period === "tahun") return { from: `${today.getFullYear()}-01-01`, to: `${today.getFullYear()}-12-31` };
  return {};
}

// ---------------------------------------------------------------- unduh & foto

async function downloadFile(url: string, fallbackName: string): Promise<string> {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) {
    let message = `Gagal membuat PDF (${response.status})`;
    try {
      message = ((await response.json()) as { error?: { message?: string } }).error?.message ?? message;
    } catch {
      // bukan JSON
    }
    throw new Error(message);
  }
  const name = response.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? fallbackName;
  const blobUrl = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15_000);
  return name;
}

/** Kecilkan foto kamera HP (sering 4–12 MB) sebelum diunggah agar hemat kuota. */
async function compressImage(file: File): Promise<{ blob: Blob; name: string }> {
  const name = file.name.replace(/\.[^.]+$/, "") || "foto";
  if (file.size < 1_200_000 && file.type === "image/jpeg") return { blob: file, name: `${name}.jpg` };
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (blob && blob.size < file.size) return { blob, name: `${name}.jpg` };
  } catch {
    // browser tak mendukung (mis. HEIC) — kirim file asli, server yang memproses
  }
  return { blob: file, name: file.name };
}

// ---------------------------------------------------------------- halaman

export function KegiatanPage({ user, onToast }: KegiatanPageProps) {
  const isAdmin = user.role === "admin";
  const [items, setItems] = useState<ActivityReport[]>([]);
  const [total, setTotal] = useState(0);
  const [demoCount, setDemoCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [period, setPeriod] = useState<QuickPeriod>("semua");
  const [mine, setMine] = useState(false);
  const [jenisId, setJenisId] = useState("");
  const [divisiId, setDivisiId] = useState("");
  const [options, setOptions] = useState<OptionLists>(EMPTY_OPTIONS);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ActivityReport | "new" | null>(null);
  const [recapOpen, setRecapOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    api
      .activityOptions()
      .then(setOptions)
      .catch(() => setOptions(EMPTY_OPTIONS));
  }, []);

  const filters = useMemo(
    () => ({ ...quickRange(period), q: debounced || undefined, mine, jenisId: jenisId || undefined, divisiId: divisiId || undefined }),
    [period, debounced, mine, jenisId, divisiId]
  );

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.activities({ ...filters, limit: PAGE_SIZE });
      setItems(result.items);
      setTotal(result.total);
      setDemoCount(result.demoCount);
    } catch (cause) {
      onToast({ title: "Gagal memuat laporan", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setLoading(false);
    }
  }, [filters, onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const result = await api.activities({ ...filters, limit: PAGE_SIZE, offset: items.length });
      setItems((previous) => [...previous, ...result.items]);
      setTotal(result.total);
    } catch (cause) {
      onToast({ title: "Gagal memuat", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setLoadingMore(false);
    }
  }

  const opened = items.find((item) => item.id === openId) ?? null;

  function upsert(item: ActivityReport) {
    setItems((previous) => {
      const exists = previous.some((row) => row.id === item.id);
      const next = exists ? previous.map((row) => (row.id === item.id ? item : row)) : [item, ...previous];
      return [...next].sort((a, b) => b.tanggal.localeCompare(a.tanggal) || b.createdAt.localeCompare(a.createdAt));
    });
    if (!items.some((row) => row.id === item.id)) setTotal((value) => value + 1);
  }

  /** Admin menghapus langsung; role lain mengajukan permintaan yang harus disetujui. */
  async function remove(item: ActivityReport) {
    let reason: string | undefined;
    if (isAdmin) {
      if (!window.confirm(`Hapus laporan "${item.kegiatan}" beserta fotonya?`)) return;
    } else {
      const answer = window.prompt(
        `Ajukan penghapusan "${item.kegiatan}"?\n\nLaporan baru terhapus setelah disetujui admin. Tulis alasan (opsional):`,
        ""
      );
      if (answer === null) return;
      reason = answer.trim() || undefined;
    }
    try {
      const result = await api.deleteActivity(item.id, reason);
      if (result.pending) {
        await refreshItem(item.id);
        onToast({ title: "Menunggu persetujuan", message: result.message ?? "Permintaan hapus dikirim ke admin.", type: "info" });
        return;
      }
      setItems((previous) => previous.filter((row) => row.id !== item.id));
      setTotal((value) => Math.max(0, value - 1));
      setOpenId(null);
      onToast({ title: "Laporan dihapus", message: item.kegiatan, type: "success" });
    } catch (cause) {
      onToast({ title: "Gagal menghapus", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    }
  }

  async function refreshItem(id: string) {
    try {
      const result = await api.activity(id);
      setItems((previous) => previous.map((row) => (row.id === id ? result.item : row)));
    } catch {
      void load();
    }
  }

  async function cancelDeletion(item: ActivityReport) {
    if (!item.deletionPending) return;
    try {
      await api.decideDeletion(item.deletionPending.id, "cancel");
      await refreshItem(item.id);
      onToast({ title: "Permintaan hapus dibatalkan", message: item.kegiatan, type: "success" });
    } catch (cause) {
      onToast({ title: "Gagal membatalkan", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    }
  }

  return (
    <section className="keg-page">
      <header className="panel keg-head">
        <div className="keg-head-title">
          <div className="eyebrow">LAPORAN KEGIATAN</div>
          <h2>
            <ClipboardList size={18} /> Laporan Kegiatan
          </h2>
          <p>{loading ? "Memuat..." : `${total.toLocaleString("id-ID")} laporan`}</p>
        </div>
        <div className="keg-head-actions">
          <button className="btn btn-ghost" type="button" onClick={() => setRecapOpen(true)}>
            <FileDown size={15} /> <span>Rekap PDF</span>
          </button>
          {isAdmin ? (
            <button className="btn btn-ghost keg-icon-btn" type="button" onClick={() => setAdminOpen(true)} title="Pengaturan menu">
              <Settings2 size={15} /> <span>Pengaturan</span>
            </button>
          ) : null}
          <button className="btn btn-primary keg-new-desktop" type="button" onClick={() => setEditing("new")}>
            <Plus size={15} /> Buat laporan
          </button>
        </div>
      </header>

      {demoCount > 0 ? (
        <div className="keg-demo-banner">
          <FlaskConical size={15} />
          <span>
            <b>Data demo aktif</b> — {demoCount} laporan contoh (foto ilustrasi).{" "}
            {isAdmin ? "Matikan lewat tombol Pengaturan." : "Admin bisa mematikannya."}
          </span>
        </div>
      ) : null}

      <div className="panel keg-filters">
        <label className="keg-search">
          <Search size={15} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Cari kegiatan atau lokasi..." />
          {query ? (
            <button type="button" onClick={() => setQuery("")} aria-label="Hapus pencarian">
              <X size={14} />
            </button>
          ) : null}
        </label>
        <div className="keg-chips" role="tablist" aria-label="Periode">
          {(
            [
              ["semua", "Semua"],
              ["minggu", "Minggu ini"],
              ["bulan", "Bulan ini"],
              ["tahun", "Tahun ini"]
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={period === id}
              className={`keg-chip ${period === id ? "is-active" : ""}`}
              onClick={() => setPeriod(id)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={`keg-chip ${mine ? "is-active" : ""}`}
            aria-pressed={mine}
            onClick={() => setMine((value) => !value)}
          >
            <UserRound size={12} /> Laporan saya
          </button>
        </div>
        {options.jenis.length || options.divisi.length ? (
          <div className="keg-selects">
            <label className={`keg-select ${jenisId ? "is-active" : ""}`}>
              <Tags size={13} />
              <select value={jenisId} onChange={(event) => setJenisId(event.target.value)} aria-label="Filter jenis kegiatan">
                <option value="">Semua jenis kegiatan</option>
                {options.jenis.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            <label className={`keg-select ${divisiId ? "is-active" : ""}`}>
              <Building2 size={13} />
              <select value={divisiId} onChange={(event) => setDivisiId(event.target.value)} aria-label="Filter divisi / unit">
                <option value="">Semua divisi / unit</option>
                {options.divisi.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
      </div>

      {loading && items.length === 0 ? (
        <div className="keg-grid">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="panel keg-card is-skeleton" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="panel keg-empty">
          <ClipboardList size={34} />
          <h3>{debounced || period !== "semua" || mine || jenisId || divisiId ? "Tidak ada laporan yang cocok" : "Belum ada laporan kegiatan"}</h3>
          <p>Catat kegiatan beserta foto dokumentasinya, lalu ekspor ke PDF per laporan atau rekap periode.</p>
          <div className="keg-empty-actions">
            <button className="btn btn-primary" type="button" onClick={() => setEditing("new")}>
              <Plus size={15} /> Buat laporan pertama
            </button>
            {isAdmin && demoCount === 0 ? (
              <button className="btn btn-ghost" type="button" onClick={() => setAdminOpen(true)}>
                <FlaskConical size={15} /> Nyalakan data demo
              </button>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          <div className="keg-grid">
            {items.map((item) => (
              <ActivityCard key={item.id} item={item} onOpen={() => setOpenId(item.id)} />
            ))}
          </div>
          {items.length < total ? (
            <button className="btn btn-ghost keg-more" type="button" onClick={() => void loadMore()} disabled={loadingMore}>
              {loadingMore ? <Loader2 size={15} className="spin" /> : null} Muat lagi ({total - items.length} tersisa)
            </button>
          ) : null}
        </>
      )}

      <button className="keg-fab" type="button" onClick={() => setEditing("new")} aria-label="Buat laporan kegiatan">
        <Plus size={24} />
      </button>

      {opened ? (
        <ActivityDetail
          item={opened}
          onClose={() => setOpenId(null)}
          onEdit={() => setEditing(opened)}
          onDelete={() => void remove(opened)}
          onCancelDeletion={() => void cancelDeletion(opened)}
          onToast={onToast}
        />
      ) : null}

      {editing ? (
        <ActivityForm
          initial={editing === "new" ? null : editing}
          options={options}
          onClose={() => setEditing(null)}
          onSaved={(item, isNew) => {
            upsert(item);
            setEditing(null);
            setOpenId(item.id);
            onToast({ title: isNew ? "Laporan tersimpan" : "Laporan diperbarui", message: item.kegiatan, type: "success" });
          }}
          onToast={onToast}
        />
      ) : null}

      {recapOpen ? <RecapSheet options={options} onClose={() => setRecapOpen(false)} onToast={onToast} /> : null}

      {adminOpen && isAdmin ? (
        <AdminSheet
          demoCount={demoCount}
          onClose={() => setAdminOpen(false)}
          onDemoChanged={(count) => {
            setDemoCount(count);
            void load();
          }}
          onToast={onToast}
        />
      ) : null}
    </section>
  );
}

function ActivityCard({ item, onOpen }: { item: ActivityReport; onOpen: () => void }) {
  const cover = item.photos[0];
  return (
    <button type="button" className="panel keg-card" onClick={onOpen}>
      <span className="keg-cover">
        {cover ? (
          <img src={cover.thumbUrl} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="keg-cover-empty">
            <ImageOff size={22} />
          </span>
        )}
        {item.photos.length > 0 ? (
          <span className="keg-cover-count">
            <Images size={12} /> {item.photos.length}
          </span>
        ) : null}
        {item.isDemo ? <span className="keg-badge-demo">DEMO</span> : null}
        {item.deletionPending ? (
          <span className="keg-badge-pending">
            <Hourglass size={11} /> Menunggu hapus
          </span>
        ) : null}
      </span>
      <span className="keg-card-body">
        <span className="keg-card-date">
          <CalendarDays size={12} /> {PENDEK.format(parseIso(item.tanggal))}
          {item.jamMulai || item.jamSelesai ? (
            <span className="keg-card-time">
              <Clock size={12} /> {jamText(item.jamMulai, item.jamSelesai)}
            </span>
          ) : null}
        </span>
        <b className="keg-card-title">{item.kegiatan}</b>
        {item.jenisNames.length || item.divisiNames.length ? (
          <span className="keg-card-tags">
            {item.jenisNames.map((name) => (
              <span key={`j-${name}`} className="keg-tag">
                {name}
              </span>
            ))}
            {item.divisiNames.map((name) => (
              <span key={`d-${name}`} className="keg-tag is-unit">
                {name}
              </span>
            ))}
          </span>
        ) : null}
        <span className="keg-card-meta">
          <MapPin size={12} /> {item.lokasi}
        </span>
        <span className="keg-card-meta is-muted">
          <CalendarClock size={12} /> Dibuat {TGL.format(new Date(item.createdAt))}
        </span>
      </span>
    </button>
  );
}

// ---------------------------------------------------------------- sheet dasar

function Sheet({
  title,
  eyebrow,
  onClose,
  children,
  footer,
  wide
}: {
  title: ReactNode;
  eyebrow?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    document.body.classList.add("keg-sheet-open");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.classList.remove("keg-sheet-open");
    };
  }, [onClose]);
  return createPortal(
    <div
      className="keg-backdrop"
      role="dialog"
      aria-modal="true"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={`keg-sheet ${wide ? "is-wide" : ""}`}>
        <header className="keg-sheet-head">
          <button type="button" className="icon-btn keg-back" onClick={onClose} aria-label="Kembali">
            <ArrowLeft size={18} />
          </button>
          <div className="keg-sheet-title">
            {eyebrow ? <div className="eyebrow">{eyebrow}</div> : null}
            <h3>{title}</h3>
          </div>
          <button type="button" className="icon-btn keg-close" onClick={onClose} aria-label="Tutup">
            <X size={18} />
          </button>
        </header>
        <div className="keg-sheet-body">{children}</div>
        {footer ? <footer className="keg-sheet-foot">{footer}</footer> : null}
      </div>
    </div>,
    document.body
  );
}

// ---------------------------------------------------------------- detail

function ActivityDetail({
  item,
  onClose,
  onEdit,
  onDelete,
  onCancelDeletion,
  onToast
}: {
  item: ActivityReport;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onCancelDeletion: () => void;
  onToast: Toast;
}) {
  const [busy, setBusy] = useState(false);
  const [viewer, setViewer] = useState<number | null>(null);

  async function pdf() {
    setBusy(true);
    try {
      const name = await downloadFile(`/api/activities/${encodeURIComponent(item.id)}/pdf`, "laporan-kegiatan.pdf");
      onToast({ title: "PDF siap", message: name, type: "success" });
    } catch (cause) {
      onToast({ title: "Gagal membuat PDF", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      eyebrow={item.isDemo ? "LAPORAN KEGIATAN · DEMO" : "LAPORAN KEGIATAN"}
      title={item.kegiatan}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn btn-primary" type="button" onClick={() => void pdf()} disabled={busy}>
            {busy ? <Loader2 size={15} className="spin" /> : <Download size={15} />} PDF
          </button>
          {item.canEdit ? (
            <>
              <button className="btn btn-ghost" type="button" onClick={onEdit}>
                <Pencil size={15} /> Ubah
              </button>
              {item.deletionPending ? (
                <button className="btn btn-ghost" type="button" onClick={onCancelDeletion}>
                  <X size={15} /> Batalkan permintaan hapus
                </button>
              ) : (
                <button className="btn btn-ghost keg-danger" type="button" onClick={onDelete}>
                  <Trash2 size={15} /> Hapus
                </button>
              )}
            </>
          ) : null}
        </>
      }
    >
      {item.deletionPending ? (
        <div className="keg-pending-note">
          <Hourglass size={15} />
          <span>
            <b>Menunggu persetujuan hapus</b>
            {item.deletionPending.requestedBy ? ` — diajukan ${item.deletionPending.requestedBy}` : ""},{" "}
            {WAKTU.format(new Date(item.deletionPending.requestedAt))}.
            {item.deletionPending.reason ? ` Alasan: ${item.deletionPending.reason}` : ""} Laporan tetap tersimpan sampai disetujui.
          </span>
        </div>
      ) : null}
      <dl className="keg-fields">
        <div>
          <dt>KEGIATAN</dt>
          <dd>{item.kegiatan}</dd>
        </div>
        <div>
          <dt>JENIS KEGIATAN</dt>
          <dd>{item.jenisName || <span className="muted">—</span>}</dd>
        </div>
        <div>
          <dt>DIVISI / UNIT</dt>
          <dd>{item.divisiName || <span className="muted">—</span>}</dd>
        </div>
        <div>
          <dt>LOKASI</dt>
          <dd>{item.lokasi}</dd>
        </div>
        <div>
          <dt>HARI / TGL</dt>
          <dd>{hariTanggal(item.tanggal)}</dd>
        </div>
        <div>
          <dt>JAM</dt>
          <dd>{jamText(item.jamMulai, item.jamSelesai) || <span className="muted">—</span>}</dd>
        </div>
        <div>
          <dt>LATLONG</dt>
          <dd className="keg-mono">{formatLatLng(item.lat, item.lng) || <span className="muted">—</span>}</dd>
        </div>
        <div>
          <dt>NAMA DAERAH</dt>
          <dd>{item.namaDaerah || <span className="muted">—</span>}</dd>
        </div>
        <div>
          <dt>LINK MAPS</dt>
          <dd>
            {item.linkMaps ? (
              <a className="keg-link" href={item.linkMaps} target="_blank" rel="noreferrer">
                {item.linkMaps}
              </a>
            ) : (
              <span className="muted">—</span>
            )}
          </dd>
        </div>
        <div className="is-block">
          <dt>PERSONEL PELAKSANA TUGAS{item.personel.length ? ` (${item.personel.length})` : ""}</dt>
          <dd>
            {item.personel.length === 0 ? (
              <span className="muted">—</span>
            ) : (
              <ol className="keg-personel-list">
                {item.personel.map((name, index) => (
                  <li key={`${name}-${index}`}>{name}</li>
                ))}
              </ol>
            )}
          </dd>
        </div>
        <div className="is-block">
          <dt>DETAIL KEGIATAN</dt>
          <dd className="keg-detail-text">{item.detail || <span className="muted">—</span>}</dd>
        </div>
        {item.mapUrl ? (
          <div className="is-block">
            <dt>PETA LOKASI</dt>
            <dd>
              <a
                className="keg-doc-box keg-map"
                href={item.linkMaps ?? `https://www.google.com/maps?q=${item.lat},${item.lng}`}
                target="_blank"
                rel="noreferrer"
                title="Buka di Google Maps"
              >
                <img src={item.mapUrl} alt={`Peta lokasi ${item.lokasi}`} loading="lazy" />
              </a>
            </dd>
          </div>
        ) : null}
        <div className="is-block">
          <dt>
            DOKUMENTASI{item.photos.length ? ` (${item.photos.length} foto)` : ""}
          </dt>
          <dd>
            <div className="keg-doc-box">
              {item.photos.length === 0 ? (
                <span className="muted">Tidak ada foto dokumentasi.</span>
              ) : (
                <div className="keg-gallery">
                  {item.photos.map((photo, index) => (
                    <button key={photo.id} type="button" onClick={() => setViewer(index)} aria-label={`Lihat foto ${index + 1}`}>
                      <img src={photo.thumbUrl} alt={`Dokumentasi ${index + 1}`} loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </dd>
        </div>
      </dl>
      <p className="keg-meta">
        <CalendarClock size={13} /> Laporan dibuat {WAKTU.format(new Date(item.createdAt))}
        {item.updatedAt !== item.createdAt ? ` · diperbarui ${WAKTU.format(new Date(item.updatedAt))}` : ""}
      </p>
      {!item.canEdit ? (
        <p className="keg-meta">
          <ShieldCheck size={13} /> Hanya pembuat laporan, admin, atau role yang diizinkan admin yang bisa mengubah laporan ini.
        </p>
      ) : null}
      {viewer !== null ? <PhotoViewer photos={item.photos} index={viewer} onChange={setViewer} onClose={() => setViewer(null)} /> : null}
    </Sheet>
  );
}

function PhotoViewer({
  photos,
  index,
  onChange,
  onClose
}: {
  photos: ActivityPhoto[];
  index: number;
  onChange: (index: number) => void;
  onClose: () => void;
}) {
  const touch = useRef<number | null>(null);
  const photo = photos[index];
  const go = useCallback((delta: number) => onChange((index + delta + photos.length) % photos.length), [index, photos.length, onChange]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight") go(1);
      if (event.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);
  if (!photo) return null;
  return createPortal(
    <div
      className="keg-viewer"
      onClick={onClose}
      onTouchStart={(event) => {
        touch.current = event.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(event) => {
        const start = touch.current;
        const end = event.changedTouches[0]?.clientX;
        if (start !== null && end !== undefined && Math.abs(end - start) > 50) go(end < start ? 1 : -1);
        touch.current = null;
      }}
    >
      <img src={photo.url} alt={`Dokumentasi ${index + 1}`} onClick={(event) => event.stopPropagation()} />
      <span className="keg-viewer-count">
        {index + 1} / {photos.length}
      </span>
      <button type="button" className="keg-viewer-close" onClick={onClose} aria-label="Tutup">
        <X size={22} />
      </button>
      {photos.length > 1 ? (
        <>
          <button
            type="button"
            className="keg-viewer-nav is-prev"
            onClick={(event) => {
              event.stopPropagation();
              go(-1);
            }}
            aria-label="Foto sebelumnya"
          >
            <ChevronLeft size={26} />
          </button>
          <button
            type="button"
            className="keg-viewer-nav is-next"
            onClick={(event) => {
              event.stopPropagation();
              go(1);
            }}
            aria-label="Foto berikutnya"
          >
            <ChevronRight size={26} />
          </button>
        </>
      ) : null}
    </div>,
    document.body
  );
}

// ---------------------------------------------------------------- form

interface PhotoSlot {
  key: string;
  photo: ActivityPhoto | null;
  preview: string | null;
  progress: number;
  error: string | null;
  /** Diunggah di sesi form ini (dihapus bila form dibatalkan). */
  fresh: boolean;
}

function ActivityForm({
  initial,
  options,
  onClose,
  onSaved,
  onToast
}: {
  initial: ActivityReport | null;
  options: OptionLists;
  onClose: () => void;
  onSaved: (item: ActivityReport, isNew: boolean) => void;
  onToast: Toast;
}) {
  const [kegiatan, setKegiatan] = useState(initial?.kegiatan ?? "");
  const [lokasi, setLokasi] = useState(initial?.lokasi ?? "");
  const [jenisIds, setJenisIds] = useState<string[]>(initial?.jenisIds ?? []);
  const [divisiIds, setDivisiIds] = useState<string[]>(initial?.divisiIds ?? []);
  const jenisList = withCurrent(options.jenis, initial?.jenisIds ?? [], initial?.jenisNames ?? []);
  const divisiList = withCurrent(options.divisi, initial?.divisiIds ?? [], initial?.divisiNames ?? []);
  const [tanggal, setTanggal] = useState(initial?.tanggal ?? isoDate(new Date()));
  const [jamMulai, setJamMulai] = useState(initial?.jamMulai ?? "");
  const [jamSelesai, setJamSelesai] = useState(initial?.jamSelesai ?? "");
  const [latLng, setLatLng] = useState(formatLatLng(initial?.lat ?? null, initial?.lng ?? null));
  const [namaDaerah, setNamaDaerah] = useState(initial?.namaDaerah ?? "");
  const [linkMaps, setLinkMaps] = useState(initial?.linkMaps ?? "");
  const [personel, setPersonel] = useState<string[]>(() => (initial?.personel.length ? initial.personel : [""]));
  const [locating, setLocating] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [geocoding, setGeocoding] = useState(false);
  /** Alamat dari GPS yang belum dipakai karena kolom NAMA DAERAH sudah diisi manual. */
  const [suggestedNama, setSuggestedNama] = useState<string | null>(null);
  const namaRef = useRef(namaDaerah);
  namaRef.current = namaDaerah;
  /** Nilai terakhir yang diisi otomatis (boleh ditimpa lagi tanpa bertanya). */
  const autoNama = useRef<string | null>(null);
  const [detail, setDetail] = useState(initial?.detail ?? "");
  const [slots, setSlots] = useState<PhotoSlot[]>(
    () =>
      initial?.photos.map((photo) => ({ key: photo.id, photo, preview: null, progress: 1, error: null, fresh: false })) ?? []
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const saved = useRef(false);

  const uploading = slots.some((slot) => !slot.photo && !slot.error);

  // Batal: buang foto yang baru diunggah tapi tidak jadi disimpan.
  useEffect(
    () => () => {
      for (const slot of slotsRef.current) {
        if (slot.preview) URL.revokeObjectURL(slot.preview);
        if (!saved.current && slot.fresh && slot.photo) void api.deleteActivityPhoto(slot.photo.id).catch(() => undefined);
      }
    },
    []
  );

  const patchSlot = (key: string, patch: Partial<PhotoSlot>) =>
    setSlots((previous) => previous.map((slot) => (slot.key === key ? { ...slot, ...patch } : slot)));

  async function addFiles(list: FileList | null) {
    if (!list || list.length === 0) return;
    const room = MAX_PHOTOS - slotsRef.current.length;
    const files = Array.from(list).filter((file) => file.type.startsWith("image/") || /\.(heic|heif)$/i.test(file.name));
    if (files.length < list.length) onToast({ title: "Hanya gambar", message: "File selain gambar dilewati.", type: "info" });
    if (files.length > room) onToast({ title: `Maksimal ${MAX_PHOTOS} foto`, message: `${files.length - room} foto tidak ditambahkan.`, type: "info" });
    const picked = files.slice(0, Math.max(0, room));
    const fresh: PhotoSlot[] = picked.map((file) => ({
      key: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      photo: null,
      preview: URL.createObjectURL(file),
      progress: 0,
      error: null,
      fresh: true
    }));
    setSlots((previous) => [...previous, ...fresh]);
    // Unggah berurutan: lebih stabil di sinyal HP yang lemah.
    for (const [index, file] of picked.entries()) {
      const slot = fresh[index];
      if (!slot) continue;
      try {
        const { blob, name } = await compressImage(file);
        const photo = await api.uploadActivityPhoto(blob, name, (fraction) => patchSlot(slot.key, { progress: fraction }));
        if (!slotsRef.current.some((item) => item.key === slot.key)) {
          void api.deleteActivityPhoto(photo.id).catch(() => undefined);
          continue;
        }
        patchSlot(slot.key, { photo, progress: 1 });
      } catch (cause) {
        patchSlot(slot.key, { error: cause instanceof Error ? cause.message : "Gagal mengunggah" });
      }
    }
  }

  function removeSlot(slot: PhotoSlot) {
    if (slot.preview) URL.revokeObjectURL(slot.preview);
    if (slot.fresh && slot.photo) void api.deleteActivityPhoto(slot.photo.id).catch(() => undefined);
    setSlots((previous) => previous.filter((item) => item.key !== slot.key));
  }

  function moveSlot(index: number, delta: number) {
    setSlots((previous) => {
      const target = index + delta;
      if (target < 0 || target >= previous.length) return previous;
      const next = [...previous];
      [next[index], next[target]] = [next[target] as PhotoSlot, next[index] as PhotoSlot];
      return next;
    });
  }

  function setPersonelAt(index: number, value: string) {
    setPersonel((previous) => previous.map((name, i) => (i === index ? value : name)));
  }

  /** Tempel daftar banyak baris (mis. dari WhatsApp) → dipecah per personel, nomor "1." dibuang. */
  function pastePersonel(index: number, text: string): boolean {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.replace(/^\s*\d+\s*[.)-]\s*/, "").trim())
      .filter(Boolean);
    if (lines.length < 2) return false;
    setPersonel((previous) => {
      const next = [...previous];
      next.splice(index, previous[index]?.trim() ? 0 : 1, ...lines);
      return next.slice(0, 40);
    });
    return true;
  }

  function movePersonel(index: number, delta: number) {
    setPersonel((previous) => {
      const target = index + delta;
      if (target < 0 || target >= previous.length) return previous;
      const next = [...previous];
      [next[index], next[target]] = [next[target] as string, next[index] as string];
      return next;
    });
  }

  /** Isi NAMA DAERAH dari koordinat; tidak menimpa isian manual (ditawarkan sebagai saran). */
  async function fillNamaDaerah(lat: number, lng: number, prefix: string) {
    setGeocoding(true);
    setSuggestedNama(null);
    try {
      const result = await api.reverseGeocode(lat, lng);
      const current = namaRef.current.trim();
      if (!current || current === autoNama.current) {
        setNamaDaerah(result.namaDaerah);
        autoNama.current = result.namaDaerah;
        setLocationNote(`${prefix} Nama daerah terisi otomatis — periksa kembali sebelum disimpan.`);
      } else if (current !== result.namaDaerah) {
        setSuggestedNama(result.namaDaerah);
        setLocationNote(prefix);
      } else {
        setLocationNote(prefix);
      }
    } catch (cause) {
      setLocationNote(`${prefix} ${cause instanceof Error ? cause.message : "Nama daerah tidak ditemukan; isi manual."}`);
    } finally {
      setGeocoding(false);
    }
  }

  function readMyLocation() {
    if (!navigator.geolocation) {
      setLocationNote("Browser ini tidak mendukung GPS. Isi koordinat manual.");
      return;
    }
    setLocating(true);
    setLocationNote(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLatLng(formatLatLng(position.coords.latitude, position.coords.longitude));
        setLocationNote(`Lokasi HP terbaca (akurasi ±${Math.round(position.coords.accuracy)} m). Mencari nama daerah...`);
        void fillNamaDaerah(
          position.coords.latitude,
          position.coords.longitude,
          `Lokasi HP terbaca (akurasi ±${Math.round(position.coords.accuracy)} m).`
        );
        if (!linkMaps.trim()) {
          setLinkMaps(`https://www.google.com/maps?q=${position.coords.latitude.toFixed(6)},${position.coords.longitude.toFixed(6)}`);
        }
        setLocating(false);
      },
      (cause) => {
        setLocationNote(
          cause.code === cause.PERMISSION_DENIED
            ? "Izin lokasi ditolak. Aktifkan izin lokasi untuk situs ini, atau isi manual."
            : "Lokasi HP tidak terbaca. Coba lagi di tempat terbuka, atau isi manual."
        );
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 }
    );
  }

  async function coordsFromLink() {
    if (!linkMaps.trim()) return;
    setResolving(true);
    setLocationNote(null);
    try {
      const result = await api.resolveMapsLink(linkMaps.trim());
      setLatLng(formatLatLng(result.lat, result.lng));
      setLocationNote("Koordinat diambil dari link Google Maps.");
      void fillNamaDaerah(result.lat, result.lng, "Koordinat diambil dari link Google Maps.");
    } catch (cause) {
      setLocationNote(cause instanceof Error ? cause.message : "Koordinat tidak ditemukan di link.");
    } finally {
      setResolving(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (kegiatan.trim().length < 3) return setError("Isi nama kegiatan (minimal 3 karakter).");
    if (jenisList.length && jenisIds.length === 0) return setError("Pilih minimal satu jenis kegiatan.");
    if (divisiList.length && divisiIds.length === 0) return setError("Pilih minimal satu divisi / unit pelaksana.");
    if (lokasi.trim().length < 2) return setError("Isi lokasi kegiatan.");
    if (!tanggal) return setError("Pilih hari / tanggal kegiatan.");
    if (!jamMulai || !jamSelesai) return setError("Isi jam mulai dan jam selesai kegiatan.");
    const coords = latLng.trim() ? parseLatLng(latLng) : null;
    if (latLng.trim() && !coords) return setError("Format LATLONG tidak valid. Contoh: -6.068410, 106.646752");
    if (linkMaps.trim() && !/^https?:\/\//i.test(linkMaps.trim())) return setError("Link maps harus diawali https://");
    if (uploading) return setError("Tunggu foto selesai diunggah.");
    setSaving(true);
    setError(null);
    const input = {
      kegiatan: kegiatan.trim(),
      lokasi: lokasi.trim(),
      tanggal,
      jamMulai: jamMulai || null,
      jamSelesai: jamSelesai || null,
      lat: coords?.lat ?? null,
      lng: coords?.lng ?? null,
      namaDaerah: namaDaerah.trim() || null,
      linkMaps: linkMaps.trim() || null,
      personel: personel.map((name) => name.trim()).filter(Boolean),
      jenisIds,
      divisiIds,
      detail: detail.trim(),
      photoIds: slots.filter((slot) => slot.photo).map((slot) => (slot.photo as ActivityPhoto).id)
    };
    try {
      const result = initial ? await api.updateActivity(initial.id, input) : await api.createActivity(input);
      saved.current = true;
      onSaved(result.item, !initial);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menyimpan laporan.");
      setSaving(false);
    }
  }

  const failed = slots.filter((slot) => slot.error).length;

  return (
    <Sheet
      eyebrow="LAPORAN KEGIATAN"
      title={initial ? "Ubah laporan" : "Laporan baru"}
      onClose={onClose}
      wide
      footer={
        <>
          {error ? <span className="keg-form-error">{error}</span> : null}
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={saving}>
            Batal
          </button>
          <button className="btn btn-primary" type="submit" form="keg-form" disabled={saving || uploading}>
            {saving || uploading ? <Loader2 size={15} className="spin" /> : null}
            {uploading ? "Mengunggah foto..." : saving ? "Menyimpan..." : "Simpan laporan"}
          </button>
        </>
      }
    >
      <form id="keg-form" className="keg-form" onSubmit={submit}>
        <label className="keg-field">
          <span>KEGIATAN *</span>
          <input
            value={kegiatan}
            onChange={(event) => setKegiatan(event.target.value)}
            placeholder="mis. Patroli dialogis malam hari"
            maxLength={200}
            autoFocus={!initial}
            enterKeyHint="next"
          />
        </label>
        <OptionPicker label="JENIS KEGIATAN" required={jenisList.length > 0} options={jenisList} value={jenisIds} onChange={setJenisIds} />
        <OptionPicker label="DIVISI / UNIT" required={divisiList.length > 0} options={divisiList} value={divisiIds} onChange={setDivisiIds} />
        <label className="keg-field">
          <span>LOKASI *</span>
          <input
            value={lokasi}
            onChange={(event) => setLokasi(event.target.value)}
            placeholder="mis. Pos kamling Kp. Melayu Barat"
            maxLength={200}
            enterKeyHint="next"
          />
        </label>
        <label className="keg-field">
          <span>HARI / TGL *</span>
          <input type="date" value={tanggal} max={isoDate(addDays(new Date(), 1))} onChange={(event) => setTanggal(event.target.value)} />
          <small>{hariTanggal(tanggal)}</small>
        </label>
        <div className="keg-field">
          <span>JAM *</span>
          <div className="keg-time-row">
            <label>
              <small>Dari</small>
              <input type="time" value={jamMulai} onChange={(event) => setJamMulai(event.target.value)} aria-label="Jam mulai" />
            </label>
            <span className="keg-time-sep">s.d.</span>
            <label>
              <small>Sampai</small>
              <input type="time" value={jamSelesai} onChange={(event) => setJamSelesai(event.target.value)} aria-label="Jam selesai" />
            </label>
          </div>
          {jamMulai && jamSelesai && jamSelesai < jamMulai ? (
            <small>Jam selesai lebih awal dari jam mulai — dianggap selesai keesokan harinya.</small>
          ) : null}
        </div>

        <div className="keg-field">
          <span>LATLONG</span>
          <div className="keg-inline">
            <input
              value={latLng}
              onChange={(event) => setLatLng(event.target.value)}
              placeholder="-6.068410, 106.646752"
              inputMode="text"
              autoComplete="off"
            />
            <button className="btn btn-ghost" type="button" onClick={readMyLocation} disabled={locating || geocoding}>
              {locating || geocoding ? <Loader2 size={14} className="spin" /> : <LocateFixed size={14} />} Lokasi saya
            </button>
          </div>
          {latLng.trim() && !parseLatLng(latLng) ? <small className="keg-warn">Format: latitude, longitude</small> : null}
        </div>

        <div className="keg-field">
          <span>
            NAMA DAERAH {geocoding ? <em>(mencari dari koordinat...)</em> : null}
          </span>
          <textarea
            className="keg-textarea-sm"
            value={namaDaerah}
            onChange={(event) => setNamaDaerah(event.target.value)}
            rows={3}
            maxLength={400}
            aria-label="Nama daerah"
            placeholder="Terisi otomatis saat menekan Lokasi saya, atau ketik mis. Jl. Raya Kampung Melayu, Kp. Melayu Timur, Kec. Teluknaga, Kabupaten Tangerang, Banten 15510"
          />
          {suggestedNama ? (
            <div className="keg-suggest">
              <span>
                Alamat dari GPS: <b>{suggestedNama}</b>
              </span>
              <button
                className="btn btn-ghost"
                type="button"
                onClick={() => {
                  setNamaDaerah(suggestedNama);
                  autoNama.current = suggestedNama;
                  setSuggestedNama(null);
                }}
              >
                Pakai alamat ini
              </button>
            </div>
          ) : null}
        </div>

        <div className="keg-field">
          <span>LINK MAPS</span>
          <div className="keg-inline">
            <input
              value={linkMaps}
              onChange={(event) => setLinkMaps(event.target.value)}
              onBlur={() => {
                if (linkMaps.trim() && !latLng.trim()) void coordsFromLink();
              }}
              placeholder="https://maps.app.goo.gl/..."
              inputMode="url"
              autoComplete="off"
            />
            {linkMaps.trim() ? (
              <button className="btn btn-ghost" type="button" onClick={() => void coordsFromLink()} disabled={resolving}>
                {resolving ? <Loader2 size={14} className="spin" /> : <MapPin size={14} />} Ambil koordinat
              </button>
            ) : parseLatLng(latLng) ? (
              <button
                className="btn btn-ghost"
                type="button"
                onClick={() => {
                  const coords = parseLatLng(latLng);
                  if (coords) setLinkMaps(`https://www.google.com/maps?q=${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}`);
                }}
              >
                <Link2 size={14} /> Buat dari koordinat
              </button>
            ) : null}
          </div>
          {locationNote ? <small>{locationNote}</small> : <small>Tempel link dari tombol Bagikan di Google Maps; koordinat terisi otomatis. Peta jalan ikut tercetak di PDF.</small>}
        </div>

        <div className="keg-field">
          <span>
            PERSONEL PELAKSANA TUGAS <em>({personel.filter((name) => name.trim()).length})</em>
          </span>
          <div className="keg-personel">
            {personel.map((name, index) => (
              <div className="keg-personel-row" key={index}>
                <span className="keg-personel-no">{index + 1}.</span>
                <input
                  value={name}
                  maxLength={160}
                  placeholder={index === 0 ? "mis. IPTU NAMA ( KANIT BINMAS )" : "Nama / pangkat / jabatan"}
                  onChange={(event) => setPersonelAt(index, event.target.value)}
                  onPaste={(event) => {
                    if (pastePersonel(index, event.clipboardData.getData("text"))) event.preventDefault();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      if (personel.length < 40) setPersonel((previous) => [...previous.slice(0, index + 1), "", ...previous.slice(index + 1)]);
                    }
                  }}
                />
                {index > 0 ? (
                  <button type="button" className="icon-btn" onClick={() => movePersonel(index, -1)} aria-label="Naikkan">
                    <ChevronLeft size={14} style={{ transform: "rotate(90deg)" }} />
                  </button>
                ) : null}
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setPersonel((previous) => (previous.length > 1 ? previous.filter((_, i) => i !== index) : [""]))}
                  aria-label="Hapus personel"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-ghost keg-personel-add"
            disabled={personel.length >= 40}
            onClick={() => setPersonel((previous) => [...previous, ""])}
          >
            <Plus size={14} /> Tambah personel
          </button>
          <small>Teks bebas (tidak terhubung ke akun petugas). Bisa tempel daftar banyak baris sekaligus; nomor urut dibuat otomatis.</small>
        </div>

        <label className="keg-field">
          <span>DETAIL KEGIATAN</span>
          <textarea
            value={detail}
            onChange={(event) => setDetail(event.target.value)}
            rows={7}
            maxLength={8000}
            placeholder="Uraikan jalannya kegiatan, hasil, dan situasi akhir..."
          />
          <small className="keg-counter">{detail.length}/8000</small>
        </label>
        <div className="keg-field">
          <span>
            DOKUMENTASI <em>({slots.length}/{MAX_PHOTOS} foto)</em>
          </span>
          <div className="keg-photos">
            {slots.map((slot, index) => (
              <div key={slot.key} className={`keg-photo ${slot.error ? "is-error" : ""}`}>
                <img src={slot.photo?.thumbUrl ?? slot.preview ?? ""} alt={`Foto ${index + 1}`} />
                {!slot.photo && !slot.error ? (
                  <span className="keg-photo-progress">
                    <i style={{ width: `${Math.round(slot.progress * 100)}%` }} />
                  </span>
                ) : null}
                {slot.error ? <span className="keg-photo-error">{slot.error}</span> : null}
                {index === 0 && slot.photo ? <span className="keg-photo-cover">Sampul</span> : null}
                <div className="keg-photo-tools">
                  {index > 0 ? (
                    <button type="button" onClick={() => moveSlot(index, -1)} aria-label="Geser ke kiri">
                      <ChevronLeft size={14} />
                    </button>
                  ) : null}
                  <button type="button" onClick={() => removeSlot(slot)} aria-label="Hapus foto">
                    <X size={14} />
                  </button>
                </div>
              </div>
            ))}
            {slots.length < MAX_PHOTOS ? (
              <button type="button" className="keg-photo-add" onClick={() => fileRef.current?.click()}>
                <Camera size={22} />
                <span>Tambah foto</span>
              </button>
            ) : null}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(event) => {
              void addFiles(event.target.files);
              event.target.value = "";
            }}
          />
          <small>
            Hanya gambar (JPG/PNG/WEBP). Foto dikecilkan otomatis sebelum diunggah dan data lokasi GPS kamera dihapus.
            {failed ? ` ${failed} foto gagal — hapus lalu coba lagi.` : ""}
          </small>
        </div>

      </form>
    </Sheet>
  );
}

// ---------------------------------------------------------------- rekap PDF

type RecapKind = "mingguan" | "bulanan" | "tahunan" | "rentang";

type ExportMode = "rekap" | "cakupan";

function RecapSheet({ options, onClose, onToast }: { options: OptionLists; onClose: () => void; onToast: Toast }) {
  const today = new Date();
  const [mode, setMode] = useState<ExportMode>("rekap");
  const [jenisId, setJenisId] = useState("");
  const [divisiId, setDivisiId] = useState("");
  const [coverage, setCoverage] = useState<CoverageSummary | null>(null);
  const [kind, setKind] = useState<RecapKind>("mingguan");
  const [weekDate, setWeekDate] = useState(isoDate(today));
  const [month, setMonth] = useState(today.getMonth());
  const [year, setYear] = useState(today.getFullYear());
  const [from, setFrom] = useState(isoDate(addDays(today, -29)));
  const [to, setTo] = useState(isoDate(today));
  const [withPhotos, setWithPhotos] = useState(true);
  const [mine, setMine] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const range = useMemo(() => {
    if (kind === "mingguan") return weekRange(weekDate || isoDate(today));
    if (kind === "bulanan") return monthRange(year, month);
    if (kind === "tahunan") return { from: `${year}-01-01`, to: `${year}-12-31` };
    return from <= to ? { from, to } : { from: to, to: from };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, weekDate, month, year, from, to]);

  const optionFilter = useMemo(() => ({ jenisId: jenisId || undefined, divisiId: divisiId || undefined }), [jenisId, divisiId]);

  useEffect(() => {
    let cancelled = false;
    setCount(null);
    setCoverage(null);
    const timer = window.setTimeout(() => {
      if (mode === "cakupan") {
        api
          .activityCoverage({ ...range, mine, ...optionFilter })
          .then((result) => {
            if (cancelled) return;
            setCoverage(result);
            setCount(result.total);
          })
          .catch(() => undefined);
      } else {
        api
          .activities({ ...range, mine, ...optionFilter, limit: 1 })
          .then((result) => {
            if (!cancelled) setCount(result.total);
          })
          .catch(() => undefined);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [range, mine, optionFilter, mode]);

  const years = Array.from({ length: 6 }, (_, index) => today.getFullYear() - index);

  async function download() {
    setBusy(true);
    try {
      const params = new URLSearchParams({ from: range.from, to: range.to });
      if (mode === "rekap") {
        params.set("periode", kind);
        params.set("foto", withPhotos ? "1" : "0");
      }
      if (mine) params.set("mine", "1");
      if (jenisId) params.set("jenisId", jenisId);
      if (divisiId) params.set("divisiId", divisiId);
      const name =
        mode === "cakupan"
          ? await downloadFile(`/api/activities/coverage.pdf?${params.toString()}`, "cakupan-kegiatan.pdf")
          : await downloadFile(`/api/activities/report.pdf?${params.toString()}`, "rekap-kegiatan.pdf");
      onToast({ title: mode === "cakupan" ? "PDF cakupan siap" : "Rekap PDF siap", message: name, type: "success" });
      onClose();
    } catch (cause) {
      onToast({ title: "Gagal membuat rekap", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      eyebrow="EXPORT PDF"
      title={mode === "cakupan" ? "Cakupan wilayah kegiatan" : "Rekap laporan kegiatan"}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={busy}>
            Batal
          </button>
          <button className="btn btn-primary" type="button" onClick={() => void download()} disabled={busy}>
            {busy ? <Loader2 size={15} className="spin" /> : <FileDown size={15} />} Unduh PDF
          </button>
        </>
      }
    >
      <div className="keg-recap">
        <div className="keg-mode" role="tablist" aria-label="Jenis laporan PDF">
          <button type="button" role="tab" aria-selected={mode === "rekap"} className={mode === "rekap" ? "is-active" : ""} onClick={() => setMode("rekap")}>
            <ClipboardList size={16} />
            <span>
              <b>Rekap kegiatan</b>
              <small>Daftar & rincian tiap kegiatan</small>
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "cakupan"}
            className={mode === "cakupan" ? "is-active" : ""}
            onClick={() => setMode("cakupan")}
          >
            <MapIcon size={16} />
            <span>
              <b>Cakupan wilayah</b>
              <small>Desa/kel yang sudah & belum tersentuh + peta</small>
            </span>
          </button>
        </div>
        <div className="keg-seg" role="tablist" aria-label="Jenis rekap">
          {(
            [
              ["mingguan", "Mingguan"],
              ["bulanan", "Bulanan"],
              ["tahunan", "Tahunan"],
              ["rentang", "Rentang"]
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={kind === id} className={kind === id ? "is-active" : ""} onClick={() => setKind(id)}>
              {label}
            </button>
          ))}
        </div>

        {kind === "mingguan" ? (
          <div className="keg-recap-inputs">
            <label className="keg-field">
              <span>Pilih tanggal dalam minggu</span>
              <input type="date" value={weekDate} onChange={(event) => setWeekDate(event.target.value)} />
            </label>
            <div className="keg-chips">
              <button type="button" className="keg-chip" onClick={() => setWeekDate(isoDate(today))}>
                Minggu ini
              </button>
              <button type="button" className="keg-chip" onClick={() => setWeekDate(isoDate(addDays(today, -7)))}>
                Minggu lalu
              </button>
            </div>
          </div>
        ) : null}
        {kind === "bulanan" ? (
          <div className="keg-recap-inputs is-two">
            <label className="keg-field">
              <span>Bulan</span>
              <select value={month} onChange={(event) => setMonth(Number(event.target.value))}>
                {MONTHS.map((name, index) => (
                  <option key={name} value={index}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="keg-field">
              <span>Tahun</span>
              <select value={year} onChange={(event) => setYear(Number(event.target.value))}>
                {years.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
        {kind === "tahunan" ? (
          <div className="keg-recap-inputs">
            <label className="keg-field">
              <span>Tahun</span>
              <select value={year} onChange={(event) => setYear(Number(event.target.value))}>
                {years.map((value) => (
                  <option key={value} value={value}>
                    {value}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}
        {kind === "rentang" ? (
          <div className="keg-recap-inputs is-two">
            <label className="keg-field">
              <span>Dari</span>
              <input type="date" value={from} max={to} onChange={(event) => setFrom(event.target.value)} />
            </label>
            <label className="keg-field">
              <span>Sampai</span>
              <input type="date" value={to} min={from} onChange={(event) => setTo(event.target.value)} />
            </label>
          </div>
        ) : null}

        {options.jenis.length || options.divisi.length ? (
          <div className="keg-recap-inputs is-two">
            <label className="keg-field">
              <span>Jenis kegiatan</span>
              <select value={jenisId} onChange={(event) => setJenisId(event.target.value)}>
                <option value="">Semua jenis</option>
                {options.jenis.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="keg-field">
              <span>Divisi / unit</span>
              <select value={divisiId} onChange={(event) => setDivisiId(event.target.value)}>
                <option value="">Semua divisi / unit</option>
                {options.divisi.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : null}

        <div className="keg-recap-summary">
          <CalendarDays size={16} />
          <div>
            <b>{rangeText(range)}</b>
            <span>
              {count === null
                ? "Menghitung..."
                : mode === "cakupan"
                  ? `${count.toLocaleString("id-ID")} kegiatan dianalisis`
                  : `${count.toLocaleString("id-ID")} laporan kegiatan akan masuk rekap`}
            </span>
          </div>
        </div>

        {mode === "cakupan" ? (
          <CoveragePreview coverage={coverage} />
        ) : (
          <label className="keg-switch">
            <input type="checkbox" checked={withPhotos} onChange={(event) => setWithPhotos(event.target.checked)} />
            <span>Sertakan foto dokumentasi</span>
          </label>
        )}
        <label className="keg-switch">
          <input type="checkbox" checked={mine} onChange={(event) => setMine(event.target.checked)} />
          <span>Hanya laporan saya</span>
        </label>
        <p className="fine-print">
          {mode === "cakupan"
            ? "PDF berisi kop surat, persentase cakupan per kecamatan, peta sebaran kegiatan, rincian per desa/kelurahan, daftar wilayah yang belum tersentuh, sebaran per jenis & divisi, dan tanda tangan Kapolsek."
            : "PDF berisi kop surat, daftar kegiatan, ringkasan per jenis & divisi, rincian tiap kegiatan, dan tanda tangan Kapolsek (dari pengaturan kop LP)."}
        </p>
      </div>
    </Sheet>
  );
}

function CoveragePreview({ coverage }: { coverage: CoverageSummary | null }) {
  if (!coverage) {
    return (
      <div className="keg-coverage is-loading">
        <Loader2 size={15} className="spin" /> Menghitung cakupan...
      </div>
    );
  }
  if (coverage.source === "none" || coverage.targetCount === 0) {
    return (
      <div className="keg-coverage">
        <p className="fine-print">
          Daftar desa/kelurahan wilkum belum tersedia. Sinkronkan menu <b>Data Wilayah</b> dulu agar cakupan bisa dihitung.
        </p>
      </div>
    );
  }
  const percent = Math.round((coverage.coveredCount / coverage.targetCount) * 100);
  const uncovered = coverage.areas.filter((area) => area.count === 0);
  return (
    <div className="keg-coverage">
      <div className="keg-coverage-head">
        <b>{percent}%</b>
        <span>
          {coverage.coveredCount} dari {coverage.targetCount} desa/kelurahan tersentuh kegiatan
          {coverage.total > coverage.mapped ? ` · ${coverage.total - coverage.mapped} kegiatan belum terpetakan` : ""}
        </span>
      </div>
      {coverage.kecamatan.map((row) => (
        <div className="keg-coverage-row" key={row.name}>
          <span>Kec. {row.name}</span>
          <span className="keg-coverage-bar" aria-hidden="true">
            <i style={{ width: `${row.areas ? (row.covered / row.areas) * 100 : 0}%` }} />
          </span>
          <small>
            {row.covered}/{row.areas}
          </small>
        </div>
      ))}
      {uncovered.length ? (
        <p className="fine-print">
          <b>Belum tersentuh:</b> {uncovered.slice(0, 12).map((area) => area.name).join(", ")}
          {uncovered.length > 12 ? `, +${uncovered.length - 12} lainnya` : ""}
        </p>
      ) : (
        <p className="fine-print">Semua desa/kelurahan sudah tersentuh kegiatan pada periode ini.</p>
      )}
      <p className="fine-print">
        Kegiatan dipetakan ke desa dari titik LATLONG (bila batas wilayah tersedia) atau dari nama desa di NAMA DAERAH / LOKASI.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- admin

function AdminSheet({
  demoCount,
  onClose,
  onDemoChanged,
  onToast
}: {
  demoCount: number;
  onClose: () => void;
  onDemoChanged: (count: number) => void;
  onToast: Toast;
}) {
  const [roles, setRoles] = useState<Role[] | null>(null);
  const [editRoles, setEditRoles] = useState<Role[] | null>(null);
  const [savingRoles, setSavingRoles] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);

  useEffect(() => {
    api
      .settings()
      .then((result) => {
        setRoles(result.settings.activityReportRoles ?? ROLE_OPTIONS.map((option) => option.role));
        setEditRoles(result.settings.activityEditRoles ?? ["admin"]);
      })
      .catch(() => {
        setRoles(ROLE_OPTIONS.map((option) => option.role));
        setEditRoles(["admin"]);
      });
  }, []);

  async function toggleRole(role: Role) {
    if (!roles || role === "admin") return;
    const next = roles.includes(role) ? roles.filter((item) => item !== role) : [...roles, role];
    setRoles(next);
    setSavingRoles(true);
    try {
      await api.updateSettings({ activity_report_roles: next });
      onToast({ title: "Akses diperbarui", message: "Berlaku saat role tersebut memuat ulang aplikasi.", type: "success" });
    } catch (cause) {
      setRoles(roles);
      onToast({ title: "Gagal menyimpan akses", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setSavingRoles(false);
    }
  }

  async function toggleEditRole(role: Role) {
    if (!editRoles || role === "admin") return;
    const next = editRoles.includes(role) ? editRoles.filter((item) => item !== role) : [...editRoles, role];
    setEditRoles(next);
    setSavingRoles(true);
    try {
      await api.updateSettings({ activity_edit_roles: next });
      onToast({ title: "Hak edit diperbarui", message: "Berlaku saat laporan dimuat ulang.", type: "success" });
    } catch (cause) {
      setEditRoles(editRoles);
      onToast({ title: "Gagal menyimpan hak edit", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setSavingRoles(false);
    }
  }

  async function setDemo(enabled: boolean) {
    if (!enabled && !window.confirm("Matikan data demo? Semua laporan demo beserta fotonya akan dihapus.")) return;
    setDemoBusy(true);
    try {
      const result = await api.setActivityDemo(enabled);
      onDemoChanged(result.demoCount);
      onToast({
        title: enabled ? "Data demo dinyalakan" : "Data demo dimatikan",
        message: enabled ? `${result.demoCount} laporan contoh dibuat.` : "Laporan demo dihapus.",
        type: "success"
      });
    } catch (cause) {
      onToast({ title: "Gagal", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setDemoBusy(false);
    }
  }

  return (
    <Sheet eyebrow="KHUSUS ADMIN" title="Pengaturan Laporan Kegiatan" onClose={onClose}>
      <section className="keg-admin-block">
        <h4>
          <ShieldCheck size={15} /> Role yang bisa mengakses menu ini
        </h4>
        <p className="fine-print">Role yang tidak dipilih tidak melihat menu Kegiatan dan diblokir dari API-nya. Admin selalu bisa.</p>
        {roles === null ? (
          <Loader2 size={16} className="spin" />
        ) : (
          <div className="keg-roles">
            {ROLE_OPTIONS.map((option) => {
              const on = option.role === "admin" || roles.includes(option.role);
              return (
                <button
                  key={option.role}
                  type="button"
                  className={`keg-role ${on ? "is-on" : ""}`}
                  aria-pressed={on}
                  disabled={option.role === "admin" || savingRoles}
                  onClick={() => void toggleRole(option.role)}
                >
                  <span className="keg-role-check">{on ? "✓" : ""}</span>
                  {option.label}
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="keg-admin-block">
        <h4>
          <Pencil size={15} /> Role yang boleh mengedit semua laporan
        </h4>
        <p className="fine-print">
          Pembuat laporan selalu bisa mengedit laporannya sendiri, dan admin bisa mengedit semua. Role yang dipilih di sini juga bisa
          mengedit laporan buatan orang lain. Menghapus tetap harus disetujui admin.
        </p>
        {editRoles === null ? (
          <Loader2 size={16} className="spin" />
        ) : (
          <div className="keg-roles">
            {ROLE_OPTIONS.map((option) => {
              const on = option.role === "admin" || editRoles.includes(option.role);
              return (
                <button
                  key={option.role}
                  type="button"
                  className={`keg-role ${on ? "is-on" : ""}`}
                  aria-pressed={on}
                  disabled={option.role === "admin" || savingRoles}
                  onClick={() => void toggleEditRole(option.role)}
                >
                  <span className="keg-role-check">{on ? "✓" : ""}</span>
                  {option.label}
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="keg-admin-block">
        <h4>
          <FlaskConical size={15} /> Data demo
        </h4>
        <p className="fine-print">
          Isi menu dengan 12 laporan contoh (foto ilustrasi, bertanda DEMO) untuk latihan atau presentasi. Mematikan data demo menghapus
          semua laporan demo — laporan asli tidak tersentuh.
        </p>
        <div className="keg-demo-row">
          <span className={`keg-demo-state ${demoCount > 0 ? "is-on" : ""}`}>
            {demoCount > 0 ? `Aktif · ${demoCount} laporan demo` : "Mati"}
          </span>
          {demoCount > 0 ? (
            <button className="btn btn-ghost keg-danger" type="button" disabled={demoBusy} onClick={() => void setDemo(false)}>
              {demoBusy ? <Loader2 size={15} className="spin" /> : <Trash2 size={15} />} Matikan data demo
            </button>
          ) : (
            <button className="btn btn-primary" type="button" disabled={demoBusy} onClick={() => void setDemo(true)}>
              {demoBusy ? <Loader2 size={15} className="spin" /> : <FlaskConical size={15} />} Nyalakan data demo
            </button>
          )}
        </div>
      </section>
    </Sheet>
  );
}
