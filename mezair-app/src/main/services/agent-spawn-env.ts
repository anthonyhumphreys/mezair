import type { AgentProvider } from '../../shared/types.js';
import type { RemoteCredentialChoice } from '../../shared/remote-chat.js';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

// Provider CLI spawn environment (SESSION-01 audit, spec §7).
//
// Interactive provider processes (codex app-server, cursor-agent acp,
// codex exec) must not inherit the full host environment — ambient
// tokens (GH_TOKEN, AWS_*, MEZAIR_*, arbitrary user exports) would leak
// into agent subprocesses. The allowlist below keeps what a provider
// CLI legitimately needs:
//
//   - base session vars (PATH/HOME — codex reads ~/.codex via HOME)
//   - proxy vars (corporate egress)
//   - XDG/CODEX_HOME (provider config relocation)
//   - git transport (SSH_AUTH_SOCK, GIT_SSH*) — the local user's own
//     credentials, used intentionally for agent-driven git ops on the
//     user's device. A remote Mesh worker spawn uses a stricter env;
//     this list is for local interactive sessions only.
//   - provider credential vars — the target-local binding for the
//     provider being spawned (codex reads env_key from config.toml)
//
// Callers may pass explicit `extra` bindings for per-invocation values
// (e.g. OPENAI_API_KEY resolved from settings).

const AMBIENT_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'TERM',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'PROGRAMDATA',
  // Windows CLI discovery, profile directories and local application installs.
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'PATHEXT',
  '__CF_USER_TEXT_ENCODING',
] as const;

const NETWORK_ALLOWLIST = [
  // A managed worker trusts only its runtime-generated intercept CA.
  ...(process.env.MEZAIR_ENVIRONMENT_ID &&
  process.env.SSL_CERT_FILE === '/etc/cloudflare/certs/cloudflare-containers-ca.crt'
    ? [
        'SSL_CERT_FILE',
        'NODE_EXTRA_CA_CERTS',
        'GIT_SSL_CAINFO',
        'CODEX_CA_CERTIFICATE',
        'CURL_CA_BUNDLE',
      ]
    : []),
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
] as const;

const PROVIDER_CONFIG_ALLOWLIST = [
  'CODEX_HOME',
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_MODEL',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  // Devin CLI reads these for model + permission defaults (see `devin acp
  // --help`); they are provider config, not credentials.
  'DEVIN_MODEL',
  'DEVIN_REFUSAL_FALLBACK',
  'DEVIN_PERMISSION_MODE',
  'DEVIN_SANDBOX',
] as const;

const GIT_TRANSPORT_ALLOWLIST = [
  'SSH_AUTH_SOCK',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_EDITOR',
  'GIT_CONFIG_NOSYSTEM',
] as const;

const PROVIDER_CREDENTIAL_ALLOWLIST = [
  'OPENAI_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'CODEX_API_KEY',
  'CURSOR_API_KEY',
  // Devin CLI authenticates from `devin auth login` credentials or these
  // env vars (documented in devin-bridge.service.ts).
  'DEVIN_API_KEY',
  'WINDSURF_API_KEY',
] as const;

/**
 * Stricter env for remote-authored commands a Mesh worker executes
 * (FLOW-01 verification steps): ambient session + proxy vars only — no
 * provider credentials, no git transport credentials. The command list
 * comes from the job manifest, not the local user.
 */
export function meshExecEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...AMBIENT_ALLOWLIST, ...NETWORK_ALLOWLIST]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/** Preserve local Antigravity config paths without forwarding API keys or Git credentials. */
export function agySpawnEnv(): Record<string, string> {
  return cliLoginEnv();
}

/** Local CLI login via user configuration only, with no API keys or Git transport. */
export function cliLoginEnv(): Record<string, string> {
  const env = meshExecEnv();
  for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/**
 * Allowlisted environment for a local provider CLI spawn. Never spreads
 * `process.env`. `extra` wins over ambient values for explicit bindings.
 */
export function providerSpawnEnv(
  extra?: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [
    ...AMBIENT_ALLOWLIST,
    ...NETWORK_ALLOWLIST,
    ...PROVIDER_CONFIG_ALLOWLIST,
    ...GIT_TRANSPORT_ALLOWLIST,
    ...PROVIDER_CREDENTIAL_ALLOWLIST,
  ]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

/** Claude uses its own CLI login; unrelated providers' keys do not enter it. */
export function claudeSpawnEnv(): Record<string, string> {
  const env = providerSpawnEnv();
  for (const name of PROVIDER_CREDENTIAL_ALLOWLIST) delete env[name];
  if (process.platform !== 'win32') {
    const nativeBin = join(homedir(), '.local', 'bin');
    const searchPath = env.PATH || '/usr/bin:/bin';
    if (!searchPath.split(delimiter).includes(nativeBin)) {
      env.PATH = [searchPath, nativeBin].join(delimiter);
    }
  }
  return env;
}

const MESH_LOGIN_KEYS: Partial<Record<AgentProvider, readonly string[]>> = {
  codex: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  azure: ['AZURE_OPENAI_API_KEY'],
  cursor: ['CURSOR_API_KEY', 'XAI_API_KEY'],
  devin: ['DEVIN_API_KEY', 'WINDSURF_API_KEY'],
  llmgateway: ['LLMGATEWAY_API_KEY'],
};

/** The interactive Desktop environment also contains credentials for unrelated
 * providers and Git transports. Filter it at the last hop on both Mesh drivers.
 * Preserve separately granted application variables and driver-owned paths. */
export function meshProviderEnv(
  provider: AgentProvider,
  prepared: Readonly<Record<string, string>>,
  authMode: RemoteCredentialChoice = 'target-local',
  grants?: Readonly<Record<string, string>>,
): Record<string, string> {
  const env = { ...prepared };
  for (const key of [
    ...GIT_TRANSPORT_ALLOWLIST,
    ...PROVIDER_CREDENTIAL_ALLOWLIST,
    'GIT_ASKPASS',
    'SSH_ASKPASS',
    'XAI_API_KEY',
    'LLMGATEWAY_API_KEY',
  ])
    delete env[key];
  delete env.CLAUDE_CONFIG_DIR;
  delete env.ANTHROPIC_MODEL;
  if (provider === 'devin' || provider === 'cursor') delete env.CODEX_HOME;
  if (provider !== 'devin' || authMode !== 'target-local') {
    for (const key of PROVIDER_CONFIG_ALLOWLIST) if (key.startsWith('DEVIN_')) delete env[key];
  }
  if (authMode === 'target-local') {
    for (const key of MESH_LOGIN_KEYS[provider] ?? []) {
      if (prepared[key]) env[key] = prepared[key];
    }
  } else if (authMode === 'openai-api-key') {
    if (!grants?.OPENAI_API_KEY?.trim()) throw new Error('openai-api-key-missing');
    env.OPENAI_API_KEY = grants.OPENAI_API_KEY;
  } else if (authMode === 'cloud-provider') {
    if (provider === 'devin') throw new Error('Devin is retired from Cloud Agents.');
    if (provider === 'cursor')
      throw new Error('Grok Build worker credentials are restricted to the SDK.');
    const key = MESH_LOGIN_KEYS[provider]?.[0];
    if (!key || !grants?.[key]?.trim()) throw new Error('worker-provider-key-missing');
    env[key] = grants[key];
  }
  return env;
}
