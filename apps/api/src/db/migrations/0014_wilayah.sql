-- Data wilayah (demografi per kelurahan/desa) hasil sinkronisasi spreadsheet.
-- Angka agregat disimpan terbuka; kontak (TOGA, sekolah, tempat ibadah) terenkripsi.
CREATE TABLE IF NOT EXISTS wilayah_desa (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  jenis TEXT NOT NULL DEFAULT 'desa',
  kecamatan TEXT NOT NULL,
  source_name TEXT NOT NULL,
  luas TEXT,
  rt INTEGER,
  rw INTEGER,
  kk INTEGER,
  laki INTEGER,
  perempuan INTEGER,
  total INTEGER,
  lansia INTEGER,
  balita INTEGER,
  ibu_hamil INTEGER,
  fasilitas_json TEXT NOT NULL DEFAULT '{}',
  counts_json TEXT NOT NULL DEFAULT '{}',
  warnings_json TEXT NOT NULL DEFAULT '[]',
  contacts_enc TEXT,
  region_id TEXT REFERENCES regions(id) ON DELETE SET NULL,
  synced_at TEXT NOT NULL,
  UNIQUE (unit_id, key)
);
CREATE INDEX IF NOT EXISTS idx_wilayah_desa_kecamatan ON wilayah_desa(unit_id, kecamatan, name);
