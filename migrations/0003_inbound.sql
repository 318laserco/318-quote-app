-- Automatic drafting: messages read from the inbox, Messenger and Google Voice texts (via email),
-- and where each draft came from. Nothing here sends anything.

ALTER TABLE quote_drafts ADD COLUMN channel TEXT NOT NULL DEFAULT 'manual' CHECK (channel IN ('manual', 'email', 'messenger', 'sms'));
ALTER TABLE quote_drafts ADD COLUMN source_link TEXT NOT NULL DEFAULT '';

-- One row per customer message seen. Bodies are untrusted customer text, kept for the employee and the AI reading.
CREATE TABLE inbound_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL CHECK (channel IN ('email', 'messenger', 'sms')),
  external_id TEXT NOT NULL,
  thread_key TEXT NOT NULL,
  sender_name TEXT NOT NULL DEFAULT '',
  sender_address TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  received_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'skipped', 'not_quote', 'drafted', 'failed')),
  note TEXT NOT NULL DEFAULT '',
  draft_id INTEGER REFERENCES quote_drafts(id),
  processed_at INTEGER,
  UNIQUE (channel, external_id)
);
CREATE INDEX inbound_status_idx ON inbound_messages(status, channel, received_at);
CREATE INDEX inbound_received_idx ON inbound_messages(received_at DESC);

-- Small key/value store for sync positions (Microsoft Graph delta links, start times).
CREATE TABLE sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
