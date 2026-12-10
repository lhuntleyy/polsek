-- Persetujuan penghapusan data. Setiap penghapusan tercatat di sini:
-- dari admin (atau Kapolsek bila diizinkan) langsung disetujui; dari role lain
-- menunggu persetujuan (pending) sampai disetujui/ditolak.
CREATE TABLE IF NOT EXISTS deletion_requests (
  id TEXT PRIMARY KEY,
  unit_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  label TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'failed')),
  requested_by TEXT REFERENCES officers(id) ON DELETE SET NULL,
  requested_at TEXT NOT NULL,
  decided_by TEXT REFERENCES officers(id) ON DELETE SET NULL,
  decided_at TEXT,
  decision_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_status ON deletion_requests(unit_id, status, requested_at);
-- Satu permintaan aktif per data.
CREATE UNIQUE INDEX IF NOT EXISTS idx_deletion_requests_pending
  ON deletion_requests(entity, entity_id) WHERE status = 'pending';
