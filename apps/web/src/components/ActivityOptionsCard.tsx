import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Building2, ClipboardList, Plus, Save, Tags, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import type { ActivityOption, ActivityOptionKind } from "../lib/types";

type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;

const KIND_TITLE: Record<ActivityOptionKind, string> = { jenis: "Jenis kegiatan", divisi: "Divisi / unit" };

/**
 * Sistem → daftar JENIS KEGIATAN & DIVISI / UNIT untuk formulir Laporan Kegiatan.
 * Tambah, ubah nama, urutkan, hapus. Pilihan yang sudah dipakai laporan hanya
 * dinonaktifkan agar laporan lama tetap menampilkan namanya.
 */
export function ActivityOptionsCard({ onToast }: { onToast: Toast }) {
  const [lists, setLists] = useState<Record<ActivityOptionKind, ActivityOption[]>>({ jenis: [], divisi: [] });
  const [loading, setLoading] = useState(true);

  async function reload() {
    try {
      const result = await api.activityOptions();
      setLists({ jenis: result.jenis, divisi: result.divisi });
    } catch (cause) {
      onToast({ title: "Gagal memuat daftar", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="panel settings-card span-2">
      <header className="card-head">
        <div>
          <div className="eyebrow">LAPORAN KEGIATAN</div>
          <h3>Jenis kegiatan & divisi / unit</h3>
        </div>
        <ClipboardList size={18} className="muted" />
      </header>
      <p className="fine-print" style={{ marginTop: 0 }}>
        Daftar ini menjadi pilihan <b>JENIS KEGIATAN</b> dan <b>DIVISI / UNIT</b> di formulir Laporan Kegiatan, serta filter rekap &
        PDF cakupan. Mengganti nama langsung berlaku di laporan lama. Pilihan yang sudah dipakai laporan tidak hilang dari laporan itu
        saat dihapus.
      </p>
      {loading ? (
        <div className="data-empty">Memuat...</div>
      ) : (
        <div className="opt-columns">
          {(["jenis", "divisi"] as const).map((kind) => (
            <OptionColumn
              key={kind}
              kind={kind}
              items={lists[kind]}
              onChange={(items) => setLists((previous) => ({ ...previous, [kind]: items }))}
              onReload={reload}
              onToast={onToast}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function OptionColumn({
  kind,
  items,
  onChange,
  onReload,
  onToast
}: {
  kind: ActivityOptionKind;
  items: ActivityOption[];
  onChange: (items: ActivityOption[]) => void;
  onReload: () => Promise<void>;
  onToast: Toast;
}) {
  const [names, setNames] = useState<Record<string, string>>({});
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const Icon = kind === "jenis" ? Tags : Building2;

  const error = (title: string, cause: unknown) =>
    onToast({ title, message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });

  async function add() {
    const name = newName.trim();
    if (name.length < 2) return;
    setBusy(true);
    try {
      const result = await api.createActivityOption(kind, name);
      onChange([...items, result.item]);
      setNewName("");
      onToast({ title: `${KIND_TITLE[kind]} ditambahkan`, message: name, type: "success" });
    } catch (cause) {
      error("Gagal menambah", cause);
    } finally {
      setBusy(false);
    }
  }

  async function rename(item: ActivityOption) {
    const name = (names[item.id] ?? item.name).trim();
    if (name === item.name) return;
    setBusy(true);
    try {
      const result = await api.renameActivityOption(item.id, name);
      onChange(items.map((row) => (row.id === item.id ? result.item : row)));
      setNames((previous) => {
        const next = { ...previous };
        delete next[item.id];
        return next;
      });
      onToast({ title: "Nama diperbarui", message: `${item.name} → ${name}`, type: "success" });
    } catch (cause) {
      error("Gagal mengganti nama", cause);
    } finally {
      setBusy(false);
    }
  }

  async function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target] as ActivityOption, next[index] as ActivityOption];
    onChange(next);
    try {
      await api.orderActivityOptions(
        kind,
        next.map((row) => row.id)
      );
    } catch (cause) {
      error("Gagal menyimpan urutan", cause);
      void onReload();
    }
  }

  async function remove(item: ActivityOption) {
    const note = item.used
      ? `\n\nSudah dipakai ${item.used} laporan: nama tetap tampil di laporan tersebut, tapi tidak bisa dipilih lagi.`
      : "";
    if (!window.confirm(`Hapus ${KIND_TITLE[kind].toLowerCase()} "${item.name}"?${note}`)) return;
    setBusy(true);
    try {
      const result = await api.deleteActivityOption(item.id);
      if (result.pending) {
        onToast({ title: "Menunggu persetujuan", message: result.message ?? "Permintaan hapus dikirim.", type: "info" });
      } else {
        onChange(items.filter((row) => row.id !== item.id));
        onToast({ title: "Dihapus", message: item.name, type: "success" });
      }
    } catch (cause) {
      error("Gagal menghapus", cause);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="opt-col">
      <h4>
        <Icon size={14} /> {KIND_TITLE[kind]} <span className="muted">({items.length})</span>
      </h4>
      {items.length === 0 ? <div className="data-empty">Belum ada pilihan.</div> : null}
      {items.map((item, index) => {
        const value = names[item.id] ?? item.name;
        const changed = value.trim() !== item.name;
        return (
          <div className="opt-row" key={item.id}>
            <span className="lp-index">{index + 1}.</span>
            <input
              value={value}
              maxLength={80}
              onChange={(event) => setNames((previous) => ({ ...previous, [item.id]: event.target.value }))}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void rename(item);
                }
              }}
              aria-label={`Nama ${KIND_TITLE[kind]} ${index + 1}`}
            />
            {changed ? (
              <button className="icon-btn" type="button" title="Simpan nama" disabled={busy || value.trim().length < 2} onClick={() => void rename(item)}>
                <Save size={13} />
              </button>
            ) : (
              <span className="opt-used">{item.used ? `${item.used} laporan` : "belum dipakai"}</span>
            )}
            <button className="icon-btn" type="button" title="Naik" disabled={busy || index === 0} onClick={() => void move(index, -1)}>
              <ArrowUp size={13} />
            </button>
            <button className="icon-btn" type="button" title="Turun" disabled={busy || index === items.length - 1} onClick={() => void move(index, 1)}>
              <ArrowDown size={13} />
            </button>
            <button className="icon-btn" type="button" title="Hapus" disabled={busy} onClick={() => void remove(item)}>
              <Trash2 size={13} />
            </button>
          </div>
        );
      })}
      <div className="opt-add">
        <input
          value={newName}
          maxLength={80}
          placeholder={kind === "jenis" ? "mis. Patroli Perintis" : "mis. Unit Samapta"}
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void add();
            }
          }}
        />
        <button className="btn btn-ghost" type="button" disabled={busy || newName.trim().length < 2} onClick={() => void add()}>
          <Plus size={14} /> Tambah
        </button>
      </div>
    </div>
  );
}
