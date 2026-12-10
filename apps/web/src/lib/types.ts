export type Role = "admin" | "kapolsek" | "pawas" | "piket" | "urc" | "bhabin";

export type TicketStatus =
  | "baru"
  | "diterima"
  | "otw"
  | "ditkp"
  | "selesai"
  | "ditunda"
  | "ditolak"
  | "dibatalkan";

export type Priority = "P1" | "P2" | "P3" | "P4";

export interface User {
  id: string;
  username: string | null;
  name: string;
  role: Role;
  /** Jenis user dinamis (default = role). */
  userTypeId?: string;
  userTypeName?: string | null;
  unitId: string;
  regionId: string | null;
  totpEnabled: boolean;
  /** Password awal/reset dari admin; wajib diganti sebelum memakai aplikasi. */
  mustChangePassword?: boolean;
}

export interface Unit {
  name: string;
  code: string;
  address?: string;
  timezone: string;
}

export interface Reporter {
  name: string;
  phoneMasked: string;
  reportCount: number;
  validCount: number;
  verified: boolean;
}

export interface Ticket {
  id: string;
  ticketNo: string;
  title: string;
  category: string;
  categoryLabel: string;
  priority: Priority;
  status: TicketStatus;
  description: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  regionId: string | null;
  region: string | null;
  locationStatus: string | null;
  source: string;
  assignedTo: string | null;
  assignee: string | null;
  ackAt: string | null;
  otwAt: string | null;
  arriveAt: string | null;
  closedAt: string | null;
  closeNote: string | null;
  rejectReason: string | null;
  internalNote: string | null;
  escalatedPawasAt: string | null;
  escalatedKapolsekAt: string | null;
  duplicateOf: string | null;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  reporter: Reporter;
}

export interface TicketEvent {
  id: string;
  ticketId: string;
  actorType: string;
  actorId: string | null;
  fromStatus: string | null;
  toStatus: string | null;
  note: string | null;
  createdAt: string;
}

export interface TicketMedia {
  id: string;
  kind: "image" | "video" | "audio";
  mime: string;
  size: number;
  sha256: string;
  width: number | null;
  height: number | null;
  durationS: number | null;
  exifGps: { lat: number; lng: number } | null;
  caption: string | null;
  createdAt: string;
  url: string;
  thumbUrl: string | null;
}

export interface TicketDetail {
  ticket: Ticket;
  events: TicketEvent[];
  media?: TicketMedia[];
}

export interface PublicConfig {
  unit: Unit;
  version: string;
  env?: string;
  demoEnabled?: boolean;
  features: { whatsapp: boolean; map: boolean };
}

export interface Officer {
  id: string;
  username?: string;
  name: string;
  rank: string | null;
  role: Role;
  userTypeId?: string;
  userTypeName?: string | null;
  regionId: string | null;
  waJid: string | null;
  active: boolean;
}

/** Jenis user dinamis: nama bebas + hak akses dasar (salah satu role bawaan). */
export interface UserType {
  id: string;
  name: string;
  baseRole: Role;
  isSystem: boolean;
  officerCount: number;
}

export interface UnitSettings {
  unitName: string;
  unitCode: string;
  unitAddress: string;
  unitTimezone: string;
  waNumber: string;
  waOwner: string;
  waGroupUrcJid: string;
  dpoName: string;
  retentionDays: number;
  slaP1AckSeconds: number;
  slaP1OtwSeconds: number;
  escalationPawasSeconds: number;
  escalationKapolsekSeconds: number;
  alarmSoundRequired: boolean;
  piiMasking: boolean;
  /** Deteksi spam laporan darurat + blokir otomatis. */
  emergencySpamGuard: boolean;
  /** Lama blokir otomatis (hari); 0 = sampai dibuka admin. */
  emergencySpamBlockDays: number;
  /** Role yang boleh melihat nomor telepon pelapor (admin selalu boleh). */
  phoneViewRoles: Role[];
  /** Darurat langsung diteruskan ke grup tanpa ACC piket. */
  emergencyAutoForward?: boolean;
  deletionKapolsekApprove?: boolean;
  /** Mode aduan langsung: bot tidak tanya-jawab, operator membalas lewat sistem. */
  operatorMode?: boolean;
  /** Balasan otomatis "aduan diterima" di mode aduan langsung. */
  operatorAutoAck?: boolean;
  /** Role yang boleh membuka menu Laporan Kegiatan. */
  activityReportRoles?: Role[];
  activityEditRoles?: Role[];
  /** Menu yang disembunyikan admin per role. */
  /** Kunci = ID jenis user (jenis bawaan memakai ID role). */
  menuHidden: Partial<Record<string, MenuId[]>>;
}

/** Menu navigasi dashboard. */
export type MenuId =
  | "live"
  | "reports"
  | "lp"
  | "kegiatan"
  | "map"
  | "wilayah"
  | "analytics"
  | "data"
  | "handover"
  | "system"
  | "guide";

export interface SystemStatus {
  version: string;
  env: string;
  uptimeSeconds: number;
  db: { sizeBytes: number | null; wal: boolean };
  gateway: { number: string | null; owner: string | null; status: string };
  gatewayState?: WaGateway;
  outbox: Record<string, number>;
  demo: { regions: number; tickets: number; enabled: boolean };
  retentionDays: number;
  dpoName: string;
}

export interface WaGateway {
  status: "disconnected" | "connecting" | "qr" | "connected";
  qr: string | null;
  qrExpiresAt: string | null;
  phone: string | null;
  lastSeenAt: string | null;
  botSeenAt: string | null;
  botOnline: boolean;
  error: string | null;
  updatedAt: string | null;
  pendingCommand: "connect" | "disconnect" | "logout" | "restart" | null;
  pendingCommandId: string | null;
}

export interface Region {
  id: string;
  name: string;
  level: string;
  parentId: string | null;
  geojson: unknown;
  center: { lat: number; lng: number };
  active: boolean;
  isDemo: boolean;
  version: number;
  ticketCount: number;
}

export interface DuplicateTicket {
  id: string;
  ticketNo: string;
  title: string;
  status: TicketStatus;
  priority: Priority;
  category: string;
  lat: number | null;
  lng: number | null;
  regionId: string | null;
  region: string | null;
  createdAt: string;
  reporterName: string;
  distanceM: number | null;
  minutesAgo: number;
}

export interface HandoverTicket {
  id: string;
  ticketNo: string;
  title: string;
  category: string;
  categoryLabel: string;
  priority: Priority;
  status: TicketStatus;
  region: string | null;
  assignee: string | null;
  reporterName: string;
  createdAt: string;
  ackAt: string | null;
  otwAt: string | null;
  internalNote: string | null;
  ageMinutes: number;
}

export interface HandoverRecord {
  id: string;
  shift: string;
  shiftLabel: string;
  officerName: string | null;
  incomingName: string | null;
  signedByName: string | null;
  startedAt: string;
  endedAt: string | null;
  signedAt: string | null;
  notes: string | null;
  checklist: Record<string, boolean>;
}

export interface HandoverSummary {
  generatedAt: string;
  tickets: HandoverTicket[];
  counts: {
    active: number;
    p1: number;
    unassigned: number;
    waitingAck: number;
    waitingOtw: number;
    delayed: number;
    noName: number;
    failedMedia: number;
  };
  checks: {
    p1Acknowledged: boolean;
    delayedReasons: boolean;
    namesComplete: boolean;
    mediaChecked: boolean;
    queueReviewed: boolean;
  };
  lastHandover: HandoverRecord | null;
  history: HandoverRecord[];
}

export interface HandoverPayload {
  shift: "pagi" | "siang" | "malam";
  incomingName: string;
  notes: string;
  signedByName: string;
  checklist: Record<string, boolean>;
}

export interface AuditEntry {
  id: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  meta: unknown;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
  actorId: string | null;
  actorName: string | null;
}

export interface ManualTicketPayload {
  reporterName: string;
  reporterPhone: string;
  category: string;
  priority?: Priority;
  title: string;
  description?: string;
  address?: string;
  lat?: number;
  lng?: number;
  accuracyM?: number;
  regionId?: string;
  source: string;
  reporterConsent: true;
}

export interface AnalyticsLocationRank {
  id: string | null;
  name: string;
  count: number;
  p1: number;
  processing: number;
  closed: number;
  topCategory: { category: string; label: string; count: number } | null;
  categories: Array<{ category: string; label: string; count: number }>;
  lastAt: string;
}

export interface AnalyticsSummary {
  period: { from: string | null; to: string | null };
  total: number;
  active: number;
  /** Belum diterima piket. */
  waiting?: number;
  /** Sudah diterima dan sedang ditangani (diterima/otw/ditkp/ditunda). */
  processing?: number;
  handled?: number;
  topLocations?: AnalyticsLocationRank[];
  closed: number;
  rejected?: number;
  falseReports: number;
  p1Active: number;
  byStatus: Record<string, number>;
  byCategory: Record<string, number>;
  byPriority: Record<string, number>;
  byRegion: Array<{ id: string; name: string; count: number }>;
  daily: Array<{ date: string; total: number; p1: number; closed: number }>;
  heatmap: { days: string[]; hours: number[]; values: number[][] };
  hotspots: Array<{
    lat: number;
    lng: number;
    category: string;
    region: string | null;
    count: number;
    lastAt: string;
  }>;
  targets: { ackSeconds: number; otwSeconds: number };
  sla: {
    p1Total: number;
    p1AckTotal: number;
    p1AckWithinTarget: number;
    p1OtwTotal: number;
    p1OtwWithinTarget: number;
  };
  response: {
    avgAckSeconds: number | null;
    medianAckSeconds: number | null;
    p90AckSeconds: number | null;
    avgOtwSeconds: number | null;
    medianOtwSeconds: number | null;
    p90OtwSeconds: number | null;
    avgCloseSeconds: number | null;
    medianCloseSeconds: number | null;
    p90CloseSeconds: number | null;
  };
}

export interface WaGroup {
  id: string;
  unitId: string;
  name: string;
  jid: string;
  purpose: string;
  active: boolean;
  /** Jenis aduan yang diteruskan ke grup ini; ["*"] = semua jenis. */
  categories: string[];
  createdAt: string;
}

export interface ReporterRecord {
  id: string;
  name: string;
  phoneMasked: string;
  reportCount: number;
  validCount: number;
  falseCount: number;
  blockedAt: string | null;
  blockedReason: string | null;
  /** Blokir otomatis berakhir di waktu ini; null = permanen. */
  blockedUntil?: string | null;
  createdAt: string;
}

export interface PushKeyResponse {
  publicKey: string | null;
  configured: boolean;
}

export interface DigestResult {
  ok: boolean;
  queued: number;
  date: string;
  skipped?: "outside_window" | "already_sent" | "no_recipient";
}

export type MapMode = "aduan" | "lp";

export interface MapTypeCount {
  key: string;
  label: string;
  count: number;
  selesai: number;
  proses: number;
  baru: number;
}

export interface MapStatsBucket {
  total: number;
  selesai: number;
  proses: number;
  baru: number;
  ditolak: number;
  types: MapTypeCount[];
}

export interface MapStats extends MapStatsBucket {
  mode: MapMode;
  from: string | null;
  to: string | null;
  unmapped: number;
  regions: Array<MapStatsBucket & { regionId: string }>;
}

export interface SchoolCount {
  negeri: number;
  swasta: number;
}

export interface WilayahFasilitas {
  sekolah: Partial<Record<"tk" | "sd" | "smp" | "sma" | "smk" | "universitas", SchoolCount>>;
  ibadah: Partial<Record<"masjid" | "gereja" | "vihara" | "pura" | "klenteng" | "lainnya", number>>;
}

export interface WilayahSummary {
  id: string;
  key: string;
  name: string;
  jenis: "desa" | "kelurahan";
  kecamatan: string;
  sourceName: string;
  luas: string | null;
  rt: number | null;
  rw: number | null;
  kk: number | null;
  laki: number | null;
  perempuan: number | null;
  total: number | null;
  lansia: number | null;
  balita: number | null;
  ibuHamil: number | null;
  fasilitas: WilayahFasilitas;
  counts: { toga: number; sekolah: number; ibadah: number };
  warnings: string[];
  regionId: string | null;
  regionName: string | null;
  syncedAt: string;
}

export type SchoolLevel = "TK" | "SD" | "SMP" | "SMA" | "SMK" | "PT" | "Lainnya";
export type WorshipKind = "masjid" | "musholla" | "gereja" | "vihara" | "pura" | "klenteng" | "lainnya";

export interface WilayahContacts {
  toga: Array<{ nama: string; hp: string | null; alamat: string | null }>;
  sekolah: Array<{ tingkat: SchoolLevel; nama: string; alamat: string | null; kepala: string | null; hp: string | null }>;
  ibadah: Array<{ jenis: WorshipKind; nama: string; alamat: string | null; pengurus: string | null; hp: string | null }>;
}

export interface WilayahDetail extends WilayahSummary {
  contacts: WilayahContacts;
}

export interface WilayahSyncState {
  status: "never" | "running" | "ok" | "error";
  lastAttemptAt: string | null;
  lastSyncAt: string | null;
  lastError: string | null;
  durationMs: number | null;
  summary: {
    desa: number;
    toga: number;
    sekolah: number;
    ibadah: number;
    warnings: number;
    unmatched: string[];
  } | null;
}

export interface WilayahSource {
  configured: boolean;
  sheet: string;
  autoSync: boolean;
  url?: string;
}

export interface ActivityPhoto {
  id: string;
  width: number | null;
  height: number | null;
  url: string;
  thumbUrl: string;
}

export interface ActivityReport {
  id: string;
  kegiatan: string;
  lokasi: string;
  /** YYYY-MM-DD */
  tanggal: string;
  /** HH:MM */
  jamMulai: string | null;
  jamSelesai: string | null;
  lat: number | null;
  lng: number | null;
  namaDaerah: string | null;
  linkMaps: string | null;
  /** Gambar peta jalan (server) bila koordinat terisi. */
  mapUrl: string | null;
  /** Personel pelaksana tugas (teks bebas). */
  personel: string[];
  /** Jenis kegiatan & divisi/unit (boleh lebih dari satu, urut sesuai pilihan). */
  jenisIds: string[];
  jenisNames: string[];
  divisiIds: string[];
  divisiNames: string[];
  /** Nama digabung "A, B" (null bila kosong). */
  jenisName: string | null;
  divisiName: string | null;
  /** Permintaan hapus yang menunggu persetujuan (null bila tidak ada). */
  deletionPending: PendingDeletion | null;
  detail: string;
  isDemo: boolean;
  createdBy: string | null;
  creatorName: string | null;
  creatorRank: string | null;
  createdAt: string;
  updatedAt: string;
  canEdit: boolean;
  photos: ActivityPhoto[];
}

export interface ActivityInput {
  kegiatan: string;
  lokasi: string;
  tanggal: string;
  jamMulai: string | null;
  jamSelesai: string | null;
  lat: number | null;
  lng: number | null;
  namaDaerah: string | null;
  linkMaps: string | null;
  personel: string[];
  jenisIds: string[];
  divisiIds: string[];
  detail: string;
  photoIds: string[];
}

export interface PendingDeletion {
  id: string;
  requestedBy: string | null;
  requestedAt: string;
  reason: string | null;
}

export type ActivityOptionKind = "jenis" | "divisi";

export interface ActivityOption {
  id: string;
  kind: ActivityOptionKind;
  name: string;
  sortOrder: number;
  active: boolean;
  /** Jumlah laporan yang memakai pilihan ini. */
  used: number;
}

export type DeletionStatus = "pending" | "approved" | "rejected" | "cancelled" | "failed";

export interface DeletionRequest {
  id: string;
  entity: string;
  entityLabel: string;
  entityId: string;
  label: string;
  reason: string | null;
  status: DeletionStatus;
  requestedBy: string | null;
  requesterName: string | null;
  requestedAt: string;
  deciderName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
}

/** Respons endpoint DELETE: langsung terhapus, atau menunggu persetujuan. */
export interface DeleteResult {
  ok: boolean;
  pending?: boolean;
  requestId?: string;
  message?: string;
}

export interface CoverageSummary {
  total: number;
  mapped: number;
  located: number;
  targetCount: number;
  coveredCount: number;
  source: "wilayah" | "regions" | "none";
  kecamatan: Array<{ name: string; areas: number; covered: number; count: number }>;
  areas: Array<{ key: string; name: string; jenis: string; kecamatan: string; count: number; last: string | null }>;
}

export interface TicketMessage {
  id: string;
  direction: "in" | "out";
  kind: "text" | "media" | "location" | "auto";
  body: string;
  mediaCount: number;
  officerName: string | null;
  /** pending | sending | sent | failed (pesan keluar) */
  delivery: string | null;
  deliveryError: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface ReplyTemplate {
  id: string;
  title: string;
  body: string;
}
