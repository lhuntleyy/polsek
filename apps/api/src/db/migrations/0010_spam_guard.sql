-- Deteksi spam laporan darurat: sinyal per pelapor, blokir otomatis yang bisa
-- kedaluwarsa, dan titik reset (setelah dibuka blokir, riwayat lama tidak dihitung).
CREATE TABLE IF NOT EXISTS spam_signals (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES reporters(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_spam_signals_reporter ON spam_signals(reporter_id, created_at);

ALTER TABLE reporters ADD COLUMN blocked_until TEXT;
ALTER TABLE reporters ADD COLUMN spam_reset_at TEXT;
