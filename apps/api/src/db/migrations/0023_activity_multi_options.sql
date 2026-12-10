-- Laporan Kegiatan: JENIS KEGIATAN & DIVISI / UNIT boleh lebih dari satu per laporan.
-- Kolom lama activity_reports.jenis_id / divisi_id tetap ada (berisi pilihan pertama)
-- agar kompatibel, tetapi sumber data utamanya tabel ini.
CREATE TABLE IF NOT EXISTS activity_report_options (
  report_id TEXT NOT NULL REFERENCES activity_reports(id) ON DELETE CASCADE,
  option_id TEXT NOT NULL REFERENCES activity_options(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('jenis', 'divisi')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (report_id, option_id)
);
CREATE INDEX IF NOT EXISTS idx_activity_report_options_option ON activity_report_options(option_id);

INSERT OR IGNORE INTO activity_report_options (report_id, option_id, kind, sort_order)
  SELECT r.id, r.jenis_id, 'jenis', 0 FROM activity_reports r JOIN activity_options o ON o.id = r.jenis_id;
INSERT OR IGNORE INTO activity_report_options (report_id, option_id, kind, sort_order)
  SELECT r.id, r.divisi_id, 'divisi', 0 FROM activity_reports r JOIN activity_options o ON o.id = r.divisi_id;
