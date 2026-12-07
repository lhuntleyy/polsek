-- Percakapan aduan: pesan masuk dari pelapor (mode aduan langsung) dan
-- balasan operator yang dikirim lewat dashboard.
CREATE TABLE IF NOT EXISTS ticket_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  body TEXT NOT NULL DEFAULT '',
  media_count INTEGER NOT NULL DEFAULT 0,
  officer_id TEXT REFERENCES officers(id) ON DELETE SET NULL,
  outbox_id TEXT,
  wa_message_id TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ticket_messages_ticket ON ticket_messages(ticket_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ticket_messages_unread ON ticket_messages(direction, read_at);
