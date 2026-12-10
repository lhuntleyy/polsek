import { useEffect, useState } from "react";
import { api } from "./api";

/** Event window yang dipicu App saat SSE "ticket.message" diterima. */
export const TICKET_MESSAGE_EVENT = "sigap:ticket-message";

export interface TicketMessageEventDetail {
  ticketId?: string;
  direction?: "in" | "out" | "read";
}

export function emitTicketMessage(detail: TicketMessageEventDetail): void {
  window.dispatchEvent(new CustomEvent<TicketMessageEventDetail>(TICKET_MESSAGE_EVENT, { detail }));
}

/** Jumlah pesan pelapor yang belum dibaca per tiket (ikut diperbarui real-time). */
export function useUnreadMessages(): Record<string, number> {
  const [counts, setCounts] = useState<Record<string, number>>({});
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const load = () => {
      api
        .unreadTicketMessages()
        .then((result) => {
          if (!cancelled) setCounts(result.counts);
        })
        .catch(() => undefined);
    };
    const onEvent = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(load, 250);
    };
    load();
    window.addEventListener(TICKET_MESSAGE_EVENT, onEvent);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.removeEventListener(TICKET_MESSAGE_EVENT, onEvent);
    };
  }, []);
  return counts;
}

function greeting(date = new Date()): string {
  const hour = date.getHours();
  if (hour < 11) return "pagi";
  if (hour < 15) return "siang";
  if (hour < 18) return "sore";
  return "malam";
}

export interface TemplateVars {
  nama: string;
  tiket: string;
  kategori: string;
  status: string;
  polsek: string;
}

/** Ganti {nama}, {tiket}, {kategori}, {status}, {polsek}, {waktu} di template balasan. */
export function renderTemplate(body: string, vars: TemplateVars): string {
  const values: Record<string, string> = { ...vars, waktu: greeting() };
  return body.replace(/\{(nama|tiket|kategori|status|polsek|waktu)\}/gi, (_, key: string) => values[key.toLowerCase()] ?? "");
}

export const TEMPLATE_VARIABLES = ["{nama}", "{tiket}", "{kategori}", "{status}", "{polsek}", "{waktu}"];

/** Event window yang dipicu App saat SSE "deletion.updated" diterima (permintaan hapus berubah). */
export const DELETION_EVENT = "sigap:deletion-updated";
