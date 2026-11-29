-- LP: kelurahan/desa TKP (dari daftar wilayah/polygon) dan jenis kejahatan,
-- disimpan sebagai kolom terbuka (tidak terenkripsi) untuk laporan pemetaan LP.
ALTER TABLE police_reports ADD COLUMN region_id TEXT REFERENCES regions(id);
ALTER TABLE police_reports ADD COLUMN crime_type TEXT;
CREATE INDEX IF NOT EXISTS idx_police_reports_region ON police_reports(unit_id, region_id, crime_type);
