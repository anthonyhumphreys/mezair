export const MCP_SCOPE = 'jobs:read';
const CODE_LIFETIME_MS = 5 * 60_000;
const ACCESS_LIFETIME_MS = 5 * 60_000;

export interface McpRegistration {
  clientId: string;
  redirectUri: string;
  resource: URL;
}

interface Grant {
  id: string;
  accountId: string;
  workspaceId: string;
}

// Repeat the binding and lifecycle predicates inside every credential change
// so a grant revoked or an account relinked during the DO lookup cannot mint.
const ELIGIBLE = `WITH eligible AS (
  SELECT g.id FROM mcp_oauth_grants g
  JOIN billing_accounts b ON b.id = g.billing_account_id
    AND b.sync_account_id = g.sync_account_id AND b.generation = g.account_generation
  WHERE b.lifecycle = 'active' AND g.revoked_at IS NULL AND g.expires_at > ?
    AND g.client_id = ? AND g.redirect_uri = ? AND g.resource = ? AND g.scope = ?
)`;

const CREDENTIAL_PREDICATES = {
  setup: 'setup_secret_hash = ? AND setup_consumed_at IS NULL AND setup_expires_at > ?',
  code: 'code_hash = ? AND code_challenge = ? AND code_expires_at > ?',
  access: 'access_token_hash = ? AND access_expires_at > ?',
  refresh: `id IN (
    SELECT id FROM mcp_oauth_grants WHERE refresh_token_hash = ?
    UNION ALL SELECT grant_id FROM mcp_oauth_spent_refresh WHERE token_hash = ?
  )`,
} as const;

interface TokenHashes {
  access: string;
  refresh: string;
}

export class McpGrantStore {
  constructor(
    private readonly db: D1Database,
    private readonly registration: McpRegistration,
  ) {}

  private statement(sql: string, now: number, ...values: (string | number)[]): D1PreparedStatement {
    return this.db.prepare(`${ELIGIBLE} ${sql}`).bind(
      now, this.registration.clientId, this.registration.redirectUri,
      this.registration.resource.href, MCP_SCOPE, ...values,
    );
  }

  find(credential: keyof typeof CREDENTIAL_PREDICATES, now: number, ...values: (string | number)[]) {
    return this.statement(
      `SELECT id, sync_account_id AS accountId, workspace_id AS workspaceId
       FROM mcp_oauth_grants WHERE id IN (SELECT id FROM eligible)
       AND ${CREDENTIAL_PREDICATES[credential]}`,
      now, ...values,
    ).first<Grant>();
  }

  async authorize(id: string, setupHash: string, challenge: string, codeHash: string, now: number) {
    const result = await this.statement(
      `UPDATE mcp_oauth_grants SET setup_consumed_at = ?,
         code_hash = ?, code_challenge = ?, code_expires_at = MIN(expires_at, ?)
       WHERE id = ? AND id IN (SELECT id FROM eligible) AND ${CREDENTIAL_PREDICATES.setup}`,
      now, now, codeHash, challenge, now + CODE_LIFETIME_MS, id, setupHash, now,
    ).run();
    return result.meta.changes === 1;
  }

  async exchange(id: string, codeHash: string, challenge: string, tokens: TokenHashes, now: number) {
    const row = await this.statement(
      `UPDATE mcp_oauth_grants SET code_hash = NULL, code_challenge = NULL, code_expires_at = NULL,
         access_token_hash = ?, access_expires_at = MIN(expires_at, ?), refresh_token_hash = ?
       WHERE id = ? AND id IN (SELECT id FROM eligible) AND ${CREDENTIAL_PREDICATES.code}
       RETURNING access_expires_at`,
      now, tokens.access, now + ACCESS_LIFETIME_MS, tokens.refresh, id, codeHash, challenge, now,
    ).first<{ access_expires_at: number }>();
    return row?.access_expires_at ?? null;
  }

  async rotate(id: string, presented: string, tokens: TokenHashes, now: number) {
    // D1 batch is transactional. The new hash identifies the winning rotation.
    // A concurrent or later use of a spent hash revokes that whole grant.
    const [rotation] = await this.db.batch<{ access_expires_at: number }>([
      this.statement(
        `UPDATE mcp_oauth_grants SET access_token_hash = ?, access_expires_at = MIN(expires_at, ?),
           refresh_token_hash = ?
         WHERE id = ? AND id IN (SELECT id FROM eligible) AND refresh_token_hash = ?
         RETURNING access_expires_at`,
        now, tokens.access, now + ACCESS_LIFETIME_MS, tokens.refresh, id, presented,
      ),
      this.db.prepare(
        `INSERT INTO mcp_oauth_spent_refresh (token_hash, grant_id)
         SELECT ?, id FROM mcp_oauth_grants WHERE id = ? AND refresh_token_hash = ?`,
      ).bind(presented, id, tokens.refresh),
      this.statement(
        `UPDATE mcp_oauth_grants SET revoked_at = ?
         WHERE id = ? AND id IN (SELECT id FROM eligible) AND refresh_token_hash <> ?
         AND EXISTS (
           SELECT 1 FROM mcp_oauth_spent_refresh WHERE token_hash = ? AND grant_id = ?
         )`,
        now, now, id, tokens.refresh, presented, id,
      ),
    ]);
    return rotation.results[0]?.access_expires_at ?? null;
  }
}
