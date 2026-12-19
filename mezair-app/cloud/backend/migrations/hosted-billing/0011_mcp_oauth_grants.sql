-- Hosted read-only MCP pilot. All timestamps are Unix epoch milliseconds.
-- The operator supplies the immutable binding and the hashed setup secret.
CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
  id TEXT PRIMARY KEY NOT NULL,
  billing_account_id TEXT NOT NULL REFERENCES billing_accounts(id),
  sync_account_id TEXT NOT NULL,
  account_generation INTEGER NOT NULL,
  workspace_id TEXT NOT NULL CHECK (length(trim(workspace_id)) > 0),
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  resource TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope = 'jobs:read'),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at AND expires_at <= created_at + 604800000),
  revoked_at INTEGER,
  setup_secret_hash TEXT NOT NULL UNIQUE,
  setup_expires_at INTEGER NOT NULL CHECK (
    setup_expires_at > created_at AND setup_expires_at <= created_at + 900000
    AND setup_expires_at <= expires_at
  ),
  setup_consumed_at INTEGER,
  code_hash TEXT UNIQUE,
  code_challenge TEXT,
  code_expires_at INTEGER,
  access_token_hash TEXT UNIQUE,
  access_expires_at INTEGER,
  refresh_token_hash TEXT UNIQUE
);

-- Retain spent refresh hashes for the life of the grant to detect reuse.
CREATE TABLE IF NOT EXISTS mcp_oauth_spent_refresh (
  token_hash TEXT PRIMARY KEY NOT NULL,
  grant_id TEXT NOT NULL REFERENCES mcp_oauth_grants(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_mcp_oauth_spent_refresh_grant
  ON mcp_oauth_spent_refresh (grant_id);
