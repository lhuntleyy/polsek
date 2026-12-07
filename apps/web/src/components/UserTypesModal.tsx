import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Check, Loader2, Lock, Plus, Trash2, Users, X } from "lucide-react";
import { api } from "../lib/api";
import type { Role, UserType } from "../lib/types";
import { ROLE_LABEL } from "./MenuVisibilityCard";

type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;
export type UserTypeChange = { kind: "created"; id: string; baseRole: Role } | { kind: "updated"; id: string } | { kind: "deleted"; id: string };

const ROLE_ORDER: Role[] = ["piket", "urc", "bhabin", "pawas", "kapolsek", "admin"];

const ROLE_HINT: Record<Role, string> = {
  piket: "terima/tolak aduan, LP, balas pelapor",
  urc: "tanggapi aduan di lapangan (OTW/tiba/selesai)",
  bhabin: "hanya aduan di wilayah binaannya",
  pawas: "pengawas shift, eskalasi P1, data",
  kapolsek: "pimpinan, eskalasi akhir, laporan",
  admin: "semua akses termasuk Sistem"
};

interface RowState {
  name: string;
  baseRole: Role;
  busy: boolean;
}

/** Widget tambah/ubah/hapus jenis user dinamis. */
export function UserTypesModal({
  types,
  onClose,
  onChanged,
  onToast
}: {
  types: UserType[];
  onClose: () => void;
  onChanged: (change: UserTypeChange) => void;
  onToast: Toast;
}) {
  const [rows, setRows] = useState<Record<string, RowState>>(() =>
    Object.fromEntries(types.map((type) => [type.id, { name: type.name, baseRole: type.baseRole, busy: false }]))
  );
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState<Role>("piket");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const patchRow = (id: string, value: Partial<RowState>) =>
    setRows((previous) => ({ ...previous, [id]: { ...(previous[id] as RowState), ...value } }));

  async function save(type: UserType) {
    const row = rows[type.id];
    if (!row) return;
    const patch: { name?: string; baseRole?: Role } = {};
    if (row.name.trim() !== type.name) patch.name = row.name.trim();
    if (row.baseRole !== type.baseRole) patch.baseRole = row.baseRole;
    if (!Object.keys(patch).length) return;
    if (
      patch.baseRole &&
      type.officerCount > 0 &&
      !window.confirm(
        `Ubah hak akses dasar "${type.name}" menjadi ${ROLE_LABEL[patch.baseRole]}? ${type.officerCount} petugas ikut berubah dan harus login ulang.`
      )
    ) {
      return;
    }
    patchRow(type.id, { busy: true });
    setError(null);
    try {
      await api.updateUserType(type.id, patch);
      onChanged({ kind: "updated", id: type.id });
      onToast({ title: "Jenis user diperbarui", message: row.name.trim(), type: "success" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menyimpan.");
    } finally {
      patchRow(type.id, { busy: false });
    }
  }

  async function remove(type: UserType) {
    if (!window.confirm(`Hapus jenis user "${type.name}"? Pengaturan menunya ikut dihapus.`)) return;
    patchRow(type.id, { busy: true });
    setError(null);
    try {
      await api.deleteUserType(type.id);
      onChanged({ kind: "deleted", id: type.id });
      onToast({ title: "Jenis user dihapus", message: type.name, type: "success" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menghapus.");
      patchRow(type.id, { busy: false });
    }
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (newName.trim().length < 2) {
      setError("Nama jenis user minimal 2 karakter.");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const result = await api.createUserType({ name: newName.trim(), baseRole: newRole });
      setRows((previous) => ({ ...previous, [result.item.id]: { name: result.item.name, baseRole: result.item.baseRole, busy: false } }));
      onChanged({ kind: "created", id: result.item.id, baseRole: result.item.baseRole });
      onToast({ title: "Jenis user ditambahkan", message: `${result.item.name} · akses ${ROLE_LABEL[result.item.baseRole]}`, type: "success" });
      setNewName("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menambah jenis user.");
    } finally {
      setCreating(false);
    }
  }

  return createPortal(
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Kelola jenis user">
      <div className="modal-card manual-card ut-card">
        <header className="modal-head">
          <div>
            <div className="eyebrow">AKSES MENU</div>
            <h3>
              <Users size={16} /> Kelola jenis user
            </h3>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} title="Tutup">
            <X size={16} />
          </button>
        </header>

        <div className="modal-body ut-body">
          <p className="fine-print" style={{ margin: 0 }}>
            Setiap jenis user memakai satu <b>hak akses dasar</b> yang menentukan apa yang boleh dilakukan (terima aduan,
            eskalasi, batas wilayah, dll). Nama dan visibilitas menunya bebas diatur. Jenis yang masih dipakai petugas tidak bisa
            dihapus.
          </p>

          <div className="ut-list">
            {types.map((type) => {
              const row = rows[type.id] ?? { name: type.name, baseRole: type.baseRole, busy: false };
              const dirty = row.name.trim() !== type.name || row.baseRole !== type.baseRole;
              const isAdminType = type.id === "admin";
              return (
                <div className="ut-row" key={type.id}>
                  <input
                    className="ut-name"
                    value={row.name}
                    maxLength={60}
                    onChange={(event) => patchRow(type.id, { name: event.target.value })}
                    aria-label="Nama jenis user"
                  />
                  <select
                    className="select ut-role"
                    value={row.baseRole}
                    disabled={isAdminType}
                    onChange={(event) => patchRow(type.id, { baseRole: event.target.value as Role })}
                    aria-label="Hak akses dasar"
                    title={ROLE_HINT[row.baseRole]}
                  >
                    {ROLE_ORDER.map((role) => (
                      <option key={role} value={role}>
                        Akses {ROLE_LABEL[role]}
                      </option>
                    ))}
                  </select>
                  <span className="ut-count" title="Jumlah petugas">
                    {type.officerCount} petugas
                  </span>
                  <div className="ut-actions">
                    <button
                      className="icon-btn"
                      type="button"
                      title="Simpan perubahan"
                      disabled={!dirty || row.busy || row.name.trim().length < 2}
                      onClick={() => void save(type)}
                    >
                      {row.busy ? <Loader2 size={13} className="spin" /> : <Check size={13} />}
                    </button>
                    {isAdminType ? (
                      <span className="icon-btn ut-lock" title="Jenis Admin tidak bisa dihapus">
                        <Lock size={13} />
                      </span>
                    ) : (
                      <button
                        className="icon-btn"
                        type="button"
                        title={type.officerCount ? `Masih dipakai ${type.officerCount} petugas` : "Hapus jenis user"}
                        disabled={row.busy || type.officerCount > 0}
                        onClick={() => void remove(type)}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                  <small className="ut-hint">{ROLE_HINT[row.baseRole]}</small>
                </div>
              );
            })}
          </div>

          <form className="ut-new" onSubmit={create}>
            <b>Tambah jenis user</b>
            <div className="ut-new-fields">
              <input
                value={newName}
                maxLength={60}
                placeholder="mis. Kanit Reskrim, Operator WA, Babinsa"
                onChange={(event) => setNewName(event.target.value)}
              />
              <select className="select" value={newRole} onChange={(event) => setNewRole(event.target.value as Role)}>
                {ROLE_ORDER.map((role) => (
                  <option key={role} value={role}>
                    Akses {ROLE_LABEL[role]}
                  </option>
                ))}
              </select>
              <button className="btn btn-primary" type="submit" disabled={creating}>
                {creating ? <Loader2 size={14} className="spin" /> : <Plus size={14} />} Tambah
              </button>
            </div>
            <small className="fine-print">
              Hak akses {ROLE_LABEL[newRole]}: {ROLE_HINT[newRole]}. Visibilitas menu awalnya disalin dari jenis bawaan itu.
            </small>
          </form>
        </div>

        {error ? <div className="login-error modal-error">{error}</div> : null}

        <footer className="modal-foot">
          <span className="fine-print">Perubahan jenis user langsung tersimpan & tercatat di audit log.</span>
          <div className="modal-actions">
            <button className="btn btn-ghost" type="button" onClick={onClose}>
              Selesai
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body
  );
}
