-- Jenis user dinamis. Setiap jenis memakai salah satu hak akses dasar (role)
-- bawaan; visibilitas menu diatur per jenis user. Jenis bawaan memakai ID = role
-- sehingga pengaturan menu lama (menu_hidden per role) tetap berlaku.
CREATE TABLE IF NOT EXISTS user_types (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL,
  name TEXT NOT NULL,
  base_role TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_types_unit ON user_types(unit_id, sort_order);

INSERT OR IGNORE INTO user_types (id, unit_id, name, base_role, is_system, sort_order, created_at, updated_at) VALUES
  ('piket', 'unit_main', 'Piket SPKT', 'piket', 1, 10, datetime('now'), datetime('now')),
  ('urc', 'unit_main', 'URC / Patroli', 'urc', 1, 20, datetime('now'), datetime('now')),
  ('bhabin', 'unit_main', 'Bhabinkamtibmas', 'bhabin', 1, 30, datetime('now'), datetime('now')),
  ('pawas', 'unit_main', 'Pawas', 'pawas', 1, 40, datetime('now'), datetime('now')),
  ('kapolsek', 'unit_main', 'Kapolsek', 'kapolsek', 1, 50, datetime('now'), datetime('now')),
  ('admin', 'unit_main', 'Admin', 'admin', 1, 60, datetime('now'), datetime('now'));

ALTER TABLE officers ADD COLUMN user_type_id TEXT REFERENCES user_types(id) ON DELETE SET NULL;
UPDATE officers SET user_type_id = role WHERE user_type_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_officers_user_type ON officers(user_type_id);
