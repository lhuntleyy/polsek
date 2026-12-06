-- Laporan Kegiatan: KEGIATAN, LOKASI, HARI/TGL, DOKUMENTASI (foto), DETAIL KEGIATAN.
CREATE TABLE IF NOT EXISTS activity_reports (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  kegiatan TEXT NOT NULL,
  lokasi TEXT NOT NULL,
  tanggal TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES officers(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES officers(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_reports_tanggal ON activity_reports(unit_id, tanggal, created_at);

-- Foto dokumentasi. report_id NULL = baru diunggah (belum disimpan ke laporan).
CREATE TABLE IF NOT EXISTS activity_photos (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  report_id TEXT REFERENCES activity_reports(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  thumb_path TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES officers(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_photos_report ON activity_photos(report_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_activity_photos_staged ON activity_photos(created_at) WHERE report_id IS NULL;
