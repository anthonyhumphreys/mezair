#!/usr/bin/env node
import { isPermissionMode } from '../../cloud/contract/permissions.js';
import {
  setMeshMaximumPermissionMode,
  getMeshWorkerStatus,
} from '../main/services/mesh-worker.service.js';
/**
 * mezair-daemon — headless Mezair host (DAEMON-01).
 *
 * Runs the sync runtime, mesh worker, and companion server as a plain
 * Node process on always-on machines. Hosted accounts use WorkOS sign-in;
 * compatible self-hosted backends can use enrollment codes. State lives
 * under MEZAIR_DATA_DIR (default ~/.mezair-daemon). See
 * docs/runbooks/hosted-sync/headless-daemon.md.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { app } from 'electron';
import { join } from 'node:path';
import { initDatabase } from '../main/db/database.js';
import { discover } from '../main/services/sync-backend-client.service.js';
import {
  getBackendStatus,
  listBackends,
  pinBackend,
  pinBackendForSignIn,
} from '../main/services/sync-backend.service.js';
import {
  activeSyncScope,
  enrollEphemeralEnvironment,
  enrollWithEnrollmentCode,
  enableSync,
  getRuntimeStatus,
  initSyncRuntime,
  listCloudEnvironments,
  reapCloudEnvironment,
  refreshDeviceIdentitiesForOneShot,
  refreshSessionForOneShot,
  requestCloudEnvironment,
  setMeshWorkerOptIn,
  signOutSync,
  startSyncRuntime,
  stopSyncRuntimeForOneShot,
} from '../main/services/sync-runtime.service.js';
import {
  addProviderConnection,
  listProviderConnections,
  removeProviderConnection,
} from '../main/services/cloud-environment.service.js';
import { isCustomerEnvironmentProvider } from '../../cloud/contract/environment.js';
import { requiresDeviceProviderSignIn } from '../shared/sync-backend.js';
import {
  listCompanionEnrollmentPolicies,
  removeCompanionEnrollmentPolicy,
  setCompanionDefaultPolicyTier,
  setCompanionEnrollmentPolicy,
  saveMobileCompanionEnabled,
  startMobileCompanionServer,
  stopMobileCompanionServer,
} from '../main/services/mobile-companion.service.js';
import {
  approveDeviceTrust,
  deviceVerificationCode,
  beginDeviceAuthorizationSignIn,
  getDeviceSecurityStatus,
  listDevices,
  replaceDeviceRecovery,
  setNewDeviceTrustPolicy,
  setupDeviceRecovery,
  unlockDeviceRecovery,
} from '../main/services/sync-runtime.service.js';
import {
  formatVerificationInstructions,
  formatDeviceList,
  formatDeviceSecurityStatus,
  formatSignInNextSteps,
  parseSecurityCommand,
  readRecoveryCode,
  resolveSetupPolicy,
  selectDevice,
  type SecurityCommand,
} from './security-cli.js';
import {
  parseSignInCommand,
  runSignIn,
  SIGN_IN_USAGE,
  signInStorageProblem,
} from './signin-cli.js';
import { parseEphemeralEnvironmentEnrollmentCommand } from './enroll-cli.js';
import { parseVaultCommand, readVaultPassphraseFromStdin } from './vault-cli.js';
import {
  assertSecretStorageReady,
  configureSecretVault,
  getSecretStorageStatus,
  unlockSecretVault,
  selectSecretStorageProvider,
} from '../main/services/auth.service.js';
import {
  getCredentialStorageStatus,
  migrateSavedCredentials,
} from '../main/services/credential-storage.service.js';

declare const DAEMON_HOSTED_API_URL: string;

const DATA_DIR = app.getPath('userData');
const CONFIG_PATH = join(DATA_DIR, 'daemon.json');

type PolicyTier = 'observe' | 'approve' | 'steer' | 'denied';
const TIERS: PolicyTier[] = ['observe', 'approve', 'steer', 'denied'];

interface DaemonConfig {
  defaultPolicyTier?: PolicyTier | 'pending';
  worker?: boolean;
  companion?: boolean;
}

function readConfig(): DaemonConfig {
  if (!existsSync(CONFIG_PATH)) return {};
  const raw = readFileSync(CONFIG_PATH, 'utf8');
  let config: DaemonConfig;
  try {
    config = JSON.parse(raw) as DaemonConfig;
  } catch {
    throw new Error('Invalid JSON in daemon.json.');
  }
  // Never interpret a malformed preference such as "false" as an opt-in.
  if (
    config === null ||
    typeof config !== 'object' ||
    Array.isArray(config) ||
    (config.worker !== undefined && typeof config.worker !== 'boolean') ||
    (config.companion !== undefined && typeof config.companion !== 'boolean') ||
    (config.defaultPolicyTier !== undefined &&
      config.defaultPolicyTier !== 'pending' &&
      !TIERS.includes(config.defaultPolicyTier))
  )
    throw new Error('Invalid preferences in daemon.json.');
  return config;
}

function writeConfig(patch: DaemonConfig): void {
  const next = { ...readConfig(), ...patch };
  const temporary = CONFIG_PATH + '.' + randomUUID();
  writeFileSync(temporary, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
  renameSync(temporary, CONFIG_PATH);
}

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  if (i < 0) return undefined;
  const value = process.argv[i + 1];
  return value !== undefined && !value.startsWith('--') ? value : undefined;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function usage(exitCode = 1): never {
  console.log(`mezair-daemon — headless Mezair host

  mezair-daemon --version
  mezair-daemon enroll --api-url <url> (--code <code> | --pair <payload>) [--worker]
  mezair-daemon enroll-environment --api-url <url> --code <ephemeral-code> --worker
  ${SIGN_IN_USAGE}
  mezair-daemon run
  mezair-daemon run --vault-passphrase-stdin
  mezair-daemon vault status
  mezair-daemon vault setup --passphrase-stdin
  mezair-daemon vault setup --key-file <absolute-path-outside-data-dir>
  mezair-daemon vault use keychain|vault
  mezair-daemon vault migrate [--vault-passphrase-stdin]
  mezair-daemon status [--json]
  mezair-daemon security status [--json]
  mezair-daemon security devices [--json]
  mezair-daemon security verify <device-number|enrollmentId>
  mezair-daemon security approve <device-number|enrollmentId> --verification-code <NNN-NNN-NNN>
  mezair-daemon security setup [--policy <require-approval|auto-trust-authenticated>]
    WorkOS default: automatic connection. Use --policy require-approval for manual approval.
  mezair-daemon security unlock (--stdin | --file <protected-file>)
  mezair-daemon security policy <require-approval|auto-trust-authenticated>
  mezair-daemon security recovery-replace
  mezair-daemon sign-out
  mezair-daemon worker on|off
  mezair-daemon worker mode [read-only|on-request|workspace-auto|full-access]
  mezair-daemon companion on|off [--port <port>]
  mezair-daemon provider list
  mezair-daemon provider add <provider> [--name <name>] [--config <json>] [--secret <json>]
  mezair-daemon provider remove <connectionId>
  mezair-daemon env list [--all]
  mezair-daemon env request <provider> --ttl <seconds> [--image <ref>] [--name <name>] [--connection <id>]
  mezair-daemon env terminate <environmentId>
  mezair-daemon policy list
  mezair-daemon policy set <enrollmentId> <observe|approve|steer|denied>
  mezair-daemon policy forget <enrollmentId>
  mezair-daemon policy default-tier <observe|approve|steer|denied|pending>

Sign-in defaults to Mezair (${DAEMON_HOSTED_API_URL}). Use --api-url to override it.
New profiles need a vault before sign-in. Run mezair-daemon vault status to check.
For passphrase vaults, pipe the passphrase to each command with --vault-passphrase-stdin.
Hosted WorkOS backends require sign-in; the CLI enroll --code/--pair
path is for compatible self-hosted backends. Internal ephemeral environment
enrollment uses enroll-environment; the backend verifies that the single-use
code is class-bound to an ephemeral environment.
Provider connections hold cloud environment credentials (AWS region/keys,
imageIdentifier in --config; keys in --secret, encrypted at rest) so this
host can claim provision-environment jobs.

State dir: MEZAIR_DATA_DIR (current: ${DATA_DIR})`);
  process.exit(exitCode);
}

// Hold an OS-backed lock outside the application database. A second host
// must fail before startup recovery, even if it never binds a network port.
// SQLite releases the lock on exit (including a killed service).
function reserveProfile(): void {
  const lock = new Database(join(DATA_DIR, 'daemon.lock'), { timeout: 0 });
  try {
    lock.exec('BEGIN IMMEDIATE');
  } catch (error) {
    lock.close();
    if (error instanceof Database.SqliteError && error.code === 'SQLITE_BUSY') {
      throw new Error(
        'Profile in use. Stop the running daemon before starting another host or changing its configuration.',
      );
    }
    throw error;
  }
  process.once('exit', () => lock.close());
}

function boot(): void {
  initDatabase('dark', console.error);
  const config = readConfig();
  if (config.defaultPolicyTier !== undefined && config.defaultPolicyTier !== 'pending') {
    setCompanionDefaultPolicyTier(config.defaultPolicyTier);
  }
  initSyncRuntime(DATA_DIR, { oneShot: true });
}

async function cmdEnroll(): Promise<void> {
  const apiUrl = arg('--api-url');
  // Human device enrollment on hosted WorkOS backends goes through `sign-in`.
  // Runtime-only ephemeral environment enrollment stays outside this CLI.
  const code = arg('--pair') ?? arg('--code');
  if (!apiUrl || !code) {
    console.error('enroll requires --api-url <url> and (--code <code> | --pair <payload>)');
    process.exit(1);
  }
  boot();
  const conn = await discover(apiUrl, {
    allowLoopbackHttp: apiUrl.includes('127.0.0.1') || apiUrl.includes('localhost'),
  });
  const matchingBackend = listBackends().find(
    (backend) => backend.deploymentId === conn.descriptor.deploymentId,
  );
  const isHostedBackend = requiresDeviceProviderSignIn({
    connectionMode: matchingBackend?.connectionMode ?? 'compatible',
    authModes: conn.descriptor.authModes,
    baseUrl: conn.baseUrl,
    hostedBackendUrl: getBackendStatus().hostedBackendUrl,
  });
  if (isHostedBackend) {
    throw new Error(
      'This backend uses hosted sign-in. Run `mezair-daemon sign-in --api-url <backend-url>`; enrollment codes and pairing payloads are not accepted here.',
    );
  }
  pinBackend({ baseUrl: conn.baseUrl, descriptor: conn.descriptor });
  await enrollWithEnrollmentCode(code);
  enableSync();
  if (hasFlag('--worker') || readConfig().worker === true) {
    await setMeshWorkerOptIn(true);
    writeConfig({ worker: true });
  }
  console.log('[mezair-daemon] enrolled and sync enabled.');
  console.log(
    hasFlag('--worker') || readConfig().worker === true
      ? 'Mesh worker: enabled for this host by explicit opt-in.'
      : 'Mesh worker: off. Use `mezair-daemon worker on` only if this host should run jobs.',
  );
  console.log('Run `mezair-daemon run` to keep syncing and serve the companion app.');
}

/** Internal image bootstrap for server-issued ephemeral environment codes. */
async function cmdEnrollEnvironment(args: readonly string[]): Promise<void> {
  const command = parseEphemeralEnvironmentEnrollmentCommand(args);
  boot();
  const apiUrl = new URL(command.apiUrl);
  const conn = await discover(command.apiUrl, {
    allowLoopbackHttp: apiUrl.protocol === 'http:',
  });
  pinBackend({ baseUrl: conn.baseUrl, descriptor: conn.descriptor });
  // The image waits for this process to exit before starting the daemon
  // and its TTL. Opening a socket or claiming work here can strand both.
  try {
    await enrollEphemeralEnvironment(command.enrollmentCode);
    writeConfig({ worker: true, companion: false });
    console.log('[mezair-daemon] temporary environment enrolled for worker startup.');
  } finally {
    stopSyncRuntimeForOneShot();
  }
}

/**
 * WorkOS Device Authorization is deliberately a one-shot command. It pins
 * the reviewed backend before starting the flow, persists the session in the
 * runtime's encrypted store, and leaves long-running sync/worker activity to
 * `run`. The worker flag only records an explicit device-local opt-in.
 */
async function cmdSignIn(args: readonly string[]): Promise<void> {
  const command = parseSignInCommand(args, DAEMON_HOSTED_API_URL);
  const problem = signInStorageProblem(getSecretStorageStatus());
  if (problem) {
    console.error(`[mezair-daemon] ${problem}`);
    process.exitCode = 1;
    return;
  }
  boot();
  const existingAuth = getRuntimeStatus().auth;
  if (existingAuth.state !== 'signed-out') {
    throw new Error(
      'this daemon already has a sign-in in progress or an active session; run sign-out first',
    );
  }

  const conn = await discover(command.apiUrl, {
    allowLoopbackHttp: command.apiUrl.includes('127.0.0.1') || command.apiUrl.includes('localhost'),
  });
  pinBackendForSignIn({ baseUrl: conn.baseUrl, descriptor: conn.descriptor });

  const result = await runSignIn({
    start: (signal) => beginDeviceAuthorizationSignIn(signal, { startRuntime: false }),
    onSuccess: async () => {
      if (command.worker || readConfig().worker === true) {
        await setMeshWorkerOptIn(true);
        writeConfig({ worker: true });
      }
    },
    nextSteps: async () =>
      formatSignInNextSteps(
        await getDeviceSecurityStatus(),
        command.worker || readConfig().worker === true,
        conn.descriptor.authModes.includes('workos-device'),
      ),
  });
  process.exitCode = result.exitCode;
}

async function cmdRun(): Promise<void> {
  boot();
  const status = getRuntimeStatus();
  if (!status.auth || status.auth.state !== 'signed-in') {
    console.error('[mezair-daemon] not signed in — run `mezair-daemon sign-in` or `enroll` first');
    process.exit(1);
  }
  if (status.lastError) throw new Error(status.lastError);
  assertSecretStorageReady();
  if (!status.syncEnabled) {
    enableSync();
  }
  const config = readConfig();
  saveMobileCompanionEnabled(config.companion !== false);
  if (config.worker !== undefined && config.worker !== status.meshWorker.enabled) {
    await setMeshWorkerOptIn(config.worker);
  }
  // Fail a port collision before recovering attempts or claiming new work.
  if (config.companion !== false) {
    try {
      await startMobileCompanionServer();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
        throw new Error(
          'Listener port in use. Choose a free port with `mezair-daemon companion on --port <port>`.',
        );
      }
      throw error;
    }
  }
  startSyncRuntime();
  const runningStatus = getRuntimeStatus();
  console.log(
    `[mezair-daemon] running — sync ${runningStatus.connectionState}; mesh worker ${runningStatus.meshWorker.enabled ? 'enabled' : 'off'}.`,
  );

  const shutdown = (signal: string) => {
    console.log(`[mezair-daemon] ${signal} — shutting down`);
    stopSyncRuntimeForOneShot();
    setTimeout(() => process.exit(1), 5000).unref();
    void stopMobileCompanionServer().then(() => process.exit(0));
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
  setInterval(() => undefined, 60_000); // keepalive — real work rides sockets/timers
}

function formatRuntimeStatus(status: ReturnType<typeof getRuntimeStatus>): string {
  const authLabel =
    status.auth.state === 'signed-in'
      ? 'signed in'
      : status.auth.state === 'enrolling'
        ? 'sign-in in progress'
        : 'signed out';
  const lines = [
    'Mezair daemon status',
    `  Sign-in: ${authLabel}`,
    `  Sync: ${status.syncEnabled ? 'enabled' : 'stopped'} (saved profile)`,
    `  Mesh worker: ${status.meshWorker.enabled ? `enabled (${status.meshWorker.maxPermissionMode})` : 'off'}`,
    `  Pending changes: ${status.pendingCount}`,
    `  Conflicts: ${status.conflictCount}`,
  ];
  if (status.sessionExpired) lines.push('  Session: expired; sign in again.');
  if (status.auth.state === 'signed-out') {
    lines.push(
      '',
      signInStorageProblem(getSecretStorageStatus()) ??
        'Next: sign in with `mezair-daemon sign-in`.',
    );
  } else if (!status.syncEnabled) {
    lines.push('', 'Next: run `mezair-daemon run` to start syncing.');
  }
  return lines.join('\n');
}

function cmdStatus(args: readonly string[]): void {
  boot();
  const status = getRuntimeStatus();
  if (args.length === 1 && args[0] === '--json') {
    console.log(JSON.stringify(status, null, 2));
    return;
  }
  if (args.length !== 0) {
    throw new Error('usage: mezair-daemon status [--json]');
  }
  console.log(formatRuntimeStatus(status));
}

/**
 * Headless device security controls. Recovery codes are intentionally read
 * only from stdin or an owner-only file; they are never accepted in argv or
 * environment variables. Setup and replacement print the newly generated
 * code exactly once so a caller can save it before the process exits.
 */
async function cmdSecurity(args: readonly string[]): Promise<void> {
  const command: SecurityCommand = parseSecurityCommand(args);
  boot();
  try {
    if (getRuntimeStatus().auth.state !== 'signed-in') {
      throw new Error('sign in first with `mezair-daemon sign-in`.');
    }
    await refreshSessionForOneShot();
    if (command.kind === 'devices' || command.kind === 'verify' || command.kind === 'approve') {
      await refreshDeviceIdentitiesForOneShot();
    }
    switch (command.kind) {
      case 'status': {
        const status = await getDeviceSecurityStatus();
        console.log(
          command.json
            ? JSON.stringify(status, null, 2)
            : formatDeviceSecurityStatus(
                status,
                getBackendStatus().authModes.includes('workos-device'),
              ),
        );
        return;
      }
      case 'devices': {
        const result = await listDevices();
        console.log(
          command.json ? JSON.stringify(result, null, 2) : formatDeviceList(result.devices),
        );
        return;
      }
      case 'verify': {
        const devices = await listDevices();
        const selected = selectDevice(command.target, devices.devices);
        const result = deviceVerificationCode(selected.enrollmentId);
        console.log(formatVerificationInstructions(selected, result.code));
        return;
      }
      case 'approve': {
        const devices = await listDevices();
        const selected = selectDevice(command.target, devices.devices);
        await approveDeviceTrust(selected.enrollmentId, command.verificationCode);
        console.log(
          `[mezair-daemon] approved ${selected.name} (#${selected.number}) on this device.`,
        );
        return;
      }
      case 'setup': {
        const securityStatus = await getDeviceSecurityStatus();
        const policy = resolveSetupPolicy(
          command.policy,
          securityStatus,
          getBackendStatus().authModes,
        );
        const result = await setupDeviceRecovery(policy);
        console.log(
          [
            'Recovery code (shown once):',
            result.recoveryCode,
            '',
            'Save this code in a secure place. It unlocks encrypted account data on a new device.',
            `New-device access: ${policy === 'auto-trust-authenticated' ? 'automatic connection for authenticated devices' : 'manual device verification and approval'}.`,
          ].join('\n'),
        );
        return;
      }
      case 'unlock': {
        const code = readRecoveryCode(command.source);
        console.log(
          formatDeviceSecurityStatus(
            await unlockDeviceRecovery(code),
            getBackendStatus().authModes.includes('workos-device'),
          ),
        );
        return;
      }
      case 'policy': {
        const status = await setNewDeviceTrustPolicy(command.policy);
        console.log(
          formatDeviceSecurityStatus(
            status,
            getBackendStatus().authModes.includes('workos-device'),
          ),
        );
        return;
      }
      case 'recovery-replace': {
        const result = await replaceDeviceRecovery();
        console.log(
          [
            'Replacement recovery code (shown once):',
            result.recoveryCode,
            '',
            'Save this code in a secure place. Older recovery codes will no longer unlock newly rotated keys.',
          ].join('\n'),
        );
        return;
      }
    }
  } finally {
    // Fence a timed-out identity refresh before returning to the shell.
    stopSyncRuntimeForOneShot();
  }
}

/**
 * ENV-03: provider connections let this host claim `provision-environment`
 * jobs. Secret material is encrypted at rest via safeStorage-equivalent
 * storage and never leaves the device.
 */
function cmdProvider(sub: string | undefined): void {
  boot();
  const scope = activeSyncScope();
  if (scope === null) {
    console.error('[mezair-daemon] not enrolled — run `mezair-daemon enroll` first');
    process.exit(1);
  }
  switch (sub) {
    case 'list': {
      console.log(JSON.stringify(listProviderConnections(scope), null, 2));
      return;
    }
    case 'add': {
      const provider = process.argv[4];
      if (!isCustomerEnvironmentProvider(provider)) {
        console.error(
          'usage: provider add <aws-lambda-microvm|cloudflare-sandbox|vercel-sandbox> [--name <name>] [--config <json>] [--secret <json>]',
        );
        process.exit(1);
      }
      const configText = arg('--config');
      const secretText = arg('--secret');
      let config: Record<string, unknown> = {};
      if (configText !== undefined) {
        try {
          const parsed: unknown = JSON.parse(configText);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error('not an object');
          }
          config = parsed as Record<string, unknown>;
        } catch {
          console.error('[mezair-daemon] --config must be a JSON object');
          process.exit(1);
        }
      }
      if (secretText !== undefined) {
        try {
          const parsed: unknown = JSON.parse(secretText);
          if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            throw new Error('not an object');
          }
        } catch {
          console.error('[mezair-daemon] --secret must be a JSON object');
          process.exit(1);
        }
      }
      const created = addProviderConnection(scope, {
        provider,
        ...(arg('--name') === undefined ? {} : { displayName: arg('--name') }),
        config,
        ...(secretText === undefined ? {} : { secret: secretText }),
      });
      console.log(JSON.stringify(created, null, 2));
      return;
    }
    case 'remove': {
      const connectionId = process.argv[4];
      if (!connectionId) {
        console.error('usage: provider remove <connectionId>');
        process.exit(1);
      }
      const removed = removeProviderConnection(scope, connectionId);
      if (!removed) {
        console.error(`[mezair-daemon] no provider connection ${connectionId}`);
        process.exit(1);
      }
      console.log(`[mezair-daemon] removed ${connectionId}`);
      return;
    }
    default:
      usage();
  }
}

/**
 * Customer connections can request an environment from the daemon.
 * Managed workers require interactive Chat review. Listing and teardown
 * remain available for every provider.
 */
async function cmdEnv(sub: string | undefined): Promise<void> {
  boot();
  await refreshSessionForOneShot();
  switch (sub) {
    case 'list': {
      const listed = await listCloudEnvironments(process.argv[4] === '--all');
      console.log(JSON.stringify(listed.environments, null, 2));
      return;
    }
    case 'request': {
      const provider = process.argv[4];
      const ttlSeconds = Number(arg('--ttl'));
      if (
        !isCustomerEnvironmentProvider(provider) ||
        !Number.isFinite(ttlSeconds) ||
        ttlSeconds < 60
      ) {
        console.error(
          'usage: env request <aws-lambda-microvm|cloudflare-sandbox|vercel-sandbox> --ttl <seconds> [--image <ref>] [--name <name>] [--connection <id>]',
        );
        process.exit(1);
      }
      const requested = await requestCloudEnvironment({
        provider,
        ttlSeconds,
        ...(arg('--image') === undefined ? {} : { imageRef: arg('--image') }),
        ...(arg('--name') === undefined ? {} : { displayName: arg('--name') }),
        ...(arg('--connection') === undefined ? {} : { connectionId: arg('--connection') }),
      });
      console.log(JSON.stringify(requested, null, 2));
      return;
    }
    case 'terminate': {
      const environmentId = process.argv[4];
      if (!environmentId) {
        console.error('usage: env terminate <environmentId>');
        process.exit(1);
      }
      const reaped = await reapCloudEnvironment(environmentId);
      console.log(JSON.stringify(reaped.environment, null, 2));
      return;
    }
    default:
      usage();
  }
}

async function cmdPolicy(sub: string | undefined): Promise<void> {
  boot();
  switch (sub) {
    case 'list': {
      const policies = listCompanionEnrollmentPolicies();
      console.log(JSON.stringify(policies, null, 2));
      return;
    }
    case 'set': {
      const enrollmentId = process.argv[4];
      const tier = process.argv[5] as PolicyTier;
      if (!enrollmentId || !TIERS.includes(tier)) {
        console.error('usage: policy set <enrollmentId> <observe|approve|steer|denied>');
        process.exit(1);
      }
      const updated = setCompanionEnrollmentPolicy(enrollmentId, tier);
      if (updated === null) {
        console.error(
          `[mezair-daemon] no policy row for ${enrollmentId} — device must contact this host first`,
        );
        process.exit(1);
      }
      console.log(JSON.stringify(updated, null, 2));
      return;
    }
    case 'forget': {
      const enrollmentId = process.argv[4];
      if (!enrollmentId) {
        console.error('usage: policy forget <enrollmentId>');
        process.exit(1);
      }
      removeCompanionEnrollmentPolicy(enrollmentId);
      console.log(`[mezair-daemon] forgot ${enrollmentId} — next contact re-pends`);
      return;
    }
    case 'default-tier': {
      const tier = process.argv[4] as PolicyTier | 'pending';
      if (![...TIERS, 'pending'].includes(tier)) {
        console.error('usage: policy default-tier <observe|approve|steer|denied|pending>');
        process.exit(1);
      }
      writeConfig({ defaultPolicyTier: tier });
      setCompanionDefaultPolicyTier(tier === 'pending' ? null : tier);
      console.log(`[mezair-daemon] default policy tier: ${tier}`);
      return;
    }
    default:
      usage();
  }
}

async function main(): Promise<void> {
  if (
    process.argv[2] === 'sign-in' &&
    process.argv.length === 4 &&
    (process.argv[3] === '--help' || process.argv[3] === '-h')
  ) {
    return usage(0);
  }
  // Unlock in the process that performs the command, never in a one-shot
  // unlock process whose in-memory key would disappear immediately.
  if (hasFlag('--vault-passphrase-stdin')) {
    if (process.argv.filter((value) => value === '--vault-passphrase-stdin').length !== 1)
      throw new Error('Supply --vault-passphrase-stdin once.');
    await unlockSecretVault(readVaultPassphraseFromStdin());
    process.argv = process.argv.filter((value) => value !== '--vault-passphrase-stdin');
  }
  const command = process.argv[2];
  if (
    ['run', 'sign-in', 'sign-out', 'enroll', 'enroll-environment', 'companion'].includes(command) ||
    (command === 'worker' && (process.argv[3] !== 'mode' || process.argv[4] !== undefined)) ||
    // Roster and trust commands can write the same Sync cursor and scan staging as run.
    (command === 'security' && process.argv[3] !== 'status') ||
    (command === 'policy' && process.argv[3] === 'default-tier') ||
    (command === 'vault' && process.argv[3] !== 'status')
  ) {
    reserveProfile();
  }
  switch (command) {
    case '--version':
    case '-v':
      console.log(app.getVersion());
      break;
    case '--help':
    case '-h':
      return usage(0);
    case 'vault': {
      const action = parseVaultCommand(process.argv.slice(3));
      initDatabase('dark', console.error);
      if (action.kind === 'setup') {
        await configureSecretVault(
          action.mode === 'passphrase'
            ? { mode: action.mode, passphrase: readVaultPassphraseFromStdin() }
            : { mode: action.mode, keyFilePath: action.keyFilePath },
        );
        console.log(JSON.stringify(migrateSavedCredentials()));
      } else if (action.kind === 'use') {
        selectSecretStorageProvider(action.provider);
      } else if (action.kind === 'migrate') {
        console.log(JSON.stringify(migrateSavedCredentials()));
      }
      console.log(JSON.stringify(getCredentialStorageStatus()));
      break;
    }
    case 'enroll':
      await cmdEnroll();
      break;
    case 'enroll-environment':
      await cmdEnrollEnvironment(process.argv.slice(3));
      break;
    case 'run':
      await cmdRun();
      break;
    case 'sign-in':
      await cmdSignIn(process.argv.slice(3));
      break;
    case 'status':
      cmdStatus(process.argv.slice(3));
      break;
    case 'security':
      await cmdSecurity(process.argv.slice(3));
      break;
    case 'sign-out':
      boot();
      await signOutSync();
      console.log('[mezair-daemon] signed out');
      break;
    case 'worker': {
      boot();
      const action = process.argv[3];
      if (action === 'mode') {
        if (process.argv.length > 5) throw new Error('Specify at most one worker mode.');
        const mode = process.argv[4];
        try {
          if (mode === undefined) console.log(getMeshWorkerStatus().maxPermissionMode);
          else {
            if (!isPermissionMode(mode))
              throw new Error('Use read-only, on-request, workspace-auto, or full-access.');
            await setMeshMaximumPermissionMode(mode, { deferConnect: true });
            console.log(`[mezair-daemon] maximum job permission mode: ${mode}`);
          }
        } finally {
          stopSyncRuntimeForOneShot();
        }
        break;
      }
      if ((action !== 'on' && action !== 'off') || process.argv.length !== 4)
        throw new Error('Use worker on, off, or mode.');
      const on = action === 'on';
      try {
        if (!on) writeConfig({ worker: false });
        await setMeshWorkerOptIn(on);
        if (on) writeConfig({ worker: true });
        console.log(`[mezair-daemon] mesh worker ${on ? 'enabled' : 'disabled'}`);
      } finally {
        // The worker command saves an opt-in; `run` owns its long-lived lease.
        stopSyncRuntimeForOneShot();
      }
      break;
    }
    case 'companion': {
      const action = process.argv[3];
      const port = arg('--port');
      if (
        (action !== 'on' && action !== 'off') ||
        (process.argv.length !== 4 &&
          (process.argv.length !== 6 ||
            !port ||
            !/^[1-9]\d{0,4}$/.test(port) ||
            Number(port) > 65535))
      )
        throw new Error('Use companion on|off [--port <1-65535>].');
      initDatabase('dark', console.error);
      const on = action === 'on';
      writeConfig({ companion: on });
      saveMobileCompanionEnabled(on, port === undefined ? undefined : Number(port));
      console.log(`[mezair-daemon] companion server ${on ? 'enabled' : 'disabled'}`);
      break;
    }
    case 'provider':
      cmdProvider(process.argv[3]);
      break;
    case 'env':
      await cmdEnv(process.argv[3]);
      break;
    case 'policy':
      await cmdPolicy(process.argv[3]);
      break;
    default:
      usage();
  }
}

main().catch((err) => {
  console.error(`[mezair-daemon] fatal: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
