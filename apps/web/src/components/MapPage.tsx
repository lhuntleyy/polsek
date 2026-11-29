import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, CalendarRange, Crosshair, FileText, Loader2, MapPin, Megaphone, TriangleAlert } from "lucide-react";
import type { MapMode, MapStats, MapStatsBucket, Region, Ticket, TicketStatus } from "../lib/types";
import { api } from "../lib/api";
import { CATEGORY_META, PRIORITY_META, STATUS_META, shortTicket, timeAgo } from "../lib/format";
import { regionColor } from "../lib/map";
import { LeafletMap, escapeHtml } from "./LeafletMap";

type RangePreset = "today" | "7d" | "30d" | "month" | "year" | "all" | "custom";

const RANGE_PRESETS: Array<{ id: RangePreset; label: string }> = [
  { id: "today", label: "Hari ini" },
  { id: "7d", label: "7 hari" },
  { id: "30d", label: "30 hari" },
  { id: "month", label: "Bulan ini" },
  { id: "year", label: "Tahun ini" },
  { id: "all", label: "Semua" }
];

const STATUS_CHIPS: Array<{ id: "all" | "baru" | "proses" | "selesai"; label: string }> = [
  { id: "all", label: "Semua" },
  { id: "baru", label: "Menunggu" },
  { id: "proses", label: "Proses" },
  { id: "selesai", label: "Selesai" }
];

const LP_BAR_COLOR = "#FF7A45";
const PIN_PAGE_LIMIT = 5;

function matchesStatus(ticket: Ticket, filter: string): boolean {
  if (filter === "all") return true;
  if (filter === "proses") return ["diterima", "otw", "ditkp", "ditunda"].includes(ticket.status);
  return ticket.status === filter;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Rentang tanggal lokal → ISO untuk API. */
function resolveRange(preset: RangePreset, customFrom: string, customTo: string): { from?: string; to?: string } {
  const now = new Date();
  const today = startOfDay(now);
  switch (preset) {
    case "today":
      return { from: today.toISOString() };
    case "7d":
      return { from: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6).toISOString() };
    case "30d":
      return { from: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29).toISOString() };
    case "month":
      return { from: new Date(today.getFullYear(), today.getMonth(), 1).toISOString() };
    case "year":
      return { from: new Date(today.getFullYear(), 0, 1).toISOString() };
    case "custom":
      return {
        from: customFrom ? new Date(`${customFrom}T00:00:00`).toISOString() : undefined,
        to: customTo ? new Date(`${customTo}T23:59:59.999`).toISOString() : undefined
      };
    default:
      return {};
  }
}

const DATE_FORMAT = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" });

function rangeLabel(range: { from?: string; to?: string }): string {
  if (!range.from && !range.to) return "Semua waktu";
  const from = range.from ? DATE_FORMAT.format(new Date(range.from)) : "awal";
  const to = range.to ? DATE_FORMAT.format(new Date(range.to)) : "sekarang";
  return from === to ? from : `${from} – ${to}`;
}

function typeColor(mode: MapMode, key: string): string {
  return mode === "aduan" ? CATEGORY_META[key]?.color ?? "#8A9BAA" : LP_BAR_COLOR;
}

/** Isi mini window saat wilayah di peta diklik. */
function regionPopupHtml(
  mode: MapMode,
  region: Region,
  bucket: MapStatsBucket | undefined,
  period: string
): string {
  const head = `<header><b>${escapeHtml(region.name)}</b><span>${escapeHtml(period)}</span></header>`;
  if (!bucket || bucket.total === 0) {
    return `<div class="rp">${head}<p class="rp-empty">Belum ada ${
      mode === "aduan" ? "aduan" : "LP"
    } di wilayah ini pada periode ini.</p></div>`;
  }
  if (mode === "lp") {
    const max = Math.max(...bucket.types.map((type) => type.count), 1);
    const rows = bucket.types
      .map(
        (type) => `<li><span class="rp-name">${escapeHtml(type.label)}</span>
          <span class="rp-track"><i style="width:${Math.round((type.count / max) * 100)}%;background:${LP_BAR_COLOR}"></i></span>
          <b>${type.count}</b></li>`
      )
      .join("");
    return `<div class="rp">${head}
      <div class="rp-kpis is-single"><div><span>Total LP</span><b>${bucket.total}</b></div></div>
      <div class="rp-caption">Jenis kejahatan</div><ul class="rp-bars">${rows}</ul></div>`;
  }
  const rows = bucket.types
    .map(
      (type) => `<tr><td><i class="rp-dot" style="--c:${typeColor("aduan", type.key)}"></i>${escapeHtml(
        CATEGORY_META[type.key]?.short ?? type.label
      )}</td><td>${type.count}</td><td class="is-done">${type.selesai}</td><td class="is-proc">${
        type.proses + type.baru
      }</td></tr>`
    )
    .join("");
  const rejected = bucket.ditolak > 0 ? `<small class="rp-note">${bucket.ditolak} aduan ditolak/dibatalkan</small>` : "";
  return `<div class="rp">${head}
    <div class="rp-kpis">
      <div><span>Total</span><b>${bucket.total}</b></div>
      <div class="is-done"><span>Selesai</span><b>${bucket.selesai}</b></div>
      <div class="is-proc"><span>Dalam proses</span><b>${bucket.proses + bucket.baru}</b></div>
    </div>
    ${bucket.baru > 0 ? `<small class="rp-note">${bucket.baru} di antaranya masih menunggu ACC piket</small>` : ""}
    <table class="rp-table"><thead><tr><th>Jenis aduan</th><th>Total</th><th>Selesai</th><th>Proses</th></tr></thead>
    <tbody>${rows}</tbody></table>${rejected}</div>`;
}

async function fetchPins(range: { from?: string; to?: string }): Promise<Ticket[]> {
  const items: Ticket[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < PIN_PAGE_LIMIT; page += 1) {
    const result = await api.tickets({ ...range, limit: 100, cursor });
    items.push(...result.items);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return items;
}

interface MapPageProps {
  /** Tiket live dari App: dipakai sebagai pemicu muat ulang saat ada perubahan. */
  tickets: Ticket[];
  regions: Region[];
  selectedId: string | null;
  canViewLp: boolean;
  onSelect: (id: string) => void;
  onOpenTicket: (id: string) => void;
}

export function MapPage({ tickets, regions, selectedId, canViewLp, onSelect, onOpenTicket }: MapPageProps) {
  const [mode, setMode] = useState<MapMode>("aduan");
  const [preset, setPreset] = useState<RangePreset>("30d");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [status, setStatus] = useState<(typeof STATUS_CHIPS)[number]["id"]>("all");
  const [category, setCategory] = useState<string | null>(null);
  const [regionId, setRegionId] = useState<string | null>(null);
  const [focusRegion, setFocusRegion] = useState<{ id: string; nonce: number } | null>(null);
  const [stats, setStats] = useState<MapStats | null>(null);
  const [pins, setPins] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const range = useMemo(() => resolveRange(preset, customFrom, customTo), [preset, customFrom, customTo]);
  const period = rangeLabel(range);

  const load = useCallback(
    async (quiet = false) => {
      const id = ++requestId.current;
      if (!quiet) setLoading(true);
      try {
        const [nextStats, nextPins] = await Promise.all([
          api.mapStats(mode, range),
          mode === "aduan" ? fetchPins(range) : Promise.resolve([] as Ticket[])
        ]);
        if (id !== requestId.current) return;
        setStats(nextStats);
        setPins(nextPins);
        setError(null);
      } catch (cause) {
        if (id !== requestId.current) return;
        setError(cause instanceof Error ? cause.message : "Gagal memuat data peta.");
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [mode, range]
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Aduan baru / perubahan status dari SSE → muat ulang diam-diam.
  const liveSignature = useMemo(() => tickets.map((ticket) => `${ticket.id}:${ticket.status}`).join(","), [tickets]);
  const lastSignature = useRef(liveSignature);
  useEffect(() => {
    if (lastSignature.current === liveSignature) return;
    lastSignature.current = liveSignature;
    if (mode !== "aduan") return;
    const timer = window.setTimeout(() => void load(true), 1200);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveSignature]);

  function switchMode(next: MapMode) {
    if (next === mode) return;
    setMode(next);
    setCategory(null);
    setStats(null);
    setPins([]);
  }

  const regionStats = useMemo(() => {
    const map = new Map<string, MapStatsBucket>();
    for (const region of stats?.regions ?? []) map.set(region.regionId, region);
    return map;
  }, [stats]);
  const regionMax = Math.max(1, ...[...regionStats.values()].map((bucket) => bucket.total));

  const visiblePins = useMemo(
    () =>
      pins.filter(
        (ticket) =>
          matchesStatus(ticket, status) &&
          (category === null || ticket.category === category) &&
          (regionId === null || ticket.regionId === regionId)
      ),
    [pins, status, category, regionId]
  );

  const unit = mode === "aduan" ? "aduan" : "LP";
  const regionKey = `${mode}|${period}|${(stats?.regions ?? []).map((region) => `${region.regionId}:${region.total}`).join(",")}`;
  const regionInfo = useCallback(
    (region: Region) => {
      const total = regionStats.get(region.id)?.total ?? 0;
      return { subtitle: `${total} ${unit}`, intensity: total / regionMax };
    },
    [regionStats, regionMax, unit]
  );
  const regionPopup = useCallback(
    (region: Region) => regionPopupHtml(mode, region, regionStats.get(region.id), period),
    [mode, regionStats, period]
  );

  const types = stats?.types ?? [];
  const typeMax = Math.max(1, ...types.map((type) => type.count));
  const selected = mode === "aduan" ? pins.find((ticket) => ticket.id === selectedId) ?? null : null;
  const topType = types[0];

  function pickRegion(id: string) {
    setFocusRegion({ id, nonce: Date.now() });
    if (mode === "aduan") setRegionId((current) => (current === id ? null : id));
  }

  return (
    <section className="map-page">
      <aside className="panel map-side">
        <header className="panel-head">
          <div>
            <div className="eyebrow">PETA WILKUM</div>
            <h2>
              {mode === "aduan" ? "Sebaran Aduan" : "Sebaran LP"}{" "}
              <span className="count-badge">{stats?.total ?? 0}</span>
            </h2>
          </div>
          <Crosshair size={16} className="muted" />
        </header>

        <div className="map-side-scroll">
          {canViewLp ? (
            <div className="map-mode" role="tablist" aria-label="Jenis peta">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "aduan"}
                className={mode === "aduan" ? "is-active" : ""}
                onClick={() => switchMode("aduan")}
              >
                <Megaphone size={14} /> Peta Aduan
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "lp"}
                className={mode === "lp" ? "is-active" : ""}
                onClick={() => switchMode("lp")}
              >
                <FileText size={14} /> Peta LP
              </button>
            </div>
          ) : null}

          <div className="filter-group">
            <label>
              <CalendarRange size={11} /> Periode
            </label>
            <div className="chip-wrap">
              {RANGE_PRESETS.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  className={`mini-chip ${preset === chip.id ? "is-active" : ""}`}
                  onClick={() => setPreset(chip.id)}
                >
                  {chip.label}
                </button>
              ))}
              <button
                type="button"
                className={`mini-chip ${preset === "custom" ? "is-active" : ""}`}
                onClick={() => setPreset("custom")}
              >
                Pilih tanggal
              </button>
            </div>
            {preset === "custom" ? (
              <div className="map-dates">
                <label>
                  <span>Dari</span>
                  <input
                    type="date"
                    value={customFrom}
                    max={customTo || undefined}
                    onChange={(event) => setCustomFrom(event.target.value)}
                  />
                </label>
                <label>
                  <span>Sampai</span>
                  <input
                    type="date"
                    value={customTo}
                    min={customFrom || undefined}
                    onChange={(event) => setCustomTo(event.target.value)}
                  />
                </label>
              </div>
            ) : null}
            <small className="map-period">{period}</small>
          </div>

          {error ? (
            <div className="map-side-note is-error">
              <TriangleAlert className="icon" />
              <span>{error}</span>
            </div>
          ) : null}

          {mode === "aduan" ? (
            <div className="map-side-stats is-four">
              <div>
                <span>Total</span>
                <b>{stats?.total ?? 0}</b>
              </div>
              <div className="is-done">
                <span>Selesai</span>
                <b>{stats?.selesai ?? 0}</b>
              </div>
              <div className="is-proc">
                <span>Proses</span>
                <b>{(stats?.proses ?? 0) + (stats?.baru ?? 0)}</b>
              </div>
            </div>
          ) : (
            <div className="map-side-stats is-four">
              <div>
                <span>Total LP</span>
                <b>{stats?.total ?? 0}</b>
              </div>
              <div className="is-wide">
                <span>Terbanyak</span>
                <b title={topType?.label}>{topType ? topType.label : "-"}</b>
              </div>
            </div>
          )}

          <div className="filter-group">
            <label>
              <BarChart3 size={11} /> {mode === "aduan" ? "Jenis aduan" : "Jenis laporan (kejahatan)"}
            </label>
            <div className="map-bars">
              {loading && !stats ? (
                <small className="muted">Memuat...</small>
              ) : types.length === 0 ? (
                <small className="muted">Belum ada {unit} pada periode ini.</small>
              ) : (
                types.map((type) => {
                  const active = category === type.key;
                  const content = (
                    <>
                      <span className="case-name" title={type.label}>
                        {mode === "aduan" ? CATEGORY_META[type.key]?.short ?? type.label : type.label}
                      </span>
                      <span className="case-track">
                        <span
                          className="case-fill"
                          style={{
                            width: `${Math.max(4, Math.round((type.count / typeMax) * 100))}%`,
                            background: typeColor(mode, type.key)
                          }}
                        />
                      </span>
                      <b className="case-value">{type.count}</b>
                      {mode === "aduan" ? (
                        <small className="map-bar-sub">
                          {type.selesai} selesai · {type.proses + type.baru} proses
                        </small>
                      ) : null}
                    </>
                  );
                  return mode === "aduan" ? (
                    <button
                      key={type.key}
                      type="button"
                      className={`case-row map-bar ${active ? "is-active" : ""}`}
                      aria-pressed={active}
                      title="Klik untuk hanya menampilkan pin jenis ini"
                      onClick={() => setCategory(active ? null : type.key)}
                    >
                      {content}
                    </button>
                  ) : (
                    <div key={type.key} className="case-row map-bar">
                      {content}
                    </div>
                  );
                })
              )}
            </div>
            {stats && stats.unmapped > 0 ? (
              <small className="map-period">
                {stats.unmapped} {unit} tanpa kelurahan/desa (tidak tampil di peta)
              </small>
            ) : null}
          </div>

          {mode === "aduan" ? (
            <div className="filter-group">
              <label>Status pin</label>
              <div className="chip-wrap">
                {STATUS_CHIPS.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    className={`mini-chip ${status === chip.id ? "is-active" : ""}`}
                    onClick={() => setStatus(chip.id)}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {selected ? (
            <div className="map-selected">
              <div className="map-selected-head">
                <span className="mono">{shortTicket(selected.ticketNo)}</span>
                <span
                  className="status-chip"
                  style={{ ["--c" as string]: STATUS_META[selected.status as TicketStatus].color }}
                >
                  <i className="dot" />
                  {STATUS_META[selected.status as TicketStatus].label}
                </span>
              </div>
              <b>{selected.title}</b>
              <span className="map-selected-meta">
                {selected.categoryLabel} · {selected.region ?? "Wilayah belum jelas"} · {timeAgo(selected.createdAt)}
              </span>
              <div className="map-selected-actions">
                <button className="btn btn-primary" type="button" onClick={() => onOpenTicket(selected.id)}>
                  Buka detail
                </button>
                <span className="mono" style={{ color: PRIORITY_META[selected.priority].color }}>
                  {selected.priority}
                </span>
              </div>
            </div>
          ) : (
            <div className="map-side-note">
              <MapPin className="icon" />
              <span>
                Klik <b>wilayah</b> di peta untuk melihat rincian jenis {unit}
                {mode === "aduan" ? ", yang selesai & yang masih proses" : ""}.
                {mode === "aduan" ? " Klik pin untuk ringkasan aduan." : " LP dipetakan per kelurahan/desa TKP."}
              </span>
            </div>
          )}

          <div className="filter-group" style={{ marginTop: 16 }}>
            <label>Wilayah hukum</label>
            <div className="hotspot-list">
              {regions.map((region, index) => {
                const bucket = regionStats.get(region.id);
                const active = mode === "aduan" && regionId === region.id;
                return (
                  <button
                    key={region.id}
                    type="button"
                    className={`hotspot-row ${active ? "is-active" : ""}`}
                    onClick={() => pickRegion(region.id)}
                    aria-pressed={active}
                  >
                    <span className="region-dot" style={{ ["--c" as string]: regionColor(index) }} aria-hidden="true" />
                    <span className="hotspot-main">
                      <b>{region.name}</b>
                      <span>
                        {mode === "aduan"
                          ? `${bucket?.selesai ?? 0} selesai · ${(bucket?.proses ?? 0) + (bucket?.baru ?? 0)} proses`
                          : bucket?.types[0]
                            ? `terbanyak: ${bucket.types[0].label}`
                            : "belum ada LP"}
                      </span>
                    </span>
                    <span className="hotspot-count">{bucket?.total ?? 0}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {regions.length === 0 ? (
            <div className="map-side-note">
              <TriangleAlert className="icon" />
              <span>Polygon wilayah belum tersedia. Pin tetap tampil berdasarkan koordinat tiket.</span>
            </div>
          ) : null}
        </div>
      </aside>

      <div className="panel map-full-panel">
        <div className="map-head">
          <div className="map-title">
            <span className="live-dot" />
            <b>{mode === "aduan" ? "Peta Aduan" : "Peta LP"}</b>
            <span className="mono">
              {mode === "aduan" ? `${visiblePins.length} pin` : `${stats?.total ?? 0} LP`} · {period}
            </span>
            {loading ? <Loader2 size={13} className="spin muted" /> : null}
          </div>
          <div className="map-layers">
            {category || regionId ? (
              <button
                type="button"
                className="layer-chip"
                onClick={() => {
                  setCategory(null);
                  setRegionId(null);
                }}
              >
                Reset filter ✕
              </button>
            ) : null}
            <span className="layer-chip is-active">OpenStreetMap</span>
          </div>
        </div>

        <LeafletMap
          tickets={mode === "aduan" ? visiblePins : []}
          regions={regions}
          selectedId={selectedId}
          onSelect={onSelect}
          className="map-page-leaflet"
          regionInfo={regionInfo}
          regionPopup={regionPopup}
          regionKey={regionKey}
          focusRegion={focusRegion}
        />

        <div className="map-legend">
          {mode === "aduan" ? (
            <>
              <span><i className="legend-dot" style={{ ["--c" as string]: STATUS_META.baru.color }} />Baru</span>
              <span><i className="legend-dot" style={{ ["--c" as string]: STATUS_META.diterima.color }} />Diterima</span>
              <span><i className="legend-dot" style={{ ["--c" as string]: STATUS_META.otw.color }} />OTW</span>
              <span><i className="legend-dot" style={{ ["--c" as string]: STATUS_META.ditkp.color }} />Di TKP</span>
              <span><i className="legend-dot" style={{ ["--c" as string]: STATUS_META.selesai.color }} />Selesai</span>
              <span><i className="legend-ring" />P1</span>
            </>
          ) : (
            <span className="map-legend-scale">
              Warna wilayah makin pekat = makin banyak LP <i aria-hidden="true" />
            </span>
          )}
        </div>
        <div className="map-foot">
          <span className="pulse-dot" /> Live
          <span className="dot-sep">·</span>
          <span>{regions.length} wilayah</span>
          <span className="map-disclaimer">
            <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
              © OpenStreetMap
            </a>{" "}
            · tile terang
          </span>
        </div>
      </div>
    </section>
  );
}
