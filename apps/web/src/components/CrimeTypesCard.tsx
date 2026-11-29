import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Gavel, Plus, Save, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import type { CrimeType } from "../lib/lp";

type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;

/**
 * Sistem → Jenis kejahatan (LP). Daftar ini menjadi dropdown "Jenis kejahatan"
 * di formulir LP; pasal (opsional) otomatis mengisi kolom "Tindak pidana apa".
 */
export function CrimeTypesCard({ onToast }: { onToast: Toast }) {
  const [items, setItems] = useState<CrimeType[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    api
      .crimeTypes()
      .then((result) => setItems(result.items))
      .catch((cause) =>
        onToast({
          title: "Gagal memuat jenis kejahatan",
          message: cause instanceof Error ? cause.message : "Coba lagi.",
          type: "danger"
        })
      )
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function change(next: CrimeType[]) {
    setItems(next);
    setDirty(true);
  }

  function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target]!, next[index]!];
    change(next);
  }

  async function save() {
    const cleaned = items
      .map((item) => ({ name: item.name.trim(), pasal: item.pasal.trim() }))
      .filter((item) => item.name);
    if (cleaned.some((item) => item.name.length < 2)) {
      onToast({ title: "Nama terlalu pendek", message: "Nama jenis kejahatan minimal 2 karakter.", type: "danger" });
      return;
    }
    setSaving(true);
    try {
      const result = await api.saveCrimeTypes(cleaned);
      setItems(result.items);
      setDirty(false);
      onToast({ title: "Jenis kejahatan disimpan", message: `${result.items.length} jenis`, type: "success" });
    } catch (cause) {
      onToast({
        title: "Gagal menyimpan",
        message: cause instanceof Error ? cause.message : "Coba lagi.",
        type: "danger"
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel settings-card span-2">
      <header className="card-head">
        <div>
          <div className="eyebrow">LAPORAN POLISI</div>
          <h3>Jenis kejahatan (dropdown LP)</h3>
        </div>
        <Gavel size={18} className="muted" />
      </header>
      <p className="fine-print" style={{ marginTop: 0 }}>
        Daftar ini muncul sebagai pilihan <b>Jenis kejahatan</b> di formulir LP. Isi <b>pasal</b> bila ingin kolom
        &quot;Tindak pidana apa&quot; terisi otomatis. Menghapus jenis tidak mengubah LP yang sudah dibuat.
      </p>
      {loading ? (
        <div className="data-empty">Memuat...</div>
      ) : (
        <div className="crime-list">
          {items.map((item, index) => (
            <div className="crime-row" key={index}>
              <span className="lp-index">{index + 1}.</span>
              <input
                className="crime-name"
                value={item.name}
                placeholder="Nama jenis kejahatan"
                onChange={(event) =>
                  change(items.map((row, i) => (i === index ? { ...row, name: event.target.value } : row)))
                }
              />
              <input
                className="crime-pasal"
                value={item.pasal}
                placeholder="Pasal (opsional), mis. Pasal 479 UU 1/2023"
                onChange={(event) =>
                  change(items.map((row, i) => (i === index ? { ...row, pasal: event.target.value } : row)))
                }
              />
              <button className="icon-btn" type="button" title="Naik" onClick={() => move(index, -1)}>
                <ArrowUp size={13} />
              </button>
              <button className="icon-btn" type="button" title="Turun" onClick={() => move(index, 1)}>
                <ArrowDown size={13} />
              </button>
              <button
                className="icon-btn"
                type="button"
                title="Hapus"
                onClick={() => change(items.filter((_, i) => i !== index))}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
          {items.length === 0 ? <div className="data-empty">Belum ada jenis kejahatan.</div> : null}
        </div>
      )}
      <div className="action-row" style={{ marginTop: 10 }}>
        <button className="btn btn-ghost" type="button" onClick={() => change([...items, { name: "", pasal: "" }])}>
          <Plus size={14} /> Tambah jenis
        </button>
        <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={saving || !dirty}>
          <Save size={14} /> {saving ? "Menyimpan..." : "Simpan daftar"}
        </button>
      </div>
    </section>
  );
}
