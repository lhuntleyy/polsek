-- Laporan Kegiatan: daftar JENIS KEGIATAN dan DIVISI / UNIT yang diatur admin (CRUD di menu Sistem).
-- Opsi yang sudah dipakai laporan tidak dihapus permanen, hanya dinonaktifkan (active = 0)
-- agar laporan lama tetap menampilkan namanya.
CREATE TABLE IF NOT EXISTS activity_options (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('jenis', 'divisi')),
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_options_kind ON activity_options(unit_id, kind, active, sort_order);

INSERT OR IGNORE INTO activity_options (id, unit_id, kind, name, sort_order, active, created_at, updated_at) VALUES
  ('jenis-patroli', 'unit_main', 'jenis', 'Patroli', 10, 1, datetime('now'), datetime('now')),
  ('jenis-sambang', 'unit_main', 'jenis', 'Sambang / DDS', 20, 1, datetime('now'), datetime('now')),
  ('jenis-gatur', 'unit_main', 'jenis', 'Pengaturan Lalu Lintas', 30, 1, datetime('now'), datetime('now')),
  ('jenis-pam', 'unit_main', 'jenis', 'Pengamanan', 40, 1, datetime('now'), datetime('now')),
  ('jenis-penyuluhan', 'unit_main', 'jenis', 'Penyuluhan / Sosialisasi', 50, 1, datetime('now'), datetime('now')),
  ('jenis-curhat', 'unit_main', 'jenis', 'Jumat Curhat', 60, 1, datetime('now'), datetime('now')),
  ('jenis-baksos', 'unit_main', 'jenis', 'Bakti Sosial', 70, 1, datetime('now'), datetime('now')),
  ('jenis-apel', 'unit_main', 'jenis', 'Apel', 80, 1, datetime('now'), datetime('now')),
  ('jenis-rapat', 'unit_main', 'jenis', 'Rapat / Anev', 90, 1, datetime('now'), datetime('now')),
  ('jenis-kunjungan', 'unit_main', 'jenis', 'Kunjungan', 100, 1, datetime('now'), datetime('now')),
  ('divisi-spkt', 'unit_main', 'divisi', 'SPKT', 10, 1, datetime('now'), datetime('now')),
  ('divisi-samapta', 'unit_main', 'divisi', 'Unit Samapta', 20, 1, datetime('now'), datetime('now')),
  ('divisi-binmas', 'unit_main', 'divisi', 'Unit Binmas', 30, 1, datetime('now'), datetime('now')),
  ('divisi-reskrim', 'unit_main', 'divisi', 'Unit Reskrim', 40, 1, datetime('now'), datetime('now')),
  ('divisi-intelkam', 'unit_main', 'divisi', 'Unit Intelkam', 50, 1, datetime('now'), datetime('now')),
  ('divisi-lantas', 'unit_main', 'divisi', 'Unit Lantas', 60, 1, datetime('now'), datetime('now')),
  ('divisi-humas', 'unit_main', 'divisi', 'Si Humas', 70, 1, datetime('now'), datetime('now')),
  ('divisi-umum', 'unit_main', 'divisi', 'Si Umum', 80, 1, datetime('now'), datetime('now')),
  ('divisi-propam', 'unit_main', 'divisi', 'Si Propam', 90, 1, datetime('now'), datetime('now')),
  ('divisi-pimpinan', 'unit_main', 'divisi', 'Pimpinan', 100, 1, datetime('now'), datetime('now'));

ALTER TABLE activity_reports ADD COLUMN jenis_id TEXT;
ALTER TABLE activity_reports ADD COLUMN divisi_id TEXT;
CREATE INDEX IF NOT EXISTS idx_activity_reports_jenis ON activity_reports(jenis_id);
CREATE INDEX IF NOT EXISTS idx_activity_reports_divisi ON activity_reports(divisi_id);
