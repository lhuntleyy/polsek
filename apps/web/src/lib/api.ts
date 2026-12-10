import type {
  CrimeType,
  Letterhead,
  LpModel,
  PoliceReportData,
  PoliceReportSummary,
  ReportData,
  ReportKind
} from "./lp";
import type {
  AnalyticsSummary,
  AuditEntry,
  DigestResult,
  DuplicateTicket,
  HandoverPayload,
  HandoverSummary,
  MapMode,
  MapStats,
  ActivityInput,
  ActivityOption,
  ActivityOptionKind,
  CoverageSummary,
  DeleteResult,
  DeletionRequest,
  Role,
  UserType,
  ReplyTemplate,
  TicketMessage,
  ActivityPhoto,
  ActivityReport,
  WilayahDetail,
  WilayahSource,
  WilayahSummary,
  WilayahSyncState,
  ManualTicketPayload,
  MenuId,
  Priority,
  PublicConfig,
  Region,
  ReporterRecord,
  SystemStatus,
  Ticket,
  TicketDetail,
  TicketStatus,
  UnitSettings,
  User,
  WaGateway,
  WaGroup
} from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers ?? {})
    }
  });

  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text) as unknown;
    } catch {
      if (!response.ok) {
        throw new ApiError(
          response.status,
          "bad_gateway",
          `Server mengembalikan respons tidak valid (${response.status})`
        );
      }
      throw new ApiError(response.status, "invalid_json", "Respons server bukan JSON valid");
    }
  }

  if (!response.ok) {
    const error = (data as { error?: { code?: string; message?: string } } | null)?.error;
    throw new ApiError(
      response.status,
      error?.code ?? "request_failed",
      error?.message ?? `Permintaan gagal (${response.status})`
    );
  }

  return data as T;
}

export interface TicketFilters {
  status?: TicketStatus;
  priority?: Priority;
  regionId?: string;
  category?: string;
  from?: string;
  to?: string;
  q?: string;
  limit?: number;
  cursor?: string;
}

function queryString(filters: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const result = params.toString();
  return result ? `?${result}` : "";
}

export const api = {
  publicConfig: () => request<PublicConfig>("/api/public/config"),

  login: (username: string, password: string, totp?: string) =>
    request<{
      user: User;
      unit: PublicConfig["unit"];
      hiddenMenus?: MenuId[];
      canViewPhone?: boolean;
      expiresAt: string;
    }>(
      "/api/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username, password, totp: totp || undefined })
      }
    ),

  me: () => request<{ user: User; hiddenMenus?: MenuId[]; canViewPhone?: boolean }>("/api/me"),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>("/api/auth/password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword })
    }),

  resetOfficerPassword: (id: string, newPassword: string) =>
    request<{ ok: boolean }>(`/api/officers/${encodeURIComponent(id)}/reset-password`, {
      method: "POST",
      body: JSON.stringify({ newPassword })
    }),

  resetOfficerTotp: (id: string) =>
    request<{ ok: boolean }>(`/api/officers/${encodeURIComponent(id)}/reset-totp`, {
      method: "POST",
      body: JSON.stringify({})
    }),

  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),

  tickets: (filters: TicketFilters = {}) =>
    request<{ items: Ticket[]; nextCursor: string | null }>(
      `/api/tickets${queryString({
        status: filters.status,
        priority: filters.priority,
        regionId: filters.regionId,
        category: filters.category,
        from: filters.from,
        to: filters.to,
        q: filters.q,
        limit: filters.limit ?? 50,
        cursor: filters.cursor
      })}`
    ),

  ticket: (id: string) => request<TicketDetail>(`/api/tickets/${encodeURIComponent(id)}`),

  /** Tombol eskalasi: tanya pelapor & petugas penanggap apakah aduan sudah tertangani. */
  requestConfirmation: (id: string) =>
    request<{ reporter: boolean; responder: string | null }>(
      `/api/tickets/${encodeURIComponent(id)}/confirmation`,
      { method: "POST", body: JSON.stringify({}) }
    ),

  transition: (
    id: string,
    to: TicketStatus,
    options: { note?: string; reason?: string; assigneeId?: string } = {}
  ) =>
    request<TicketDetail>(`/api/tickets/${encodeURIComponent(id)}/transition`, {
      method: "POST",
      body: JSON.stringify({
        to,
        note: options.note || undefined,
        reason: options.reason || undefined,
        assigneeId: options.assigneeId || undefined
      })
    }),

  note: (id: string, text: string) =>
    request<TicketDetail>(`/api/tickets/${encodeURIComponent(id)}/notes`, {
      method: "POST",
      body: JSON.stringify({ text })
    }),

  manualTicket: (payload: ManualTicketPayload) =>
    request<TicketDetail>("/api/tickets/manual", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  /** Nomor lengkap pelapor dari Data → Pelapor (role diatur di Sistem, tercatat audit). */
  revealReporterPhone: (id: string) =>
    request<{ phone: string }>(`/api/reporters/${encodeURIComponent(id)}/reveal-phone`, { method: "POST" }),

  revealPhone: (id: string) =>
    request<{ phone: string }>(`/api/tickets/${encodeURIComponent(id)}/reveal-phone`, {
      method: "POST"
    }),

  duplicates: (id: string) =>
    request<{ items: DuplicateTicket[] }>(
      `/api/tickets/${encodeURIComponent(id)}/duplicates`
    ),

  mergeTicket: (id: string, sourceIds: string[], note?: string) =>
    request<TicketDetail & { merged: number }>(
      `/api/tickets/${encodeURIComponent(id)}/merge`,
      {
        method: "POST",
        body: JSON.stringify({ sourceIds, note })
      }
    ),

  handover: () => request<HandoverSummary>("/api/handover"),

  submitHandover: (payload: HandoverPayload) =>
    request<{ ok: boolean; id: string; summary: HandoverSummary }>("/api/handover", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  audit: (limit = 100) =>
    request<{ items: AuditEntry[] }>(`/api/audit?limit=${limit}`),

  triggerDigest: () =>
    request<DigestResult>("/api/system/digest", { method: "POST" }),

  pushPublicKey: () =>
    request<{ publicKey: string | null; configured: boolean }>("/api/push/public-key"),

  subscribePush: (subscription: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    request<{ ok: boolean }>("/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify(subscription)
    }),

  unsubscribePush: (endpoint: string) =>
    request<{ ok: boolean }>("/api/push/unsubscribe", {
      method: "POST",
      body: JSON.stringify({ endpoint })
    }),

  testPush: () =>
    request<{ ok: boolean; sent: number; removed: number; failed: number }>("/api/push/test", {
      method: "POST"
    }),

  groups: () => request<{ items: WaGroup[] }>("/api/wa-groups"),

  createGroup: (payload: {
    name: string;
    jid: string;
    purpose: string;
    active: boolean;
    categories?: string[];
  }) =>
    request<{ id: string }>("/api/wa-groups", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  updateGroup: (
    id: string,
    patch: { name?: string; jid?: string; purpose?: string; active?: boolean; categories?: string[] }
  ) =>
    request<{ ok: boolean }>(`/api/wa-groups/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  reporters: (q = "", limit = 100) =>
    request<{ items: ReporterRecord[] }>(
      `/api/reporters?limit=${limit}${q ? `&q=${encodeURIComponent(q)}` : ""}`
    ),

  blockReporter: (id: string, reason: string) =>
    request<{ ok: boolean }>(`/api/reporters/${encodeURIComponent(id)}/block`, {
      method: "POST",
      body: JSON.stringify({ reason })
    }),

  unblockReporter: (id: string) =>
    request<{ ok: boolean }>(`/api/reporters/${encodeURIComponent(id)}/unblock`, {
      method: "POST"
    }),

  letterhead: () => request<{ letterhead: Letterhead }>("/api/letterhead"),

  crimeTypes: () => request<{ items: CrimeType[] }>("/api/crime-types"),

  saveCrimeTypes: (items: CrimeType[]) =>
    request<{ items: CrimeType[] }>("/api/crime-types", {
      method: "PUT",
      body: JSON.stringify({ items })
    }),

  saveLetterhead: (letterhead: Letterhead) =>
    request<{ letterhead: Letterhead }>("/api/letterhead", {
      method: "PUT",
      body: JSON.stringify(letterhead)
    }),

  policeReports: (q = "") =>
    request<{ items: PoliceReportSummary[] }>(
      `/api/police-reports${queryString({ q: q.trim() || undefined, limit: 200 })}`
    ),

  policeReport: (id: string) =>
    request<{ report: PoliceReportSummary & { data: ReportData } }>(
      `/api/police-reports/${encodeURIComponent(id)}`
    ),

  nextPoliceReportNo: (model: LpModel, kind: ReportKind = "lp") =>
    request<{ reportNo: string }>(`/api/police-reports/next-number?model=${model}&kind=${kind}`),

  policeReportPrefill: (ticketId: string) =>
    request<{
      ticketNo: string;
      prefill: {
        ticketId: string;
        regionId: string | null;
        pelapor: { nama: string; hp: string };
        peristiwa: Partial<PoliceReportData["peristiwa"]>;
        uraian: string;
      };
    }>(`/api/police-reports/prefill/${encodeURIComponent(ticketId)}`),

  savePoliceReport: (data: ReportData, id?: string) =>
    request<{ id: string }>(id ? `/api/police-reports/${encodeURIComponent(id)}` : "/api/police-reports", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(data)
    }),

  deletePoliceReport: (id: string, reason?: string) =>
    request<DeleteResult>(`/api/police-reports/${encodeURIComponent(id)}`, {
      method: "DELETE",
      ...(reason ? { body: JSON.stringify({ reason }) } : {})
    }),

  deleteReporter: (id: string) =>
    request<{ ok: boolean; tickets: number; media: number }>(
      `/api/reporters/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),

  createOfficer: (payload: {
    username: string;
    name: string;
    role?: string;
    userTypeId?: string;
    password: string;
    rank?: string;
    regionId?: string | null;
    waJid?: string;
  }) =>
    request<{ id: string }>("/api/officers", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  totpSetup: () =>
    request<{ secret: string; uri: string }>("/api/auth/totp/setup", {
      method: "POST"
    }),

  totpEnable: (code: string) =>
    request<{ ok: boolean }>("/api/auth/totp/enable", {
      method: "POST",
      body: JSON.stringify({ code })
    }),

  analytics: () => request<AnalyticsSummary>("/api/analytics/summary"),

  ticketMessages: (id: string) =>
    request<{ items: TicketMessage[]; canReply: boolean; replyBlockedReason: string | null; operatorMode: boolean }>(
      `/api/tickets/${encodeURIComponent(id)}/messages`
    ),

  sendTicketMessage: (id: string, body: string, templateId?: string) =>
    request<{ id: string }>(`/api/tickets/${encodeURIComponent(id)}/messages`, {
      method: "POST",
      body: JSON.stringify({ body, templateId })
    }),

  markTicketMessagesRead: (id: string) =>
    request<{ ok: boolean; marked: number }>(`/api/tickets/${encodeURIComponent(id)}/messages/read`, {
      method: "POST",
      body: "{}"
    }),

  unreadTicketMessages: () => request<{ counts: Record<string, number> }>("/api/ticket-messages/unread"),

  replyTemplates: () => request<{ items: ReplyTemplate[] }>("/api/reply-templates"),

  saveReplyTemplates: (items: ReplyTemplate[]) =>
    request<{ items: ReplyTemplate[] }>("/api/reply-templates", { method: "PUT", body: JSON.stringify({ items }) }),

  activities: (
    filters: {
      from?: string;
      to?: string;
      q?: string;
      mine?: boolean;
      jenisId?: string;
      divisiId?: string;
      limit?: number;
      offset?: number;
    } = {}
  ) =>
    request<{ items: ActivityReport[]; total: number; demoCount: number }>(
      `/api/activities${queryString({
        from: filters.from,
        to: filters.to,
        q: filters.q,
        mine: filters.mine ? "1" : undefined,
        jenisId: filters.jenisId,
        divisiId: filters.divisiId,
        limit: filters.limit,
        offset: filters.offset
      })}`
    ),

  activity: (id: string) => request<{ item: ActivityReport }>(`/api/activities/${encodeURIComponent(id)}`),

  createActivity: (input: ActivityInput) =>
    request<{ item: ActivityReport }>("/api/activities", { method: "POST", body: JSON.stringify(input) }),

  updateActivity: (id: string, input: ActivityInput) =>
    request<{ item: ActivityReport }>(`/api/activities/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(input)
    }),

  resolveMapsLink: (url: string) =>
    request<{ lat: number; lng: number }>("/api/activities/maps-link", { method: "POST", body: JSON.stringify({ url }) }),

  deleteActivity: (id: string, reason?: string) =>
    request<DeleteResult>(`/api/activities/${encodeURIComponent(id)}`, {
      method: "DELETE",
      ...(reason ? { body: JSON.stringify({ reason }) } : {})
    }),

  reverseGeocode: (lat: number, lng: number) =>
    request<{ namaDaerah: string }>("/api/activities/reverse-geocode", { method: "POST", body: JSON.stringify({ lat, lng }) }),

  activityCoverage: (filters: { from: string; to: string; mine?: boolean; jenisId?: string; divisiId?: string }) =>
    request<CoverageSummary>(
      `/api/activities/coverage${queryString({
        from: filters.from,
        to: filters.to,
        mine: filters.mine ? "1" : undefined,
        jenisId: filters.jenisId,
        divisiId: filters.divisiId
      })}`
    ),

  activityOptions: () => request<{ jenis: ActivityOption[]; divisi: ActivityOption[] }>("/api/activity-options"),

  createActivityOption: (kind: ActivityOptionKind, name: string) =>
    request<{ item: ActivityOption }>("/api/activity-options", { method: "POST", body: JSON.stringify({ kind, name }) }),

  renameActivityOption: (id: string, name: string) =>
    request<{ item: ActivityOption }>(`/api/activity-options/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify({ name })
    }),

  orderActivityOptions: (kind: ActivityOptionKind, ids: string[]) =>
    request<{ ok: boolean }>("/api/activity-options/order", { method: "PUT", body: JSON.stringify({ kind, ids }) }),

  deleteActivityOption: (id: string) =>
    request<DeleteResult & { mode?: "deleted" | "deactivated"; used?: number }>(
      `/api/activity-options/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),

  deletionRequests: (status: "pending" | "history" | "all" = "pending") =>
    request<{ items: DeletionRequest[]; pending: number; canApprove: boolean; approver: string; kapolsekCanApprove: boolean }>(
      `/api/deletion-requests${queryString({ status })}`
    ),

  decideDeletion: (id: string, action: "approve" | "reject" | "cancel", note?: string) =>
    request<{ ok: boolean; status?: string; message?: string; item: DeletionRequest }>(
      `/api/deletion-requests/${encodeURIComponent(id)}/${action}`,
      { method: "POST", body: JSON.stringify(note ? { note } : {}) }
    ),

  /** Unggah satu foto dokumentasi (dengan progres). */
  uploadActivityPhoto: (file: Blob, filename: string, onProgress?: (fraction: number) => void) =>
    new Promise<ActivityPhoto>((resolve, reject) => {
      const form = new FormData();
      form.append("file", file, filename);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/activity-photos");
      xhr.withCredentials = true;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress?.(event.loaded / event.total);
      };
      xhr.onload = () => {
        let data: { photo?: ActivityPhoto; error?: { code?: string; message?: string } } | null = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          data = null;
        }
        if (xhr.status >= 200 && xhr.status < 300 && data?.photo) resolve(data.photo);
        else
          reject(
            new ApiError(xhr.status, data?.error?.code ?? "upload_failed", data?.error?.message ?? `Upload gagal (${xhr.status})`)
          );
      };
      xhr.onerror = () => reject(new ApiError(0, "network", "Koneksi terputus saat mengunggah foto."));
      xhr.send(form);
    }),

  deleteActivityPhoto: (id: string) =>
    request<{ ok: boolean }>(`/api/activity-photos/${encodeURIComponent(id)}`, { method: "DELETE" }),

  setActivityDemo: (enabled: boolean) =>
    request<{ demoCount: number }>("/api/activities/demo", { method: "POST", body: JSON.stringify({ enabled }) }),

  wilayah: () =>
    request<{ items: WilayahSummary[]; source: WilayahSource; state: WilayahSyncState }>("/api/wilayah"),

  wilayahDetail: (id: string) =>
    request<{ item: WilayahDetail }>(`/api/wilayah/${encodeURIComponent(id)}`),

  saveWilayahSource: (source: { url: string; sheet: string; autoSync: boolean }) =>
    request<{ source: WilayahSource }>("/api/wilayah/source", { method: "PUT", body: JSON.stringify(source) }),

  /** Unduh PDF laporan data wilkum (seluruhnya atau satu kecamatan). */
  wilayahReport: async (options: { kecamatan: string | null; isi: "ringkas" | "lengkap" }) => {
    const response = await fetch(
      `/api/wilayah/report.pdf${queryString({ kecamatan: options.kecamatan ?? undefined, isi: options.isi })}`,
      { credentials: "include" }
    );
    if (!response.ok) {
      let message = `Gagal membuat PDF (${response.status})`;
      try {
        message = ((await response.json()) as { error?: { message?: string } }).error?.message ?? message;
      } catch {
        // respons bukan JSON
      }
      throw new ApiError(response.status, "report_failed", message);
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    const filename = disposition.match(/filename="([^"]+)"/)?.[1] ?? "data-wilkum.pdf";
    return { blob: await response.blob(), filename };
  },

  syncWilayah: () => request<{ state: WilayahSyncState }>("/api/wilayah/sync", { method: "POST", body: "{}" }),

  mapStats: (mode: MapMode, range: { from?: string; to?: string } = {}) =>
    request<MapStats>(`/api/map-stats${queryString({ mode, from: range.from, to: range.to })}`),

  settings: () => request<{ settings: UnitSettings }>("/api/settings"),

  updateSettings: (patch: Record<string, unknown>) =>
    request<{ settings: UnitSettings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  systemStatus: () => request<SystemStatus>("/api/system/status"),

  gateway: () => request<{ gateway: WaGateway }>("/api/system/gateway"),

  gatewayConnect: () =>
    request<{ ok: boolean; gateway: WaGateway }>("/api/system/gateway/connect", {
      method: "POST"
    }),

  gatewayDisconnect: () =>
    request<{ ok: boolean; gateway: WaGateway }>("/api/system/gateway/disconnect", {
      method: "POST"
    }),

  gatewayLogout: () =>
    request<{ ok: boolean; gateway: WaGateway }>("/api/system/gateway/logout", {
      method: "POST"
    }),

  gatewayRestart: () =>
    request<{ ok: boolean; gateway: WaGateway }>("/api/system/gateway/restart", {
      method: "POST"
    }),

  regions: () => request<{ items: Region[] }>("/api/regions"),

  createRegion: (payload: { name: string; geojson: unknown }) =>
    request<{ id: string }>("/api/regions", {
      method: "POST",
      body: JSON.stringify({ ...payload, active: true, isDemo: false })
    }),

  updateRegion: (id: string, patch: Record<string, unknown>) =>
    request<{ ok: boolean; version: number }>(`/api/regions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  deleteRegion: (id: string) =>
    request<{ ok: boolean; mode: "deleted" | "deactivated"; tickets?: number; officers?: number }>(
      `/api/regions/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    ),

  officers: () =>
    request<{ items: Array<{
      id: string;
      name: string;
      rank: string | null;
      role: string;
      regionId: string | null;
      waJid: string | null;
      active: boolean;
    }> }>("/api/officers"),

  userTypes: () => request<{ items: UserType[] }>("/api/user-types"),

  createUserType: (payload: { name: string; baseRole: Role; copyMenuFrom?: string }) =>
    request<{ item: UserType }>("/api/user-types", { method: "POST", body: JSON.stringify(payload) }),

  updateUserType: (id: string, patch: { name?: string; baseRole?: Role }) =>
    request<{ item: UserType }>(`/api/user-types/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),

  deleteUserType: (id: string) =>
    request<{ ok: boolean }>(`/api/user-types/${encodeURIComponent(id)}`, { method: "DELETE" }),

  updateOfficer: (id: string, patch: Record<string, unknown>) =>
    request<{ ok: boolean }>(`/api/officers/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  deleteOfficer: (id: string) =>
    request<{ ok: boolean; mode: "deleted" | "deactivated" }>(
      `/api/officers/${encodeURIComponent(id)}`,
      { method: "DELETE" }
    )
};
