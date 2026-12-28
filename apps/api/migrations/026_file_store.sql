-- Uploaded files kept in PostgreSQL (STORAGE_BACKEND=db), for hosts without a lasting disk.
-- Read and written only through the owner connection with signed links, like files on disk:
-- nothing is granted to campus_app.
CREATE TABLE stored_file (
  key text PRIMARY KEY CHECK (key ~ '^[a-f0-9]{2}/[a-f0-9]{40}$'),
  mime text NOT NULL CHECK (mime IN ('application/pdf', 'image/jpeg', 'image/png')),
  bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
