-- Laporan Kegiatan: titik koordinat, nama daerah (alamat lengkap), dan link maps.
ALTER TABLE activity_reports ADD COLUMN lat REAL;
ALTER TABLE activity_reports ADD COLUMN lng REAL;
ALTER TABLE activity_reports ADD COLUMN nama_daerah TEXT;
ALTER TABLE activity_reports ADD COLUMN link_maps TEXT;
