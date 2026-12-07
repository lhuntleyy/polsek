-- Laporan Kegiatan: daftar personel pelaksana tugas (teks bebas, tidak terhubung ke akun).
ALTER TABLE activity_reports ADD COLUMN personel_json TEXT NOT NULL DEFAULT '[]';
