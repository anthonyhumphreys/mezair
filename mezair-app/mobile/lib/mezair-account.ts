import * as SecureStore from 'expo-secure-store';
import { fetch as expoFetch } from 'expo/fetch';
import { AppState } from 'react-native';
import { PROTOCOL } from '../../cloud/contract/version';
import type { DeviceListResult, DeviceSession, EnrollResult } from '../../cloud/contract/auth';
import type { DevicePresenceResult } from '../../cloud/contract/companion';
import { resolveBackendPaths, validateDescriptor } from '../../cloud/contract/discovery';
import {
  WORKOS_AUTHKIT_ISSUER,
  runWorkOSDeviceFlow,
  WorkOSDeviceAuthError,
  type WorkOSDeviceChallenge,
} from '../../src/shared/workos-device-auth';
import { readBoundedResponseText } from './bounded-response';
import { invalidateMobileMeshAccount, mobileMeshAccountScope } from './mesh-account-lifecycle';
import {
  MESH_MACHINE_CAPABILITIES,
  MESH_MACHINE_OPERATIONS,
  MESH_MACHINE_PROTOCOL_VERSION,
  type MeshMachineHost,
} from '../../cloud/contract/machine';

// Account-connected companion mode stores the backend-issued device session
// in SecureStore and uses it to reach the device roster and Mesh hosts.
//
// This module mirrors the wire contract in
// src/main/services/sync-backend-client.service.ts: plain-JSON auth routes
// plus the versioned RPC envelope. It stays self-contained because the
// desktop client uses Node APIs that do not exist in Hermes.

const SESSION_KEY = 'mezair.account.session.v1';
const BACKEND_KEY = 'mezair.account.backend.v1';
const DRIVE_SESSION_KEY = 'mezair.account.drive.v1';
const driveOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const INSTALLATION_KEY = 'mezair.account.installation.v1';
const ACCOUNT_REQUEST_TIMEOUT_MS = 12_000;
const MAX_AUTH_RESPONSE_BYTES = 64 * 1024;
const HOSTED_SIGN_IN = {
  production: {
    origin: 'https://mezair-sync-hosted-production.mezair.workers.dev',
    clientId: 'client_01M69C8R4SFHSC6YPKRM6JFD2V',
  },
  staging: {
    origin: 'https://mezair-sync-hosted-staging.mezair.workers.dev',
    clientId: 'client_01M69BP4G15B6F6GQ4F0JM8GEA',
  },
} as const;
let accountGeneration = 0;
let refreshing: { generation: number; promise: Promise<AccountConnection> } | undefined;
let accountUnavailable = false;
let accountWrites: Promise<unknown> = Promise.resolve();

function serializeAccountWrite<T>(write: () => Promise<T>): Promise<T> {
  const pending = accountWrites.then(write, write);
  accountWrites = pending.catch(() => undefined);
  return pending;
}

function assertAccountGeneration(generation: number): void {
  if (generation !== accountGeneration)
    throw new AccountRpcError('unauthenticated', false, 'The account connection changed.');
}

export interface AccountConnection {
  apiUrl: string;
  session: DeviceSession;
}

export class AccountRpcError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    retryable: boolean,
    message: string,
    details?: Record<string, unknown>,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'AccountRpcError';
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function randomId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function fetchJson(
  url: string,
  init: {
    body?: unknown;
    accessToken?: string;
    method?: 'GET' | 'POST';
    signal?: AbortSignal;
    maxResponseBytes?: number;
  },
): Promise<unknown> {
  const requestUrl = new URL(url);
  if (
    requestUrl.protocol !== 'https:' ||
    requestUrl.username !== '' ||
    requestUrl.password !== '' ||
    requestUrl.search !== '' ||
    requestUrl.hash !== ''
  ) {
    throw new AccountRpcError(
      'secure-transport-required',
      false,
      'Account credentials can only be sent to an HTTPS Mezair API with normal certificate verification.',
    );
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (init.signal?.aborted) controller.abort();
  else init.signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), ACCOUNT_REQUEST_TIMEOUT_MS);
  try {
    const response = await expoFetch(url, {
      method: init.method ?? 'POST',
      headers: {
        Accept: 'application/json',
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(init.accessToken === undefined ? {} : { Authorization: `Bearer ${init.accessToken}` }),
      },
      credentials: 'omit',
      redirect: 'error',
      signal: controller.signal,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    const payload: unknown = await (init.maxResponseBytes === undefined
      ? response.json()
      : readBoundedResponseText(response.body, init.maxResponseBytes).then(JSON.parse)
    ).catch(() => null);
    if (isRecord(payload) && isRecord(payload['error'])) {
      const errorBody = payload['error'];
      throw new AccountRpcError(
        typeof errorBody['code'] === 'string' ? errorBody['code'] : 'unauthenticated',
        errorBody['retryable'] === true,
        `backend request rejected: ${typeof errorBody['code'] === 'string' ? errorBody['code'] : response.status}`,
        isRecord(errorBody['details']) ? errorBody['details'] : undefined,
        response.status,
      );
    }
    if (!response.ok) {
      throw new AccountRpcError(
        'unavailable',
        true,
        `backend request failed: HTTP ${response.status}`,
        undefined,
        response.status,
      );
    }
    return payload;
  } finally {
    clearTimeout(timeout);
    init.signal?.removeEventListener('abort', abort);
  }
}

function routeUrl(apiUrl: string, route: string): string {
  const parsed = new URL(apiUrl);
  if (parsed.protocol !== 'https:') {
    throw new AccountRpcError(
      'secure-transport-required',
      false,
      'Account sign-in requires an HTTPS Mezair API URL.',
    );
  }
  const base = parsed.href.endsWith('/') ? parsed.href : `${parsed.href}/`;
  return new URL(route, base).href;
}

async function installationId(): Promise<string> {
  const existing = await SecureStore.getItemAsync(INSTALLATION_KEY);
  if (existing) return existing;
  const created = randomId();
  await SecureStore.setItemAsync(INSTALLATION_KEY, created);
  return created;
}

async function storeConnection(
  connection: AccountConnection,
  generation: number,
  signal?: AbortSignal,
): Promise<void> {
  await serializeAccountWrite(async () => {
    assertAccountGeneration(generation);
    const previous = await readStoredConnection();
    assertAccountGeneration(generation);
    if (signal?.aborted) throw new AccountRpcError('cancelled', false, 'Sign-in was cancelled.');
    if (
      previous === null ||
      mobileMeshAccountScope(previous) !== mobileMeshAccountScope(connection)
    ) {
      invalidateMobileMeshAccount();
    }
    const driving =
      previous &&
      mobileMeshAccountScope(previous) === mobileMeshAccountScope(connection) &&
      (await SecureStore.getItemAsync(DRIVE_SESSION_KEY));
    if (driving)
      await SecureStore.setItemAsync(DRIVE_SESSION_KEY, JSON.stringify(connection), driveOptions);
    else await storeUnlockedConnection(connection);
  });
  assertAccountGeneration(generation);
}

/** The stored account connection, or null when not enrolled. */
export async function getAccountConnection(): Promise<AccountConnection | null> {
  if (accountUnavailable) return null;
  const generation = accountGeneration;
  await accountWrites;
  const connection = await readStoredConnection();
  return generation === accountGeneration && !accountUnavailable ? connection : null;
}

async function storeUnlockedConnection(connection: AccountConnection) {
  await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(connection.session));
  await SecureStore.setItemAsync(BACKEND_KEY, connection.apiUrl);
  await SecureStore.deleteItemAsync(DRIVE_SESSION_KEY);
}

// Serialize migration with refresh and sign-out. Only the current Drive device
// session may be read after first unlock. Never expose the whole host roster.
export function setDriveAccountAccess(scope: string | null): Promise<void> {
  return serializeAccountWrite(async () => {
    if (scope === null && !(await SecureStore.getItemAsync(DRIVE_SESSION_KEY))) return;
    const account = await readStoredConnection();
    if (scope === null) {
      if (account) await storeUnlockedConnection(account);
      return;
    }
    if (accountUnavailable || !account || mobileMeshAccountScope(account) !== scope)
      throw new Error('The signed-in account changed.');
    await SecureStore.setItemAsync(DRIVE_SESSION_KEY, JSON.stringify(account), driveOptions);
    await SecureStore.deleteItemAsync(SESSION_KEY);
    await SecureStore.deleteItemAsync(BACKEND_KEY);
  });
}

async function readStoredConnection(): Promise<AccountConnection | null> {
  const drive = await SecureStore.getItemAsync(DRIVE_SESSION_KEY);
  if (drive) return JSON.parse(drive) as AccountConnection;
  const [apiUrl, raw] = await Promise.all([
    SecureStore.getItemAsync(BACKEND_KEY),
    SecureStore.getItemAsync(SESSION_KEY),
  ]);
  if (!apiUrl || !raw) return null;
  try {
    const session = JSON.parse(raw) as DeviceSession;
    if (typeof session.accessToken !== 'string' || typeof session.enrollmentId !== 'string') {
      return null;
    }
    return { apiUrl, session };
  } catch {
    return null;
  }
}

async function enrollAccount(
  connect: (generation: number) => Promise<AccountConnection>,
  signal?: AbortSignal,
): Promise<AccountConnection> {
  const generation = ++accountGeneration;
  accountUnavailable = true;
  invalidateMobileMeshAccount();
  try {
    const connection = await connect(generation);
    await storeConnection(connection, generation, signal);
    return connection;
  } finally {
    if (generation === accountGeneration) accountUnavailable = false;
  }
}

// The browser takes the app into the background. Avoid exchanging a one-use
// proof while the OS can suspend the request. The shared flow rechecks its
// deadline and cancellation after each wait, including a long browser visit.
function waitForEnrollmentPoll(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let subscription: ReturnType<typeof AppState.addEventListener> | undefined;
    const finish = () => {
      clearTimeout(timer);
      subscription?.remove();
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(() => {
      if (AppState.currentState === 'active') return finish();
      subscription = AppState.addEventListener('change', (state) => {
        if (state === 'active') finish();
      });
    }, milliseconds);
    if (signal.aborted) finish();
    else signal.addEventListener('abort', finish, { once: true });
  });
}

/** Uses the hosted broker selected at build time to enroll this device through WorkOS. */
export async function signInWithWorkOS(options: {
  displayName: string;
  onChallenge: (challenge: WorkOSDeviceChallenge) => void | Promise<void>;
  signal: AbortSignal;
}): Promise<AccountConnection> {
  const environment: unknown = process.env.EXPO_PUBLIC_MEZAIR_DEPLOYMENT_ENV ?? 'production';
  if (environment !== 'production' && environment !== 'staging') {
    throw new AccountRpcError('invalid-environment', false, 'This build has an invalid hosted environment.');
  }
  const { origin, clientId } = HOSTED_SIGN_IN[environment];
  return enrollAccount(async (generation) => {
    const { signal } = options;
    const discovered = await fetchJson(new URL('/.well-known/mezair-backend', origin).href, {
      method: 'GET',
      signal,
      maxResponseBytes: MAX_AUTH_RESPONSE_BYTES,
    }).catch(() => null);
    const validated = validateDescriptor(discovered);
    if (
      !validated.ok ||
      !validated.descriptor.authModes.includes('workos-device') ||
      validated.descriptor.auth.issuer.replace(/\/+$/, '') !== WORKOS_AUTHKIT_ISSUER ||
      validated.descriptor.auth.publicClientId !== clientId
    ) {
      throw new AccountRpcError('workos-unavailable', false, 'Mezair could not verify its sign-in service.');
    }
    assertAccountGeneration(generation);
    const { apiUrl } = resolveBackendPaths(origin, validated.descriptor);
    const session = await runWorkOSDeviceFlow({
      clientId,
      installationId: await installationId(),
      signal,
      onChallenge: options.onChallenge,
      sleep: waitForEnrollmentPoll,
      fetchFn: (url, init) => expoFetch(url, { ...init, credentials: 'omit' }),
      enrollFn: async (params, pollSignal) => {
        assertAccountGeneration(generation);
        try {
          return (await fetchJson(routeUrl(apiUrl, 'enroll'), {
            body: { ...params, displayName: options.displayName.trim() || 'Mezair Mobile' },
            signal: pollSignal,
            maxResponseBytes: MAX_AUTH_RESPONSE_BYTES,
          })) as EnrollResult;
        } catch (error) {
          if (pollSignal.aborted) throw error;
          // Retain the broker's explicit pending, approval, device-limit and
          // proof errors. Never include raw network errors or device codes.
          if (error instanceof AccountRpcError) {
            if (error.code === 'throttled' || (error.code === 'unavailable' && error.status === 429))
              throw new WorkOSDeviceAuthError({ code: 'slow_down' });
            if (error.code !== 'unavailable') throw error;
            throw new WorkOSDeviceAuthError({
              code: 'http-error',
              status: error.status,
              message: `Mezair couldn’t finish sign-in (HTTP ${error.status}). Try again in a moment.`,
            });
          }
          throw new WorkOSDeviceAuthError({
            code: 'http-error',
            message: 'The connection was interrupted during sign-in. Check your network, sign in again and return to Mezair after approval.',
          });
        }
      },
    });
    return { apiUrl, session };
  }, options.signal);
}

/** Enrolls with a code issued by a compatible self-hosted backend. */
export async function enrollWithCode(
  apiUrl: string,
  code: string,
  displayName: string,
  signal?: AbortSignal,
): Promise<AccountConnection> {
  const trimmedApi = apiUrl.trim().replace(/\/+$/, '');
  const parsedApi = new URL(trimmedApi);
  if (parsedApi.protocol !== 'https:' || parsedApi.username || parsedApi.password) {
    throw new AccountRpcError(
      'secure-transport-required',
      false,
      'Account sign-in requires an HTTPS Mezair API URL.',
    );
  }
  const normalizedApi = trimmedApi;
  if (!normalizedApi) throw new Error('Backend URL is required.');
  const trimmedCode = code.trim();
  if (!trimmedCode) throw new Error('Enrollment code is required.');
  return enrollAccount(async () => {
    const session = (await fetchJson(routeUrl(normalizedApi, 'enroll'), {
      body: {
        proof: { method: 'enrollment-code', code: trimmedCode },
        installationId: await installationId(),
        displayName: displayName.trim() || 'Mezair Mobile',
      },
      signal,
      maxResponseBytes: MAX_AUTH_RESPONSE_BYTES,
    })) as EnrollResult;
    if (typeof session.accessToken !== 'string') {
      throw new Error('Enrollment returned a malformed session.');
    }

    return { apiUrl: normalizedApi, session };
  }, signal);
}

/**
 * Rotates the device session through `session/refresh`. The presented
 * refresh token is single-use — the rotated pair replaces it in storage.
 */
export async function refreshAccountSession(
  rejected?: AccountConnection,
): Promise<AccountConnection | null> {
  const generation = accountGeneration;
  const connection = await getAccountConnection();
  if (!connection) return null;
  if (rejected && mobileMeshAccountScope(rejected) !== mobileMeshAccountScope(connection))
    return null;
  // Host discovery and the active session can encounter the same expiry together.
  if (rejected && rejected.session.accessToken !== connection.session.accessToken) return connection;
  if (refreshing?.generation === generation) return refreshing.promise;
  const promise = rotateSession(connection, generation);
  refreshing = { generation, promise };
  try {
    return await promise;
  } finally {
    if (refreshing?.promise === promise) refreshing = undefined;
  }
}

async function rotateSession(connection: AccountConnection, generation: number) {
  const session = (await fetchJson(routeUrl(connection.apiUrl, 'session/refresh'), {
    body: {
      refreshToken: connection.session.refreshToken,
      enrollmentId: connection.session.enrollmentId,
    },
  })) as DeviceSession;
  const next = { apiUrl: connection.apiUrl, session };
  await storeConnection(next, generation);
  return next;
}

async function rpcOnce<R>(
  connection: AccountConnection,
  operation: string,
  params: unknown,
): Promise<R> {
  const requestId = randomId();
  const payload = (await fetchJson(routeUrl(connection.apiUrl, 'rpc'), {
    accessToken: connection.session.accessToken,
    body: { protocol: PROTOCOL, requestId, operation, params },
  })) as Record<string, unknown>;
  if (!isRecord(payload) || !('result' in payload)) {
    throw new AccountRpcError(
      'unavailable',
      true,
      `backend RPC ${operation} returned a malformed envelope`,
    );
  }
  if (typeof payload['requestId'] === 'string' && payload['requestId'] !== requestId) {
    throw new AccountRpcError(
      'unavailable',
      true,
      `backend RPC ${operation} returned a mismatched requestId`,
    );
  }
  return payload['result'] as R;
}

/**
 * Envelope-RPC call under the stored device session. On `unauthenticated`
 * the access token is refreshed once and the call retried; a second
 * failure means the session is dead and the caller should sign in again.
 */
export async function accountRpc<R>(operation: string, params: unknown): Promise<R> {
  const connection = await getAccountConnection();
  if (!connection) {
    throw new AccountRpcError('unauthenticated', false, 'Sign in to your Mezair account first.');
  }
  try {
    return await rpcOnce<R>(connection, operation, params);
  } catch (error) {
    if (!(error instanceof AccountRpcError) || error.code !== 'unauthenticated') {
      throw error;
    }
  }
  const refreshed = await refreshAccountSession(connection);
  if (!refreshed) {
    throw new AccountRpcError('unauthenticated', false, 'Sign in to your Mezair account first.');
  }
  return rpcOnce<R>(refreshed, operation, params);
}

/** Every enrollment on the account — revoked rows included for audit. */
export async function listAccountDevices(): Promise<DeviceListResult> {
  return accountRpc<DeviceListResult>('device.list', {});
}

/** Presence roster: who's online plus advertised dialable endpoints. */
export async function getAccountPresence(): Promise<DevicePresenceResult> {
  return accountRpc<DevicePresenceResult>('device.presence', {});
}

/** Account bearer stays on the verified HTTPS broker; it is never sent to an advertised host. */
export async function listMeshMachineHosts(signal?: AbortSignal): Promise<MeshMachineHost[]> {
  const connection = await getAccountConnection();
  if (!connection) {
    throw new AccountRpcError('unauthenticated', false, 'Sign in to your Mezair account first.');
  }
  const request = async (current: AccountConnection): Promise<MeshMachineHost[]> => {
    const result = await fetchJson(routeUrl(current.apiUrl, 'mesh/hosts'), {
      method: 'GET',
      accessToken: current.session.accessToken,
      signal,
    });
    if (
      !isRecord(result) ||
      result.v !== MESH_MACHINE_PROTOCOL_VERSION ||
      !Array.isArray(result.hosts)
    ) {
      throw new AccountRpcError('unavailable', true, 'The Mesh host list was malformed.');
    }
    const hosts = result.hosts.filter(isMeshMachineHost);
    if (result.hosts.length && !hosts.length) {
      throw new AccountRpcError('unavailable', true, 'No compatible Mesh hosts in the response.');
    }
    return hosts;
  };
  try {
    return await request(connection);
  } catch (error) {
    if (!(error instanceof AccountRpcError) || error.code !== 'unauthenticated') throw error;
  }
  const refreshed = await refreshAccountSession(connection);
  if (!refreshed) {
    throw new AccountRpcError('unauthenticated', false, 'Sign in to your Mezair account first.');
  }
  return request(refreshed);
}

function isMeshMachineHost(value: unknown): value is MeshMachineHost {
  if (!isRecord(value)) return false;
  const allocationStates = ['disabled', 'unallocated', 'allocating', 'ready', 'retiring', 'failed'];
  if (
    typeof value.enrollmentId !== 'string' ||
    value.enrollmentId.length === 0 ||
    typeof value.machineId !== 'string' ||
    value.machineId.length === 0 ||
    typeof value.endpointGeneration !== 'string' ||
    value.endpointGeneration.length === 0 ||
    value.protocolVersion !== MESH_MACHINE_PROTOCOL_VERSION ||
    typeof value.online !== 'boolean' ||
    !isTimestamp(value.lastSeenAt) ||
    !isTimestamp(value.reachableUntil) ||
    !Array.isArray(value.capabilities) ||
    !value.capabilities.every(
      (capability) =>
        typeof capability === 'string' &&
        (MESH_MACHINE_CAPABILITIES as readonly string[]).includes(capability),
    ) ||
    !Array.isArray(value.operations) ||
    !value.operations.every(
      (operation) =>
        typeof operation === 'string' &&
        (MESH_MACHINE_OPERATIONS as readonly string[]).includes(operation),
    ) ||
    !allocationStates.includes(String(value.allocationState)) ||
    !Array.isArray(value.routes)
  ) {
    return false;
  }
  return value.routes.every((route) => {
    if (!isRecord(route)) return false;
    return (
      (route.kind === 'private' || route.kind === 'https' || route.kind === 'managed') &&
      typeof route.url === 'string' &&
      route.machineId === value.machineId &&
      route.endpointGeneration === value.endpointGeneration &&
      isTimestamp(route.reachableUntil) &&
      (route.allocationGeneration === undefined || typeof route.allocationGeneration === 'string')
    );
  });
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/** Revokes this device's session server-side and clears local storage. */
export async function signOutAccount(): Promise<void> {
  const generation = ++accountGeneration;
  accountUnavailable = true;
  invalidateMobileMeshAccount();
  const connection = await serializeAccountWrite(async () => {
    const previous = await readStoredConnection();
    await SecureStore.deleteItemAsync(SESSION_KEY);
    await SecureStore.deleteItemAsync(BACKEND_KEY);
    await SecureStore.deleteItemAsync(DRIVE_SESSION_KEY);
    return previous;
  });
  if (generation === accountGeneration) accountUnavailable = false;
  if (connection) {
    await fetchJson(routeUrl(connection.apiUrl, 'session/revoke'), {
      accessToken: connection.session.accessToken,
      body: {
        enrollmentId: connection.session.enrollmentId,
        refreshToken: connection.session.refreshToken,
      },
    }).catch(() => undefined);
  }
}
