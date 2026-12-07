-- Laporan Kegiatan: jam mulai & jam selesai (format HH:MM, waktu unit).
ALTER TABLE activity_reports ADD COLUMN jam_mulai TEXT;
ALTER TABLE activity_reports ADD COLUMN jam_selesai TEXT;
