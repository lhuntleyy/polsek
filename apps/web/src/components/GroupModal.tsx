import { useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Loader2, Radio, Save, X } from "lucide-react";
import type { WaGroup } from "../lib/types";
import { CATEGORY_META } from "../lib/format";
import { toWhatsAppGroupJid } from "../lib/wa";

export interface GroupFormValue {
  name: string;
  jid: string;
  purpose: string;
  categories: string[];
}

interface GroupModalProps {
  /** null = tambah grup baru. */
  group: WaGroup | null;
  onClose: () => void;
  onSubmit: (value: GroupFormValue) => Promise<void>;
}

/** Widget tambah/ubah grup WhatsApp: nama, ID grup, fungsi, dan jenis aduan. */
export function GroupModal({ group, onClose, onSubmit }: GroupModalProps) {
  const [value, setValue] = useState<GroupFormValue>(() => ({
    name: group?.name ?? "",
    jid: group ? group.jid.replace(/@g\.us$/, "") : "",
    purpose: group?.purpose ?? "urc",
    categories: group?.categories ?? ["*"]
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (value.name.trim().length < 2) {
      setError("Nama grup minimal 2 karakter.");
      return;
    }
    const jid = toWhatsAppGroupJid(value.jid);
    if (!/^\d{8,24}@g\.us$/.test(jid)) {
      setError("ID grup tidak valid. Kirim /id di grup untuk melihat angka ID-nya (jangan link invite).");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ ...value, name: value.name.trim(), jid });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal menyimpan grup.");
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={group ? "Ubah grup" : "Tambah grup"}>
      <form className="modal-card manual-card" onSubmit={handleSubmit}>
        <header className="modal-head">
          <div>
            <div className="eyebrow">GRUP WHATSAPP</div>
            <h3>
              <Radio size={16} /> {group ? "Ubah grup" : "Tambah grup"}
            </h3>
          </div>
          <button className="icon-btn" type="button" onClick={onClose} title="Tutup">
            <X size={16} />
          </button>
        </header>

        <div className="modal-body manual-grid">
          <label className="field">
            <span>Nama grup *</span>
            <input
              required
              value={value.name}
              onChange={(event) => setValue({ ...value, name: event.target.value })}
              placeholder="mis. URC Polsek Teluknaga"
            />
          </label>
          <label className="field">
            <span>ID grup (angka) *</span>
            <input
              required
              value={value.jid}
              onChange={(event) => setValue({ ...value, jid: event.target.value })}
              placeholder="120363... (otomatis @g.us)"
            />
          </label>
          <label className="field">
            <span>Fungsi</span>
            <select
              className="select"
              value={value.purpose}
              onChange={(event) => setValue({ ...value, purpose: event.target.value })}
            >
              <option value="urc">URC</option>
              <option value="bhabin">Bhabin</option>
              <option value="lain">Lain</option>
            </select>
          </label>
          <div className="field field-wide">
            <span>Jenis aduan yang masuk ke grup ini</span>
            <GroupCategoryPicker
              value={value.categories}
              onChange={(categories) => setValue({ ...value, categories })}
            />
          </div>
          <p className="fine-print field-wide" style={{ margin: 0 }}>
            Kirim <b>/id</b> di grup WhatsApp untuk melihat ID-nya. Jangan tempel link invite. Jenis aduan
            yang tidak dipilih grup mana pun tetap dikirim ke ID grup URC utama.
          </p>
        </div>

        {error ? <div className="login-error modal-error">{error}</div> : null}

        <footer className="modal-foot">
          <span className="fine-print">Perubahan grup tercatat di audit log.</span>
          <div className="modal-actions">
            <button className="btn btn-ghost" type="button" onClick={onClose} disabled={busy}>
              Batal
            </button>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? <Loader2 className="spin" size={14} /> : <Save size={14} />}
              {busy ? "Menyimpan..." : group ? "Simpan perubahan" : "Tambah grup"}
            </button>
          </div>
        </footer>
      </form>
    </div>,
    document.body
  );
}

/**
 * Pilihan jenis aduan per grup. "Semua jenis" berdiri sendiri; memilih jenis
 * tertentu otomatis mematikan "Semua jenis", dan sebaliknya.
 */
export function GroupCategoryPicker({
  value,
  onChange,
  readOnly = false
}: {
  value: string[];
  onChange?: (categories: string[]) => void;
  readOnly?: boolean;
}) {
  const all = value.includes("*");
  const toggle = (category: string) => {
    if (readOnly || !onChange) return;
    if (category === "*") {
      onChange(all ? [] : ["*"]);
      return;
    }
    const current = value.filter((item) => item !== "*");
    onChange(current.includes(category) ? current.filter((item) => item !== category) : [...current, category]);
  };
  if (readOnly) {
    return (
      <div className="group-cats is-readonly">
        {value.length === 0 ? (
          <small className="group-cats-empty">Belum menerima aduan</small>
        ) : all ? (
          <span className="group-cat is-on">Semua jenis</span>
        ) : (
          value.map((key) => (
            <span
              key={key}
              className="group-cat is-on"
              style={{ ["--cat" as string]: CATEGORY_META[key]?.color }}
            >
              {CATEGORY_META[key]?.short ?? key}
            </span>
          ))
        )}
      </div>
    );
  }
  return (
    <div className="group-cats" role="group" aria-label="Jenis aduan">
      <button type="button" className={`group-cat ${all ? "is-on" : ""}`} aria-pressed={all} onClick={() => toggle("*")}>
        Semua jenis
      </button>
      {Object.entries(CATEGORY_META).map(([key, meta]) => {
        const on = !all && value.includes(key);
        return (
          <button
            key={key}
            type="button"
            className={`group-cat ${on ? "is-on" : ""}`}
            style={{ ["--cat" as string]: meta.color }}
            aria-pressed={on}
            onClick={() => toggle(key)}
          >
            {meta.short}
          </button>
        );
      })}
      {value.length === 0 ? <small className="group-cats-empty">Belum menerima aduan</small> : null}
    </div>
  );
}
