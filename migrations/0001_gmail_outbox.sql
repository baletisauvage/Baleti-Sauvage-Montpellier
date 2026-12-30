-- Isolated tables; never overwrite existing project data.
CREATE TABLE IF NOT EXISTS gmail_batches (
  id TEXT PRIMARY KEY,
  owner_hash TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('staging','active','failed')),
  activation_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS gmail_batches_expiry ON gmail_batches(expires_at);
CREATE INDEX IF NOT EXISTS gmail_batches_owner ON gmail_batches(owner_hash,state,expires_at);
CREATE TABLE IF NOT EXISTS gmail_files (
  id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL REFERENCES gmail_batches(id),
  original_name TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size>0 AND size<=52428800),
  sha1 TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','uploading','uploaded','failed')),
  b2_id TEXT,
  token_hash TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS gmail_files_batch ON gmail_files(batch_id);
