import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, MessageSquareText, Plus, Save, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { renderTemplate, TEMPLATE_VARIABLES } from "../lib/messages";
import type { ReplyTemplate } from "../lib/types";

type Toast = (toast: { title: string; message: string; type: "success" | "danger" | "info" }) => void;

const SAMPLE = { nama: "Budi", tiket: "TLN-20261207-0012", kategori: "Gangguan Kamtibmas", status: "DITERIMA", polsek: "Polsek Teluknaga" };

function newId(): string {
  return `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Sistem → Template balasan. Dipakai operator saat membalas pelapor dari
 * detail aduan (tombol template di kotak percakapan WhatsApp).
 */
export function ReplyTemplatesCard({ onToast }: { onToast: Toast }) {
  const [items, setItems] = useState<ReplyTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);

  useEffect(() => {
    api
      .replyTemplates()
      .then((result) => setItems(result.items))
      .catch((cause) =>
        onToast({ title: "Gagal memuat template", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" })
      )
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function change(next: ReplyTemplate[]) {
    setItems(next);
    setDirty(true);
  }

  function patch(id: string, value: Partial<ReplyTemplate>) {
    change(items.map((item) => (item.id === id ? { ...item, ...value } : item)));
  }

  function move(index: number, delta: number) {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target] as ReplyTemplate, next[index] as ReplyTemplate];
    change(next);
  }

  async function save() {
    const cleaned = items.map((item) => ({ ...item, title: item.title.trim(), body: item.body.trim() }));
    const invalid = cleaned.find((item) => item.title.length < 2 || item.body.length < 2);
    if (invalid) {
      onToast({ title: "Template belum lengkap", message: "Judul dan isi tiap template minimal 2 karakter.", type: "danger" });
      return;
    }
    setSaving(true);
    try {
      const result = await api.saveReplyTemplates(cleaned);
      setItems(result.items);
      setDirty(false);
      onToast({ title: "Template balasan disimpan", message: `${result.items.length} template`, type: "success" });
    } catch (cause) {
      onToast({ title: "Gagal menyimpan", message: cause instanceof Error ? cause.message : "Coba lagi.", type: "danger" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel settings-card span-2">
      <header className="card-head">
        <div>
          <div className="eyebrow">ADUAN WHATSAPP</div>
          <h3>Template balasan operator</h3>
        </div>
        <MessageSquareText size={18} className="muted" />
      </header>
      <p className="fine-print" style={{ marginTop: 0 }}>
        Muncul sebagai tombol di kotak <b>Percakapan WhatsApp</b> pada detail aduan. Variabel yang diisi otomatis:{" "}
        {TEMPLATE_VARIABLES.map((variable) => (
          <code key={variable} className="tpl-var">
            {variable}
          </code>
        ))}
        ({"{waktu}"} = pagi/siang/sore/malam).
      </p>
      {loading ? (
        <div className="data-empty">Memuat...</div>
      ) : (
        <div className="tpl-list">
          {items.map((item, index) => (
            <div className="tpl-row" key={item.id}>
              <div className="tpl-row-head">
                <span className="lp-index">{index + 1}.</span>
                <input
                  className="tpl-title"
                  value={item.title}
                  maxLength={60}
                  placeholder="Judul tombol, mis. Minta lokasi"
                  onChange={(event) => patch(item.id, { title: event.target.value })}
                />
                <button className="icon-btn" type="button" title="Pratinjau" onClick={() => setPreviewId(previewId === item.id ? null : item.id)}>
                  <MessageSquareText size={13} />
                </button>
                <button className="icon-btn" type="button" title="Naik" onClick={() => move(index, -1)}>
                  <ArrowUp size={13} />
                </button>
                <button className="icon-btn" type="button" title="Turun" onClick={() => move(index, 1)}>
                  <ArrowDown size={13} />
                </button>
                <button className="icon-btn" type="button" title="Hapus" onClick={() => change(items.filter((row) => row.id !== item.id))}>
                  <Trash2 size={13} />
                </button>
              </div>
              <textarea
                className="tpl-body"
                value={item.body}
                rows={2}
                maxLength={1000}
                placeholder="Isi pesan yang dikirim ke pelapor..."
                onChange={(event) => patch(item.id, { body: event.target.value })}
              />
              {previewId === item.id ? <div className="tpl-preview">{renderTemplate(item.body, SAMPLE)}</div> : null}
            </div>
          ))}
          {items.length === 0 ? <div className="data-empty">Belum ada template.</div> : null}
        </div>
      )}
      <div className="action-row" style={{ marginTop: 10 }}>
        <button
          className="btn btn-ghost"
          type="button"
          disabled={items.length >= 50}
          onClick={() => change([...items, { id: newId(), title: "", body: "" }])}
        >
          <Plus size={14} /> Tambah template
        </button>
        <button className="btn btn-primary" type="button" onClick={() => void save()} disabled={saving || !dirty}>
          <Save size={14} /> {saving ? "Menyimpan..." : "Simpan template"}
        </button>
      </div>
    </section>
  );
}
