-- Jenis dokumen laporan: 'lp' (Laporan Polisi Model A/B, tindak pidana) atau
-- 'kehilangan_orang' (Surat Tanda Penerimaan Laporan Kehilangan Orang/Keluarga).
ALTER TABLE police_reports ADD COLUMN kind TEXT NOT NULL DEFAULT 'lp';
