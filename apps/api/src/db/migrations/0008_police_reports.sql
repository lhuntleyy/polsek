-- Laporan Polisi (LP) Model A/B yang dibuat di dashboard dan dicetak/di-PDF-kan.
-- Isi lengkap (identitas pelapor/korban/saksi, NIK, uraian) disimpan terenkripsi
-- di data_enc (AES-256-GCM, kunci SIGAP_PHONE_KEY). Kolom lain hanya untuk
-- daftar & pencarian.
CREATE TABLE IF NOT EXISTS police_reports (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  report_no TEXT NOT NULL,
  ticket_id TEXT REFERENCES tickets(id) ON DELETE SET NULL,
  reporter_name TEXT NOT NULL,
  incident TEXT NOT NULL DEFAULT '',
  incident_at TEXT,
  data_enc TEXT NOT NULL,
  created_by TEXT REFERENCES officers(id),
  updated_by TEXT REFERENCES officers(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_police_reports_no ON police_reports(unit_id, report_no);
CREATE INDEX IF NOT EXISTS idx_police_reports_created ON police_reports(unit_id, created_at);
