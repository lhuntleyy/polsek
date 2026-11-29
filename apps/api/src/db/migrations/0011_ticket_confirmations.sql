-- Konfirmasi "apakah aduan sudah tertangani?" ke pelapor (otomatis 12 jam
-- setelah OTW, atau manual via tombol eskalasi) dan ke anggota yang menanggapi
-- (hanya via tombol). Jawaban IYA/TIDAK dibaca dari chat WhatsApp.
CREATE TABLE IF NOT EXISTS ticket_confirmations (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  target_jid TEXT,
  target_role TEXT NOT NULL,
  officer_id TEXT REFERENCES officers(id),
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  expires_at TEXT,
  answered_at TEXT,
  answer_text TEXT,
  created_by TEXT REFERENCES officers(id)
);
CREATE INDEX IF NOT EXISTS idx_confirmations_ticket ON ticket_confirmations(ticket_id, target_role);
CREATE INDEX IF NOT EXISTS idx_confirmations_pending ON ticket_confirmations(status, target_jid);
