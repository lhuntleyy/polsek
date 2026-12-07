import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Loader2, Save, UserCog, X } from "lucide-react";
import type { Officer, Region, UserType, WaGroup } from "../lib/types";
import { ROLE_LABEL } from "./MenuVisibilityCard";
import { CATEGORY_META } from "../lib/format";
import { toWhatsAppJid } from "../lib/wa";

export interface OfficerFormValue {
  username: string;
  name: string;
  rank: string;
  role: Officer["role"];
  /** Jenis user dinamis; role = hak akses dasar jenis ini. */
  userTypeId: string;
  password: string;
  waJid: string;
  regionId: string;
  active: boolean;
}

interface OfficerModalProps {
  /** null = tambah petugas baru. */
  officer: Officer | null;
  regions: Region[];
  groups: WaGroup[];
  userTypes: UserType[];
  onClose: () => void;
  onSubmit: (value: OfficerFormValue) => Promise<void>;
}


/** Tampilkan nomor JID sebagai nomor biasa di form (628...@s.whatsapp.net → 628...). */
function plainNumber(jid: string | null | undefined): string {
  return (jid ?? "").replace(/@s\.whatsapp\.net$/, "");
}

function groupScope(group: WaGroup): string {
  const categories = group.categories ?? [];
  if (categories.includes("*")) return "semua jenis aduan";
  if (categories.length === 0) return "belum menerima aduan";
  return categories.map((key) => CATEGORY_META[key]?.short ?? key).join(", ");
}

/** Widget tambah/ubah petugas: identitas, role, nomor WhatsApp, wilayah. */
export function OfficerModal({ officer, regions, groups, userTypes, onClose, onSubmit }: OfficerModalProps) {
  const [value, setValue] = useState<OfficerFormValue>(() => ({
    username: officer?.username ?? "",
    name: officer?.name ?? "",
    rank: officer?.rank ?? "",
    role: officer?.role ?? "piket",
    userTypeId: officer?.userTypeId ?? officer?.role ?? "piket",
    password: "",
    waJid: plainNumber(officer?.waJid),
    regionId: officer?.regionId ?? "",
    active: officer?.active ?? true
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNew = officer === null;
  const activeGroups = groups.filter((group) => group.active);
  const set = <K extends keyof OfficerFormValue>(key: K, next: OfficerFormValue[K]) =>
    setValue((previous) => ({ ...previous, [key]: next }));

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (isNew && value.username.trim().length < 3) {
      setError("Username minimal 3 karakter.");
      return;
    }
    if (value.name.trim().length < 3) {
      setError("Nama lengkap minimal 3 karakter.");
      return;
    }
    if (isNew && (value.password.length < 10 || !/[a-z]/i.test(value.password) || !/\d/.test(value.password))) {
      setError("Password awal minimal 10 karakter, berisi huruf dan angka.");
      return;
    }
    if (!userTypes.some((type) => type.id === value.userTypeId)) {
      setError("Pilih jenis user.");
      return;
    }
    if (value.role === "bhabin" && !value.regionId) {
      setError("Bhabinkamtibmas wajib terikat ke satu wilayah.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        ...value,
        username: value.username.trim(),
        name: value.name.trim(),
        rank: value.rank.trim(),
        waJid: value.waJid.trim() ? toWhatsAppJid(value.waJid) : ""
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menyimpan petugas.");
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={isNew ? "Tambah petugas" : "Ubah petugas"}>
      <form className="modal-card manual-card" onSubmit={handleSubmit}>
        <header className="modal-head">
          <div>
            <div className="eyebrow">PETUGAS</div>
            <h3>
              <UserCog size={16} /> {isNew ? "Tambah petugas" : `Ubah petugas${officer.username ? ` · ${officer.username}` : ""}`}
            </h3>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} title="Tutup">
            <X size={16} />
          </button>
        </header>

        <div className="modal-body manual-grid">
          {isNew ? (
            <label className="field">
              <span>Username *</span>
              <input
                required
                value={value.username}
                onChange={(event) => set("username", event.target.value)}
                placeholder="mis. piket3"
                autoComplete="off"
              />
            </label>
          ) : null}
          <label className="field">
            <span>Nama lengkap *</span>
            <input
              required
              value={value.name}
              onChange={(event) => set("name", event.target.value)}
              placeholder="mis. Bripka Andi Saputra"
            />
          </label>
          <label className="field">
            <span>Pangkat</span>
            <input value={value.rank} onChange={(event) => set("rank", event.target.value)} placeholder="Opsional" />
          </label>
          <label className="field">
            <span>Jenis user *</span>
            <select
              className="select"
              value={value.userTypeId}
              onChange={(event) => {
                const type = userTypes.find((item) => item.id === event.target.value);
                setValue((previous) => ({
                  ...previous,
                  userTypeId: event.target.value,
                  role: type?.baseRole ?? previous.role
                }));
              }}
            >
              {userTypes.length === 0 ? <option value={value.userTypeId}>{value.userTypeId}</option> : null}
              {userTypes.map((type) => (
                <option key={type.id} value={type.id}>
                  {type.name}
                  {type.name !== ROLE_LABEL[type.baseRole] ? ` (akses ${ROLE_LABEL[type.baseRole]})` : ""}
                </option>
              ))}
            </select>
          </label>
          {isNew ? (
            <label className="field">
              <span>Password awal *</span>
              <input
                type="password"
                value={value.password}
                onChange={(event) => set("password", event.target.value)}
                placeholder="min. 10 karakter, huruf + angka"
                autoComplete="new-password"
              />
            </label>
          ) : null}
          <label className="field">
            <span>Nomor WhatsApp</span>
            <input
              value={value.waJid}
              onChange={(event) => set("waJid", event.target.value)}
              placeholder="0812... atau 628... (kosongkan bila tidak pakai WA)"
              inputMode="tel"
            />
          </label>
          <label className="field">
            <span>Wilayah{value.role === "bhabin" ? " *" : " (khusus bhabin)"}</span>
            <select
              className="select"
              value={value.regionId}
              onChange={(event) => set("regionId", event.target.value)}
            >
              <option value="">Tidak terikat wilayah</option>
              {regions.map((region) => (
                <option key={region.id} value={region.id}>
                  {region.name}
                  {region.active ? "" : " (nonaktif)"}
                </option>
              ))}
            </select>
          </label>
          {!isNew ? (
            <label className="check-item field-wide">
              <input type="checkbox" checked={value.active} onChange={(event) => set("active", event.target.checked)} />
              <span className="check-box">✓</span>
              <span className="check-label">Akun aktif (bisa login & menanggapi aduan di grup)</span>
            </label>
          ) : null}

          <div className="officer-groups field-wide">
            <b>Grup tempat nomor ini menanggapi aduan</b>
            <p>
              Nomor petugas <b>tidak diatur per grup di sini</b>. Petugas bisa me-reply/OTW aduan di
              <b> semua grup aktif</b> di bawah, selama nomornya sudah <b>menjadi anggota grup itu di WhatsApp</b>.
              Untuk memasukkan petugas ke grup: dari HP admin grup → Info grup → Tambah anggota → nomor ini.
            </p>
            {activeGroups.length === 0 ? (
              <small className="muted">Belum ada grup aktif. Tambahkan di kartu Grup WhatsApp.</small>
            ) : (
              <ul>
                {activeGroups.map((group) => (
                  <li key={group.id}>
                    <b>{group.name}</b> <span className="muted">· {groupScope(group)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {error ? <div className="login-error modal-error">{error}</div> : null}

        <footer className="modal-foot">
          <span className="fine-print">
            {isNew ? "Petugas wajib mengganti password saat login pertama." : "Perubahan tercatat di audit log."}
          </span>
          <div className="modal-actions">
            <button className="btn btn-ghost" type="button" onClick={onClose} disabled={busy}>
              Batal
            </button>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? <Loader2 className="spin" size={14} /> : <Save size={14} />}
              {busy ? "Menyimpan..." : isNew ? "Tambah petugas" : "Simpan perubahan"}
            </button>
          </div>
        </footer>
      </form>
    </div>,
    document.body
  );
}
