import { useCallback, useEffect, useState } from "react";
import { Check, Loader2, ShieldAlert, Undo2, X } from "lucide-react";
import { api } from "../lib/api";
import { DELETION_EVENT } from "../lib/messages";
import type { DeletionRequest, DeletionStatus, User } from "../lib/types";

type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;

const STATUS_LABEL: Record<DeletionStatus, string> = {
  pending: "Menunggu",
  approved: "Disetujui",
  rejected: "Ditolak",
  cancelled: "Dibatalkan",
  failed: "Gagal"
};

const WAKTU = new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" });

/**
 * Sistem → Persetujuan hapus data. Penyetuju (admin; Kapolsek bila diizinkan)
 * melihat semua permintaan dan memutuskannya; petugas lain melihat permintaannya sendiri.
 */
export function DeletionRequestsCard({ user, onToast }: { user: User; onToast: Toast }) {
  const isAdmin = user.role === "admin";
  const [tab, setTab] = useState<"pending" | "history">("pending");
  const [items, setItems] = useState<DeletionRequest[]>([]);
  const [pending, setPending] = useState(0);
  const [canApprove, setCanApprove] = useState(false);
  const [approver, setApprover] = useState("admin");
  const [kapolsekCanApprove, setKapolsekCanApprove] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [savingToggle, setSavingToggle] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.deletionRequests(tab);
      setItems(result.items);
      setPending(result.pending);
      setCanApprove(result.canApprove);
      setApprover(result.approver);
      setKapolsekCanApprove(result.kapolsekCanApprove);
    } catch (cause) {
      onToast({ title: "Gagal memuat permintaan hapus", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setLoading(false);
    }
  }, [tab, onToast]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  useEffect(() => {
    const onChange = () => void load();
    window.addEventListener(DELETION_EVENT, onChange);
    return () => window.removeEventListener(DELETION_EVENT, onChange);
  }, [load]);

  async function decide(item: DeletionRequest, action: "approve" | "reject" | "cancel") {
    let note: string | undefined;
    if (action === "approve") {
      if (!window.confirm(`Setujui penghapusan?\n\n${item.entityLabel}: ${item.label}\n\nData akan dihapus dan tidak bisa dikembalikan.`)) return;
    } else if (action === "reject") {
      const answer = window.prompt(`Tolak permintaan hapus "${item.label}"?\nCatatan untuk pemohon (opsional):`, "");
      if (answer === null) return;
      note = answer.trim() || undefined;
    }
    setBusy(item.id);
    try {
      const result = await api.decideDeletion(item.id, action, note);
      if (action === "approve" && result.status === "failed") {
        onToast({ title: "Tidak bisa dihapus", message: result.message ?? "Data gagal dihapus.", type: "danger" });
      } else {
        onToast({
          title: action === "approve" ? "Data dihapus" : action === "reject" ? "Permintaan ditolak" : "Permintaan dibatalkan",
          message: item.label,
          type: "success"
        });
      }
      await load();
    } catch (cause) {
      onToast({ title: "Gagal", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setBusy(null);
    }
  }

  async function toggleKapolsek(enabled: boolean) {
    setSavingToggle(true);
    try {
      await api.updateSettings({ deletion_kapolsek_approve: enabled });
      setKapolsekCanApprove(enabled);
      setApprover(enabled ? "admin atau Kapolsek" : "admin");
      onToast({
        title: enabled ? "Kapolsek bisa menyetujui" : "Hanya admin yang menyetujui",
        message: "Pengaturan persetujuan hapus disimpan.",
        type: "success"
      });
    } catch (cause) {
      onToast({ title: "Gagal menyimpan", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setSavingToggle(false);
    }
  }

  return (
    <section className="panel settings-card span-2">
      <header className="card-head">
        <div>
          <div className="eyebrow">KEAMANAN DATA</div>
          <h3>
            Persetujuan hapus data
            {pending > 0 ? <span className="del-count">{pending}</span> : null}
          </h3>
        </div>
        <ShieldAlert size={18} className="muted" />
      </header>
      <p className="fine-print" style={{ marginTop: 0 }}>
        Setiap penghapusan data (laporan kegiatan, LP, pelapor, wilayah, akun, dll.) wajib disetujui <b>{approver}</b>. Penghapusan oleh
        petugas lain masuk ke daftar ini dan datanya tetap tersimpan sampai disetujui.
      </p>

      {isAdmin ? (
        <>
          <label className="toggle-row">
            <input
              type="checkbox"
              className="switch"
              checked={kapolsekCanApprove}
              disabled={savingToggle}
              onChange={(event) => void toggleKapolsek(event.target.checked)}
            />
            <span>Kapolsek ikut bisa menyetujui penghapusan</span>
          </label>
          <p className="fine-print flow-hint">
            {kapolsekCanApprove
              ? "Aktif: permintaan hapus bisa disetujui admin atau Kapolsek, dan penghapusan oleh Kapolsek langsung berlaku."
              : "Mati: hanya admin yang bisa menyetujui. Penghapusan oleh Kapolsek juga menunggu persetujuan admin."}
          </p>
        </>
      ) : null}

      <div className="action-row" style={{ margin: "6px 0 10px" }}>
        <div className="del-tabs" role="tablist">
          <button type="button" className={tab === "pending" ? "is-active" : ""} onClick={() => setTab("pending")}>
            Menunggu{pending ? ` (${pending})` : ""}
          </button>
          <button type="button" className={tab === "history" ? "is-active" : ""} onClick={() => setTab("history")}>
            Riwayat
          </button>
        </div>
        {!canApprove ? <small className="fine-print">Anda melihat permintaan yang Anda ajukan.</small> : null}
      </div>

      {loading ? (
        <div className="data-empty">
          <Loader2 size={15} className="spin" /> Memuat...
        </div>
      ) : items.length === 0 ? (
        <div className="data-empty">{tab === "pending" ? "Tidak ada permintaan hapus yang menunggu." : "Belum ada riwayat penghapusan."}</div>
      ) : (
        <div className="del-list">
          {items.map((item) => (
            <article key={item.id} className={`del-item ${item.status === "pending" ? "is-pending" : ""}`}>
              <div className="del-item-head">
                <span className="del-kind">{item.entityLabel}</span>
                <b>{item.label}</b>
                <span className={`del-status is-${item.status}`}>{STATUS_LABEL[item.status]}</span>
              </div>
              <div className="del-meta">
                Diajukan {item.requesterName ?? "petugas"} · {WAKTU.format(new Date(item.requestedAt))}
                {item.reason ? (
                  <>
                    {" "}
                    · Alasan: <i>{item.reason}</i>
                  </>
                ) : null}
                {item.decidedAt ? (
                  <>
                    <br />
                    {STATUS_LABEL[item.status]} {item.deciderName ? `oleh ${item.deciderName}` : ""} · {WAKTU.format(new Date(item.decidedAt))}
                    {item.decisionNote ? ` · ${item.decisionNote}` : ""}
                  </>
                ) : null}
              </div>
              {item.status === "pending" ? (
                <div className="del-actions">
                  {canApprove ? (
                    <>
                      <button className="btn btn-danger" type="button" disabled={busy === item.id} onClick={() => void decide(item, "approve")}>
                        {busy === item.id ? <Loader2 size={14} className="spin" /> : <Check size={14} />} Setujui & hapus
                      </button>
                      <button className="btn btn-ghost" type="button" disabled={busy === item.id} onClick={() => void decide(item, "reject")}>
                        <X size={14} /> Tolak
                      </button>
                    </>
                  ) : null}
                  {item.requestedBy === user.id ? (
                    <button className="btn btn-ghost" type="button" disabled={busy === item.id} onClick={() => void decide(item, "cancel")}>
                      <Undo2 size={14} /> Batalkan
                    </button>
                  ) : null}
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
