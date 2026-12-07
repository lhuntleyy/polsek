import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AlertCircle, Bot, Check, CheckCheck, Clock3, Loader2, MessageSquareText, Paperclip, Send } from "lucide-react";
import { api } from "../lib/api";
import { emitTicketMessage, renderTemplate, TICKET_MESSAGE_EVENT, type TicketMessageEventDetail } from "../lib/messages";
import type { ReplyTemplate, Ticket, TicketMessage } from "../lib/types";
import { STATUS_META } from "../lib/format";

let unitNameCache: Promise<string> | null = null;
function unitName(): Promise<string> {
  unitNameCache ??= api
    .publicConfig()
    .then((config) => config.unit.name)
    .catch(() => "Polsek");
  return unitNameCache;
}

const TIME = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function DeliveryIcon({ message }: { message: TicketMessage }) {
  if (message.direction !== "out") return null;
  if (message.delivery === "failed") {
    return (
      <span className="chat-delivery is-failed" title={message.deliveryError ?? "Gagal terkirim"}>
        <AlertCircle size={12} /> gagal
      </span>
    );
  }
  if (message.delivery === "sent") {
    return (
      <span className="chat-delivery is-sent" title="Terkirim ke WhatsApp">
        <CheckCheck size={13} />
      </span>
    );
  }
  if (message.delivery === "pending" || message.delivery === "sending") {
    return (
      <span className="chat-delivery" title="Menunggu dikirim (WhatsApp gateway)">
        <Clock3 size={12} />
      </span>
    );
  }
  return (
    <span className="chat-delivery">
      <Check size={12} />
    </span>
  );
}

/** Percakapan WhatsApp dengan pelapor + kirim balasan (dengan template). */
export function TicketChat({ ticket }: { ticket: Ticket }) {
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [canReply, setCanReply] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [operatorMode, setOperatorMode] = useState(false);
  const [templates, setTemplates] = useState<ReplyTemplate[]>([]);
  const [text, setText] = useState("");
  const [templateId, setTemplateId] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.ticketMessages(ticket.id);
      setMessages(result.items);
      setCanReply(result.canReply);
      setBlocked(result.replyBlockedReason);
      setOperatorMode(result.operatorMode);
      if (result.items.some((item) => item.direction === "in" && !item.readAt)) {
        await api.markTicketMessagesRead(ticket.id).catch(() => undefined);
        emitTicketMessage({ ticketId: ticket.id, direction: "read" });
      }
    } catch {
      // detail tiket tetap tampil walau percakapan gagal dimuat
    } finally {
      setLoading(false);
    }
  }, [ticket.id]);

  useEffect(() => {
    setLoading(true);
    setMessages([]);
    setText("");
    setError(null);
    void load();
  }, [load]);

  useEffect(() => {
    api
      .replyTemplates()
      .then((result) => setTemplates(result.items))
      .catch(() => setTemplates([]));
  }, []);

  useEffect(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<TicketMessageEventDetail>).detail;
      if (!detail?.ticketId || (detail.ticketId === ticket.id && detail.direction !== "read")) void load();
    };
    window.addEventListener(TICKET_MESSAGE_EVENT, onEvent);
    // Status kirim (menunggu → terkirim) diperbarui berkala selama ada pesan yang belum terkirim.
    const pending = messages.some((item) => item.direction === "out" && (item.delivery === "pending" || item.delivery === "sending"));
    const timer = pending ? window.setInterval(() => void load(), 4000) : undefined;
    return () => {
      window.removeEventListener(TICKET_MESSAGE_EVENT, onEvent);
      if (timer) window.clearInterval(timer);
    };
  }, [ticket.id, load, messages]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages.length]);

  async function applyTemplate(template: ReplyTemplate) {
    const polsek = await unitName();
    const filled = renderTemplate(template.body, {
      nama: ticket.reporter.name && ticket.reporter.name !== "Belum diisi" ? ticket.reporter.name : "",
      tiket: ticket.ticketNo,
      kategori: ticket.categoryLabel,
      status: STATUS_META[ticket.status]?.label ?? ticket.status,
      polsek
    }).replace(/\s{2,}/g, " ").replace(/ ,/g, ",");
    setText((current) => (current.trim() ? `${current.trimEnd()}\n\n${filled}` : filled));
    setTemplateId(template.id);
  }

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    try {
      await api.sendTicketMessage(ticket.id, body, templateId);
      setText("");
      setTemplateId(undefined);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Gagal mengirim pesan.");
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <div className="ticket-chat">
      <div className="detail-section-title chat-title">
        <span>
          <MessageSquareText size={13} /> Percakapan WhatsApp
        </span>
        {operatorMode ? <span className="chat-mode">Mode aduan langsung</span> : null}
      </div>

      <div className="chat-list" ref={listRef}>
        {loading ? (
          <div className="chat-empty">
            <Loader2 size={14} className="spin" /> Memuat percakapan...
          </div>
        ) : messages.length === 0 ? (
          <div className="chat-empty">
            Belum ada percakapan. {canReply ? "Pesan yang dikirim dari sini masuk ke WhatsApp pelapor." : ""}
          </div>
        ) : (
          messages.map((message) => (
            <div key={message.id} className={`chat-msg is-${message.direction} ${message.kind === "auto" ? "is-auto" : ""}`}>
              <div className="chat-bubble">
                {message.kind === "media" && message.mediaCount > 0 ? (
                  <span className="chat-attach">
                    <Paperclip size={12} /> {message.mediaCount} lampiran (lihat bagian Media)
                  </span>
                ) : null}
                <span className="chat-text">{message.body}</span>
              </div>
              <div className="chat-meta">
                {message.direction === "in" ? (
                  <span>{ticket.reporter.name !== "Belum diisi" ? ticket.reporter.name : "Pelapor"}</span>
                ) : message.kind === "auto" ? (
                  <span>
                    <Bot size={11} /> Otomatis
                  </span>
                ) : (
                  <span>{message.officerName ?? "Operator"}</span>
                )}
                <span>· {TIME.format(new Date(message.createdAt))}</span>
                <DeliveryIcon message={message} />
              </div>
            </div>
          ))
        )}
      </div>

      {canReply ? (
        <div className="chat-composer">
          {templates.length > 0 ? (
            <div className="chat-templates" aria-label="Template balasan">
              {templates.map((template) => (
                <button key={template.id} type="button" className="chat-template" onClick={() => void applyTemplate(template)} title={template.body}>
                  {template.title}
                </button>
              ))}
            </div>
          ) : null}
          <textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            rows={3}
            maxLength={2000}
            placeholder="Tulis balasan untuk pelapor, atau pilih template di atas..."
          />
          {error ? <div className="chat-error">{error}</div> : null}
          <div className="chat-actions">
            <span className="fine-print">Ctrl+Enter untuk kirim · dikirim lewat nomor WhatsApp bot</span>
            <button className="btn btn-primary" type="button" onClick={() => void send()} disabled={sending || !text.trim()}>
              {sending ? <Loader2 size={14} className="spin" /> : <Send size={14} />} Kirim
            </button>
          </div>
        </div>
      ) : blocked && !loading ? (
        <div className="chat-blocked">{blocked}</div>
      ) : null}
    </div>
  );
}
