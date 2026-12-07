import { useState } from "react";
import { EyeOff, Users } from "lucide-react";
import type { MenuId, Role, UnitSettings, UserType } from "../lib/types";
import { MENU_ITEMS, visibleViews } from "./Shell";
import { UserTypesModal } from "./UserTypesModal";

export const ROLE_LABEL: Record<Role, string> = {
  piket: "Piket SPKT",
  urc: "URC / Patroli",
  bhabin: "Bhabinkamtibmas",
  pawas: "Pawas",
  kapolsek: "Kapolsek",
  admin: "Admin"
};

const SHORT_LABEL: Record<MenuId, string> = {
  live: "Live",
  reports: "Aduan",
  lp: "LP",
  kegiatan: "Kegiatan",
  map: "Peta",
  wilayah: "Wilayah",
  analytics: "Analitik",
  data: "Data",
  handover: "Serah",
  system: "Sistem",
  guide: "Panduan"
};

type MenuHidden = UnitSettings["menuHidden"];
type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;

/** Masalah pada pengaturan menu, atau null bila valid. Sama dengan validasi API. */
export function menuHiddenProblem(hidden: MenuHidden, types: UserType[]): string | null {
  if (hidden.admin?.includes("system")) return "Menu Sistem tidak boleh disembunyikan dari Admin.";
  const empty = types.find((type) => visibleViews(type.baseRole, hidden[type.id] ?? []).length === 0);
  return empty ? `${empty.name} harus punya minimal satu menu yang tampil.` : null;
}

interface MenuVisibilityCardProps {
  value: MenuHidden;
  types: UserType[];
  onChange: (next: MenuHidden) => void;
  onTypesChanged: () => void;
  onToast: Toast;
}

export function MenuVisibilityCard({ value, types, onChange, onTypesChanged, onToast }: MenuVisibilityCardProps) {
  const [manageOpen, setManageOpen] = useState(false);

  function toggle(typeId: string, menu: MenuId, visible: boolean) {
    const current = new Set(value[typeId] ?? []);
    if (visible) current.delete(menu);
    else current.add(menu);
    const next: MenuHidden = { ...value };
    const ordered = MENU_ITEMS.map((item) => item.id).filter((id) => current.has(id));
    if (ordered.length) next[typeId] = ordered;
    else delete next[typeId];
    onChange(next);
  }

  const problem = menuHiddenProblem(value, types);

  return (
    <section className="panel settings-card span-2">
      <header className="card-head">
        <div>
          <div className="eyebrow">AKSES MENU</div>
          <h3>Visibilitas menu per jenis user</h3>
        </div>
        <div className="menu-visibility-actions">
          <button className="btn btn-ghost" type="button" onClick={() => setManageOpen(true)}>
            <Users size={14} /> Kelola jenis user
          </button>
          <EyeOff size={18} className="muted" />
        </div>
      </header>
      <p className="field-hint menu-visibility-hint">
        Hilangkan centang untuk menyembunyikan menu dari jenis user tersebut. Berlaku setelah
        <b> Simpan Pengaturan</b>. &quot;—&quot; berarti menu memang tidak tersedia untuk hak akses dasar jenis user itu.
        Tambah atau hapus jenis user lewat tombol <b>Kelola jenis user</b>.
      </p>
      <div className="menu-visibility-wrap">
        <table className="menu-visibility">
          <thead>
            <tr>
              <th scope="col">Jenis user</th>
              {MENU_ITEMS.map((item) => (
                <th scope="col" key={item.id} title={item.title}>
                  {SHORT_LABEL[item.id]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {types.map((type) => (
              <tr key={type.id}>
                <th scope="row">
                  <span className="mv-type">{type.name}</span>
                  {!type.isSystem || type.name !== ROLE_LABEL[type.baseRole] ? (
                    <small className="mv-base">akses {ROLE_LABEL[type.baseRole]}</small>
                  ) : null}
                </th>
                {MENU_ITEMS.map((item) => {
                  const available = !item.roles || item.roles.includes(type.baseRole);
                  if (!available) {
                    return (
                      <td key={item.id} className="is-na" title="Tidak tersedia untuk hak akses dasar ini">
                        —
                      </td>
                    );
                  }
                  const locked = type.id === "admin" && item.id === "system";
                  const visible = !(value[type.id] ?? []).includes(item.id);
                  return (
                    <td key={item.id}>
                      <input
                        type="checkbox"
                        checked={visible}
                        disabled={locked}
                        onChange={(event) => toggle(type.id, item.id, event.target.checked)}
                        aria-label={`${SHORT_LABEL[item.id]} untuk ${type.name}`}
                        title={locked ? "Sistem selalu tampil untuk Admin" : undefined}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problem ? <div className="login-error menu-visibility-error">{problem}</div> : null}
      {manageOpen ? (
        <UserTypesModal
          types={types}
          onClose={() => setManageOpen(false)}
          onChanged={(change) => {
            if (change.kind === "deleted" && value[change.id]) {
              const next = { ...value };
              delete next[change.id];
              onChange(next);
            }
            // Server menyalin menu dari jenis bawaan; samakan di form agar tidak tertimpa saat Simpan.
            if (change.kind === "created" && value[change.baseRole]?.length) {
              onChange({ ...value, [change.id]: value[change.baseRole] });
            }
            onTypesChanged();
          }}
          onToast={onToast}
        />
      ) : null}
    </section>
  );
}
