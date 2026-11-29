-- Satu nomor bot bisa dipakai di banyak grup. Setiap grup memilih jenis aduan
-- yang diteruskan ke grup itu (JSON array kategori; "*" = semua jenis).
-- Grup URC lama tetap menerima semua jenis; grup lain tidak menerima apa pun
-- sampai jenis aduannya dipilih admin.
ALTER TABLE wa_groups ADD COLUMN categories TEXT NOT NULL DEFAULT '[]';
UPDATE wa_groups SET categories = '["*"]' WHERE purpose = 'urc';
