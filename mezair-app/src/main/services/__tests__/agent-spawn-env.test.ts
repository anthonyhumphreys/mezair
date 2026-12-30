import { afterEach, describe, expect, it } from 'vitest';
import { claudeSpawnEnv, meshProviderEnv, providerSpawnEnv } from '../agent-spawn-env.js';

const STASHED: Record<string, string | undefined> = {};
const VARS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'PATHEXT',
  'GH_TOKEN',
  'AWS_SECRET_ACCESS_KEY',
  'MEZAIR_INTERNAL_TOKEN',
  'SSH_AUTH_SOCK',
  'OPENAI_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'CODEX_HOME',
  'HTTPS_PROXY',
  'OTEL_SDK_DISABLED',
  'WINDSURF_API_KEY',
  'DEVIN_API_KEY',
  'DEVIN_MODEL',
];

function stash() {
  for (const name of VARS) STASHED[name] = process.env[name];
}
function restore() {
  for (const name of VARS) {
    if (STASHED[name] === undefined) delete process.env[name];
    else process.env[name] = STASHED[name];
  }
}

describe('providerSpawnEnv', () => {
  afterEach(restore);

  it("keeps Claude on its local login and excludes other providers' API keys", () => {
    stash();
    process.env.OPENAI_API_KEY = 'unrelated-openai-key';
    process.env.WINDSURF_API_KEY = 'unrelated-devin-key';
    const env = claudeSpawnEnv();
    expect(env.HOME).toBe(process.env.HOME);
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.WINDSURF_API_KEY).toBeUndefined();
  });

  it('keeps base session vars and drops ambient credentials', () => {
    stash();
    process.env.USERPROFILE = 'C:\\Users\\dev';
    process.env.APPDATA = 'C:\\Users\\dev\\AppData\\Roaming';
    process.env.LOCALAPPDATA = 'C:\\Users\\dev\\AppData\\Local';
    process.env.PATHEXT = '.COM;.EXE;.BAT;.CMD';
    process.env['GH_TOKEN'] = 'gh-secret';
    process.env['AWS_SECRET_ACCESS_KEY'] = 'aws-secret';
    process.env['MEZAIR_INTERNAL_TOKEN'] = 'mezair-secret';
    const env = providerSpawnEnv();
    expect(env['PATH']).toBe(process.env['PATH']);
    expect(env['HOME']).toBe(process.env['HOME']);
    for (const key of ['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PATHEXT'])
      expect(env[key]).toBe(process.env[key]);
    expect(env['GH_TOKEN']).toBeUndefined();
    expect(env['AWS_SECRET_ACCESS_KEY']).toBeUndefined();
    expect(env['MEZAIR_INTERNAL_TOKEN']).toBeUndefined();
  });

  it('passes provider credential vars as target-local bindings', () => {
    stash();
    process.env['OPENAI_API_KEY'] = 'sk-openai';
    process.env['AZURE_OPENAI_API_KEY'] = 'azure-key';
    const env = providerSpawnEnv();
    expect(env['OPENAI_API_KEY']).toBe('sk-openai');
    expect(env['AZURE_OPENAI_API_KEY']).toBe('azure-key');
  });

  it('keeps git transport and provider config vars', () => {
    stash();
    process.env['SSH_AUTH_SOCK'] = '/tmp/ssh-agent.sock';
    process.env['CODEX_HOME'] = '/tmp/codex-home';
    process.env['HTTPS_PROXY'] = 'http://proxy:8080';
    const env = providerSpawnEnv();
    expect(env['SSH_AUTH_SOCK']).toBe('/tmp/ssh-agent.sock');
    expect(env['CODEX_HOME']).toBe('/tmp/codex-home');
    expect(env['HTTPS_PROXY']).toBe('http://proxy:8080');
  });

  it('passes Devin credential and config vars the CLI documents (H15)', () => {
    stash();
    process.env['WINDSURF_API_KEY'] = 'windsurf-key';
    process.env['DEVIN_API_KEY'] = 'devin-key';
    process.env['DEVIN_MODEL'] = 'swe-2-max';
    const env = providerSpawnEnv();
    expect(env['WINDSURF_API_KEY']).toBe('windsurf-key');
    expect(env['DEVIN_API_KEY']).toBe('devin-key');
    expect(env['DEVIN_MODEL']).toBe('swe-2-max');
  });

  it('lets explicit bindings win and undefined remove a var', () => {
    stash();
    process.env['OTEL_SDK_DISABLED'] = 'false';
    const env = providerSpawnEnv({
      OTEL_SDK_DISABLED: 'true',
      HTTPS_PROXY: undefined,
    });
    expect(env['OTEL_SDK_DISABLED']).toBe('true');
    expect(env['HTTPS_PROXY']).toBeUndefined();
  });
});

describe('Mesh provider credential boundaries', () => {
  const target = {
    PATH: '/bin',
    HOME: '/user',
    HTTPS_PROXY: 'https://proxy.example',
    SSH_AUTH_SOCK: 'agent',
    GIT_SSH_COMMAND: 'ssh',
    GIT_ASKPASS: 'ask',
    CLAUDE_CONFIG_DIR: '/personal/claude',
    CODEX_HOME: '/personal/codex',
    OPENAI_API_KEY: 'local-openai',
    CODEX_API_KEY: 'local-codex',
    AZURE_OPENAI_API_KEY: 'local-azure',
    DEVIN_API_KEY: 'local-devin',
    WINDSURF_API_KEY: 'local-windsurf',
    LLMGATEWAY_API_KEY: 'local-llm',
    CURSOR_API_KEY: 'local-cursor',
    XAI_API_KEY: 'local-grok',
  };
  it.each([
    ['codex', ['CODEX_API_KEY', 'OPENAI_API_KEY']],
    ['azure', ['AZURE_OPENAI_API_KEY']],
    ['openai', ['OPENAI_API_KEY']],
    ['devin', ['DEVIN_API_KEY', 'WINDSURF_API_KEY']],
    ['llmgateway', ['LLMGATEWAY_API_KEY']],
    ['cursor', ['CURSOR_API_KEY', 'XAI_API_KEY']],
  ] as const)('keeps only %s login keys on the selected trusted device', (provider, expected) => {
    const env = meshProviderEnv(provider, target);
    expect(
      Object.keys(env)
        .filter((key) => key.endsWith('_API_KEY'))
        .sort(),
    ).toEqual(expected);
    expect(env).toMatchObject({
      PATH: '/bin',
      HOME: '/user',
      HTTPS_PROXY: 'https://proxy.example',
    });
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.GIT_SSH_COMMAND).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBeUndefined();
  });
  it('uses granted material for the selected account, keeping API keys out of device login and file-backed grants', () => {
    const grants = { OPENAI_API_KEY: 'remote-key' };
    expect(meshProviderEnv('codex', target, 'openai-api-key', grants).OPENAI_API_KEY).toBe(
      'remote-key',
    );
    for (const mode of ['codex-host-auth', 'codex-account'] as const) {
      expect(JSON.stringify(meshProviderEnv('codex', target, mode, grants))).not.toContain(
        'local-',
      );
    }
    expect(() => meshProviderEnv('devin', target, 'cloud-provider')).toThrow(/retired/);
    expect(() =>
      meshProviderEnv('cursor', target, 'cloud-provider', { CURSOR_API_KEY: 'worker' }),
    ).toThrow(/restricted to the SDK/);
  });
  it('never substitutes available local keys for missing or empty grants', () => {
    expect(() => meshProviderEnv('codex', target, 'openai-api-key')).toThrow(/missing/);
    for (const provider of ['openai', 'azure', 'llmgateway'] as const) {
      expect(() =>
        meshProviderEnv(provider, target, 'cloud-provider', { OPENAI_API_KEY: ' ' }),
      ).toThrow(/missing/);
    }
  });
});
