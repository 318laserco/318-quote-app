-- Phase 1: quote drafts. Each row is one reply an employee reviews; nothing is sent from here.
-- result_json holds customer prices and review flags only, never supplier costs or margins.

CREATE TABLE quote_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id),
  customer_name TEXT NOT NULL DEFAULT '',
  customer_email TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  customer_message TEXT NOT NULL DEFAULT '',
  request_json TEXT NOT NULL,
  result_json TEXT NOT NULL,
  draft_text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('needs_review', 'ready', 'approved', 'rejected')),
  decided_at INTEGER,
  decided_by INTEGER REFERENCES users(id)
);
CREATE INDEX quote_drafts_created_idx ON quote_drafts(created_at DESC);

-- An approved or rejected draft is final: its text and prices can no longer change.
CREATE TRIGGER quote_drafts_final BEFORE UPDATE ON quote_drafts
WHEN OLD.status IN ('approved', 'rejected')
BEGIN
  SELECT RAISE(ABORT, 'quote draft is already decided');
END;
