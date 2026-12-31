import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import {
  createSecretEncryptionLease,
  decryptSecret,
  encryptSecret,
  getSecretStorageStatus,
} from './auth.service.js';
import { SECRET_ENVELOPE_PREFIX } from './secret-vault.service.js';
import {
  runWorkOSDeviceFlow,
  type RunWorkOSDeviceFlowOptions,
  type WorkOSDeviceEnrollFn,
} from './workos-device-auth.service.js';
import {
  base64UrlEncode,
  buildLoopbackRedirectUri,
  createPkceS256Pair,
  isAllowedOidcRedirectUri,
  OIDC_CODE_CHALLENGE_METHOD,
  OIDC_DEFAULT_SCOPES,
  OIDC_MAX_PORT,
  OIDC_MIN_PORT,
  OIDC_PLACEHOLDER_CLIENT_ID,
  OIDC_PLACEHOLDER_ISSUER,
  type AuthErrorCode,
  type DeviceSession,
  type EnrollParams,
  type EnrollResult,
  type SessionRefreshParams,
  type SessionRefreshResult,
  type SessionRevokeParams,
  type SessionRevokeResult,
} from '../../../cloud/contract/auth.js';

export type SyncAuthState = 'signed-out' | 'enrolling' | 'signed-in';

/**
 * Public auth snapshot for IPC/renderer. Tokens MUST NOT appear here; only
 * account identity and expiry cross the boundary.
 */
export interface SyncAuthSnapshot {
  state: SyncAuthState;
  accountId: string | null;
  enrollmentId: string | null;
  expiresAt: string | null;
}

/** Injected HTTP boundary (owned by BYOB-01): exchanges a proof for a session. */
export type EnrollFn = (params: EnrollParams, signal?: AbortSignal) => Promise<EnrollResult>;

/** Injected HTTP boundary: rotates the device session credentials. */
export type RefreshFn = (params: SessionRefreshParams) => Promise<SessionRefreshResult>;

/** Injected HTTP boundary: idempotently revokes the device session. */
export type RevokeFn = (params: SessionRevokeParams) => Promise<SessionRevokeResult>;

/** Opens the system browser. Injected so unit tests never touch Electron. */
export type OpenExternalFn = (url: string) => Promise<void>;

/** The authorization-code callback captured by the loopback listener. */
export interface LoopbackCallback {
  state: string;
  authorizationCode: string;
}

/**
 * Starts an ephemeral 127.0.0.1 callback listener. Injected so unit tests
 * can stub the redirect URI instead of binding real ports.
 * `waitForCallback` resolves with the first well-formed `/callback` hit.
 */
export type ListenLoopbackFn = () => Promise<{
  redirectUri: string;
  waitForCallback: () => Promise<LoopbackCallback>;
  close: () => void;
}>;

export interface SyncAuthServiceDeps {
  userDataDir: string;
  installationId?: string;
  openExternal?: OpenExternalFn;
  listenLoopback?: ListenLoopbackFn;
}

export interface CreatePkceLoginOptions {
  issuer?: string;
  clientId?: string;
  scopes?: readonly string[];
  launchBrowser?: boolean;
  signal?: AbortSignal;
}

export interface CreatePkceLoginResult {
  authorizationUrl: string;
  redirectUri: string;
  state: string;
}

export interface CompletePkceLoginInput {
  state: string;
  authorizationCode: string;
}

const SESSION_FILE_NAME = 'sync-mesh-session.json';
const SESSION_FILE_VERSION = 1;
const SESSION_WRITE_LOCK = 'sync-mesh-session.lock';
const SESSION_REFRESH_LOCK = 'sync-mesh-refresh.lock';
const REFRESH_LOCK_WAIT_MS = 12_000;
const REFRESH_LOCK_RETRY_MS = 100;

/** SQLite's OS-managed lock also releases when the owning process exits. */
function reserveSessionFile(path: string, timeout: number): () => void {
  const db = new Database(path, { timeout });
  try {
    // This file only coordinates access. Credentials stay in the encrypted session file.
    db.exec('BEGIN IMMEDIATE');
  } catch (error) {
    db.close();
    throw error;
  }
  return () => db.close();
}

interface PersistedSyncSession {
  version: number;
  /**
   * The reviewed backend association this session was issued against. Tokens
   * must never be sent to a different backend: runtime compares this to the
   * active backend before use. Null only for sessions persisted before the
   * binding existed (treated as unbound and refused for sync).
   */
  backendId: string | null;
  accountId: string;
  enrollmentId: string;
  /** Preserve the server-issued restriction across daemon restarts. */
  enrollmentClass?: 'ephemeral';
  datasetEpoch: string;
  credentialGeneration: number;
  accessExpiresAt: string;
  displayName?: string;
  accessTokenEncrypted: string;
  refreshTokenEncrypted: string;
}

type SavedEnrollment = Pick<PersistedSyncSession, 'backendId' | 'enrollmentId'>;

function sameEnrollment(left: SavedEnrollment | null, right: SavedEnrollment | null): boolean {
  return left?.backendId === right?.backendId && left?.enrollmentId === right?.enrollmentId;
}

function sameCredential(
  saved: PersistedSyncSession | null,
  expected: PersistedSyncSession,
): saved is PersistedSyncSession {
  return (
    saved?.backendId === expected.backendId &&
    saved.enrollmentId === expected.enrollmentId &&
    saved.credentialGeneration === expected.credentialGeneration &&
    saved.refreshTokenEncrypted === expected.refreshTokenEncrypted
  );
}

interface PendingPkceLogin {
  attemptId: number;
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  issuer: string;
  clientId: string;
  waitForCallback: () => Promise<LoopbackCallback>;
  closeListener: () => void;
  signal?: AbortSignal;
  removeAbortListener: () => void;
}

function errorCodeOf(error: unknown): AuthErrorCode | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return null;
  }
  const code = (error as { code: unknown }).code;
  switch (code) {
    case 'refresh-reuse-detected':
    case 'enrollment-code-used':
    case 'device-limit':
    case 'invalid-proof':
    case 'device-authorization-pending':
    case 'device-authorization-slow-down':
    case 'device-authorization-denied':
    case 'device-authorization-expired':
      return code;
    default:
      return null;
  }
}

/** Human-readable label for auth failures. Never includes tokens or proofs. */
export function describeAuthError(code: AuthErrorCode): string {
  switch (code) {
    case 'device-limit':
      return 'This account has reached its device limit. Revoke a device before enrolling another.';
    case 'refresh-reuse-detected':
      return 'The refresh credential was already rotated. The local session was signed out.';
    case 'enrollment-code-used':
      return 'The enrollment code was already used or has expired.';
    case 'invalid-proof':
      return 'The sign-in proof was rejected. Please try again.';
    case 'device-authorization-pending':
      return 'The device authorization is still waiting for approval.';
    case 'device-authorization-slow-down':
      return 'The device authorization requested slower polling.';
    case 'device-authorization-denied':
      return 'The device authorization was denied.';
    case 'device-authorization-expired':
      return 'The device authorization expired. Please start again.';
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

/**
 * Default system-browser opener. The Electron import is lazy (and injected
 * in tests via deps) so importing this module never requires Electron at
 * module top, which keeps unit tests runnable outside the app runtime.
 */
async function openExternalDefault(url: string): Promise<void> {
  const { shell } = await import('electron');
  await shell.openExternal(url);
}

function pickEphemeralPort(): number {
  return randomInt(OIDC_MIN_PORT, OIDC_MAX_PORT + 1);
}

/**
 * Default 127.0.0.1 listener: binds a random port in 49152-65535, captures the
 * first `/callback?code&state` hit into `waitForCallback`, serves the
 * return-to-app page, and answers everything else 404. An `error` parameter
 * rejects the wait so the caller surfaces the provider's failure.
 */
async function listenLoopbackDefault(): Promise<{
  redirectUri: string;
  waitForCallback: () => Promise<LoopbackCallback>;
  close: () => void;
}> {
  const attempts = 10;
  let server: Server | null = null;
  let redirectUri: string | null = null;
  let lastError: unknown = null;
  let resolveCallback: ((callback: LoopbackCallback) => void) | null = null;
  let rejectCallback: ((error: Error) => void) | null = null;
  const callbackPromise = new Promise<LoopbackCallback>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const candidate = buildLoopbackRedirectUri(pickEphemeralPort());
    const candidateUrl = new URL(candidate);
    const candidateServer = createServer((req, res) => {
      const reqUrl = typeof req.url === 'string' ? new URL(req.url, 'http://127.0.0.1') : null;
      if (reqUrl !== null && reqUrl.pathname === '/callback') {
        const error = reqUrl.searchParams.get('error');
        const code = reqUrl.searchParams.get('code');
        const state = reqUrl.searchParams.get('state');
        if (error !== null) {
          rejectCallback?.(new Error(`OIDC provider returned error: ${error}`));
        } else if (code !== null && code.length > 0 && state !== null && state.length > 0) {
          resolveCallback?.({ state, authorizationCode: code });
        }
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Sign-in complete. You can return to Mezair.');
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found.');
    });
    try {
      await new Promise<void>((resolve, reject) => {
        candidateServer.once('error', reject);
        candidateServer.listen(Number(candidateUrl.port), '127.0.0.1', () => {
          candidateServer.removeAllListeners('error');
          resolve();
        });
      });
      server = candidateServer;
      redirectUri = candidate;
      break;
    } catch (error) {
      lastError = error;
      await new Promise<void>((resolve) => {
        candidateServer.close(() => {
          resolve();
        });
      });
    }
  }
  if (server === null || redirectUri === null) {
    throw new Error(
      `Failed to bind an ephemeral 127.0.0.1 loopback port: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
    );
  }
  const active: Server = server;
  return {
    redirectUri,
    waitForCallback: () => callbackPromise,
    close: () => {
      rejectCallback?.(new Error('OIDC sign-in was cancelled.'));
      active.close();
    },
  };
}

function buildAuthorizationUrl(input: {
  issuer: string;
  clientId: string;
  scopes: readonly string[];
  redirectUri: string;
  state: string;
  nonce: string;
  challenge: string;
}): string {
  const base = input.issuer.replace(/\/+$/, '');
  const params: Array<[string, string]> = [
    ['response_type', 'code'],
    ['client_id', input.clientId],
    ['redirect_uri', input.redirectUri],
    ['scope', input.scopes.join(' ')],
    ['state', input.state],
    ['nonce', input.nonce],
    ['code_challenge', input.challenge],
    ['code_challenge_method', OIDC_CODE_CHALLENGE_METHOD],
  ];
  // WorkOS AuthKit uses the User Management authorization endpoint rather
  // than OIDC discovery; explicitly select AuthKit when this fixed public
  // authority is advertised by a hosted backend.
  try {
    const issuerUrl = new URL(input.issuer);
    if (
      issuerUrl.protocol === 'https:' &&
      issuerUrl.hostname === 'api.workos.com' &&
      issuerUrl.pathname === '/user_management'
    ) {
      params.push(['provider', 'authkit']);
    }
  } catch {
    // The backend descriptor validation owns malformed issuer handling.
  }
  const query = params
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${base}/authorize?${query}`;
}

function toEncryptedPayload(encrypted: Buffer): string {
  return encrypted.toString('base64');
}

function fromEncryptedPayload(payload: string): Buffer {
  return Buffer.from(payload, 'base64');
}

export class SyncAuthService {
  private readonly userDataDir: string;
  private readonly installationId: string;
  private readonly openExternal: OpenExternalFn;
  private readonly listenLoopback: ListenLoopbackFn;
  private pending: PendingPkceLogin | null = null;
  private pkceAttemptId = 0;
  private pendingDeviceAbortController: AbortController | null = null;
  private cached: PersistedSyncSession | null = null;
  private cacheLoaded = false;
  /**
   * Monotonic local epoch bumped on every sign-out/wipe. Async flows capture it
   * before awaiting; a changed epoch afterwards means the session they started
   * under is gone and their result must be discarded instead of persisted.
   */
  private sessionEpoch = 0;
  /** Serializes refresh so concurrent callers share one rotation attempt. */
  private refreshInFlight: Promise<SyncAuthSnapshot> | null = null;

  constructor(deps: SyncAuthServiceDeps) {
    this.userDataDir = deps.userDataDir;
    this.installationId = deps.installationId ?? randomUUID();
    this.openExternal = deps.openExternal ?? openExternalDefault;
    this.listenLoopback = deps.listenLoopback ?? listenLoopbackDefault;
  }

  private sessionFilePath(): string {
    return join(this.userDataDir, SESSION_FILE_NAME);
  }

  private ensureCacheLoaded(): void {
    if (this.cacheLoaded) {
      return;
    }
    try {
      this.cached = this.readSavedSession();
    } catch {
      this.cached = null;
    }
    this.cacheLoaded = true;
  }

  private readSavedSession(): PersistedSyncSession | null {
    let raw: string;
    try {
      raw = readFileSync(this.sessionFilePath(), 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedSyncSession>;
      if (
        parsed.version !== SESSION_FILE_VERSION ||
        typeof parsed.accountId !== 'string' ||
        typeof parsed.enrollmentId !== 'string' ||
        typeof parsed.datasetEpoch !== 'string' ||
        typeof parsed.credentialGeneration !== 'number' ||
        typeof parsed.accessExpiresAt !== 'string' ||
        typeof parsed.accessTokenEncrypted !== 'string' ||
        typeof parsed.refreshTokenEncrypted !== 'string'
      ) {
        return null;
      }
      const session = parsed as PersistedSyncSession;
      // Sessions persisted before backend binding existed are unbound.
      session.backendId = typeof session.backendId === 'string' ? session.backendId : null;
      return session;
    } catch {
      return null;
    }
  }

  private async waitForSessionLock(name: string, waitMs: number): Promise<() => void> {
    const deadline = performance.now() + waitMs;
    for (;;) {
      try {
        return reserveSessionFile(join(this.userDataDir, name), 0);
      } catch (error) {
        if ((error as { code?: string }).code !== 'SQLITE_BUSY' || performance.now() >= deadline) {
          throw error;
        }
        await delay(REFRESH_LOCK_RETRY_MS);
      }
    }
  }

  private updateSession<T>(update: () => T): T {
    mkdirSync(this.userDataDir, { recursive: true });
    const release = reserveSessionFile(join(this.userDataDir, SESSION_WRITE_LOCK), 1_000);
    try {
      return update();
    } finally {
      release();
    }
  }

  private persistSession(session: DeviceSession, backendId: string | null): void {
    this.updateSession(() => this.writeSession(session, backendId, encryptSecret));
  }

  private writeSession(
    session: DeviceSession,
    backendId: string | null,
    encrypt: (value: string) => Buffer,
  ): void {
    const persisted: PersistedSyncSession = {
      version: SESSION_FILE_VERSION,
      backendId,
      accountId: session.accountId,
      enrollmentId: session.enrollmentId,
      ...(session.enrollmentClass === 'ephemeral' ? { enrollmentClass: 'ephemeral' as const } : {}),
      datasetEpoch: session.datasetEpoch,
      credentialGeneration: session.credentialGeneration,
      accessExpiresAt: session.accessExpiresAt,
      accessTokenEncrypted: toEncryptedPayload(encrypt(session.accessToken)),
      refreshTokenEncrypted: toEncryptedPayload(encrypt(session.refreshToken)),
    };
    if (session.displayName !== undefined) {
      persisted.displayName = session.displayName;
    }
    const temporary = `${this.sessionFilePath()}.${randomUUID()}.tmp`;
    let fd: number | undefined;
    try {
      fd = openSync(temporary, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify(persisted, null, 2));
      fsyncSync(fd);
      closeSync(fd);
      fd = undefined;
      renameSync(temporary, this.sessionFilePath());
    } finally {
      if (fd !== undefined) closeSync(fd);
      if (existsSync(temporary)) unlinkSync(temporary);
    }
    this.cached = persisted;
    this.cacheLoaded = true;
  }

  private readRefreshToken(): string | null {
    this.ensureCacheLoaded();
    if (this.cached === null) {
      return null;
    }
    const decrypted = decryptSecret(
      fromEncryptedPayload(this.cached.refreshTokenEncrypted),
      'sync-mesh refresh',
    );
    return decrypted ?? null;
  }

  private wipeSession(expected: SavedEnrollment | null): void {
    this.updateSession(() => {
      const saved = this.readSavedSession();
      if (!sameEnrollment(saved, expected)) {
        this.cached = saved;
        this.cacheLoaded = true;
        this.sessionEpoch += 1;
        return;
      }
      this.clearSession();
    });
  }

  private clearSession(): void {
    this.cached = null;
    this.cacheLoaded = true;
    this.sessionEpoch += 1;
    try {
      if (existsSync(this.sessionFilePath())) {
        unlinkSync(this.sessionFilePath());
      }
    } catch {
      // Best effort: the in-memory session is already cleared.
    }
  }

  async createPkceLogin(options?: CreatePkceLoginOptions): Promise<CreatePkceLoginResult> {
    const signal = options?.signal;
    if (signal?.aborted) throw new Error('Sign-in cancelled.');
    const attemptId = ++this.pkceAttemptId;
    const previous = this.pending;
    if (previous !== null) {
      this.pending = null;
      previous.removeAbortListener();
      previous.closeListener();
    }
    const issuer = options?.issuer ?? OIDC_PLACEHOLDER_ISSUER;
    const clientId = options?.clientId ?? OIDC_PLACEHOLDER_CLIENT_ID;
    const scopes = options?.scopes ?? OIDC_DEFAULT_SCOPES;
    const pair = createPkceS256Pair(randomBytes(32), (data) =>
      createHash('sha256').update(data).digest(),
    );
    const state = base64UrlEncode(randomBytes(32));
    const nonce = base64UrlEncode(randomBytes(32));
    const { redirectUri, waitForCallback, close } = await this.listenLoopback();
    if (signal?.aborted || attemptId !== this.pkceAttemptId) {
      close();
      throw new Error('Sign-in cancelled.');
    }
    if (!isAllowedOidcRedirectUri(redirectUri)) {
      close();
      throw new Error('Loopback listener returned a redirect URI outside the frozen form.');
    }
    const pending: PendingPkceLogin = {
      attemptId,
      state,
      nonce,
      codeVerifier: pair.verifier,
      redirectUri,
      issuer,
      clientId,
      waitForCallback,
      closeListener: close,
      signal,
      removeAbortListener: () => undefined,
    };
    this.pending = pending;
    if (signal !== undefined) {
      const onAbort = () => {
        if (this.pending === pending) this.cancelPendingPkceLogin(pending);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      pending.removeAbortListener = () => signal.removeEventListener('abort', onAbort);
      if (signal.aborted) onAbort();
    }
    if (signal?.aborted || this.pending !== pending || attemptId !== this.pkceAttemptId) {
      throw new Error('Sign-in cancelled.');
    }
    const authorizationUrl = buildAuthorizationUrl({
      issuer,
      clientId,
      scopes,
      redirectUri,
      state,
      nonce,
      challenge: pair.challenge,
    });
    if (options?.launchBrowser === true) {
      await this.openExternal(authorizationUrl);
      if (signal?.aborted || this.pending !== pending || attemptId !== this.pkceAttemptId) {
        throw new Error('Sign-in cancelled.');
      }
    }
    return { authorizationUrl, redirectUri, state };
  }

  /**
   * Resolves with the OIDC provider's loopback callback (code + state). The
   * caller then hands both to completePkceLogin, which verifies the state
   * against the pending login before exchanging.
   */
  waitForPkceCallback(timeoutMs = 5 * 60 * 1000): Promise<LoopbackCallback> {
    const pending = this.pending;
    if (pending === null) {
      return Promise.reject(new Error('No PKCE sign-in is in progress.'));
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const result = Promise.race([
      pending.waitForCallback(),
      new Promise<LoopbackCallback>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error('Timed out waiting for the sign-in callback.')),
          timeoutMs,
        );
      }),
    ]);
    return result.finally(() => {
      if (timeout !== undefined) clearTimeout(timeout);
    });
  }

  async completePkceLogin(
    input: CompletePkceLoginInput,
    enrollFn: EnrollFn,
    backendId: string | null,
  ): Promise<SyncAuthSnapshot> {
    const pending = this.pending;
    if (pending === null || input.state !== pending.state) {
      throw new Error('PKCE state mismatch. No session was written.');
    }
    if (input.authorizationCode.length === 0) {
      throw new Error('Missing authorization code. No session was written.');
    }
    const epoch = this.sessionEpoch;
    const attemptId = pending.attemptId;
    try {
      const session = await enrollFn(
        {
          proof: {
            method: 'oidc-pkce',
            issuer: pending.issuer,
            authorizationCode: input.authorizationCode,
            codeVerifier: pending.codeVerifier,
            redirectUri: pending.redirectUri,
            nonce: pending.nonce,
          },
          installationId: this.installationId,
        },
        pending.signal,
      );
      if (
        pending.signal?.aborted === true ||
        this.pkceAttemptId !== attemptId ||
        this.pending !== pending ||
        this.sessionEpoch !== epoch
      ) {
        throw new Error('Sign-in cancelled.');
      }
      this.persistSession(session, backendId);
      return this.getPublicSnapshot();
    } catch (error) {
      if (
        pending.signal?.aborted === true ||
        this.pkceAttemptId !== attemptId ||
        this.pending !== pending ||
        this.sessionEpoch !== epoch
      ) {
        throw new Error('Sign-in cancelled.');
      }
      throw error;
    } finally {
      pending.removeAbortListener();
      pending.closeListener();
      if (this.pending === pending) this.pending = null;
    }
  }

  private cancelPendingPkceLogin(expected?: PendingPkceLogin): void {
    const pending = this.pending;
    if (expected !== undefined && pending !== expected) return;
    this.pkceAttemptId += 1;
    if (pending === null) return;
    this.pending = null;
    pending.removeAbortListener();
    pending.closeListener();
  }

  async enrollWithCode(
    code: string,
    enrollFn: EnrollFn,
    backendId: string | null,
  ): Promise<SyncAuthSnapshot> {
    const trimmed = code.trim();
    if (trimmed.length === 0) {
      throw new Error('Missing enrollment code. No session was written.');
    }
    const epoch = this.sessionEpoch;
    const session = await enrollFn({
      proof: { method: 'enrollment-code', code: trimmed },
      installationId: this.installationId,
    });
    if (this.sessionEpoch !== epoch) {
      return this.getPublicSnapshot();
    }
    this.persistSession(session, backendId);
    return this.getPublicSnapshot();
  }

  /**
   * Runs WorkOS Device Authorization and persists only the Mezair session
   * returned by the backend. The device code remains inside the flow and the
   * commit guard fences backend switches as well as local sign-out races.
   */
  async enrollWithWorkOSDevice(
    options: Omit<RunWorkOSDeviceFlowOptions, 'enrollFn' | 'installationId'> & {
      launchBrowser?: boolean;
    },
    enrollFn: WorkOSDeviceEnrollFn,
    backendId: string | null,
    canCommit: () => boolean = () => true,
  ): Promise<SyncAuthSnapshot> {
    if (this.pendingDeviceAbortController !== null) {
      this.pendingDeviceAbortController.abort();
    }
    const controller = new AbortController();
    const onCallerAbort = () => controller.abort();
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });
    // Adding an abort listener after the caller has already cancelled does not
    // dispatch an event. Propagate that state explicitly before any network
    // request or challenge callback can run.
    if (options.signal?.aborted === true) controller.abort();
    this.pendingDeviceAbortController = controller;
    const epoch = this.sessionEpoch;
    const { launchBrowser, ...flowOptions } = options;
    try {
      const session = await runWorkOSDeviceFlow({
        ...flowOptions,
        onChallenge: launchBrowser
          ? async ({ verificationUriComplete }) => {
              if (verificationUriComplete === undefined) {
                throw new Error('WorkOS did not return a browser sign-in link. Please try again.');
              }
              await this.openExternal(verificationUriComplete);
            }
          : flowOptions.onChallenge,
        installationId: this.installationId,
        enrollFn,
        signal: controller.signal,
      });
      if (this.sessionEpoch !== epoch || controller.signal.aborted || !canCommit()) {
        if (this.pendingDeviceAbortController === controller) {
          this.pendingDeviceAbortController = null;
        }
        return this.getPublicSnapshot();
      }
      try {
        this.persistSession(session, backendId);
      } catch {
        // A vault or filesystem can become unavailable during browser approval.
        throw Object.assign(new Error('Mezair could not save the authorized device session.'), {
          code: 'session-storage',
        });
      }
      return this.getPublicSnapshot();
    } catch (error) {
      // Local sign-out aborts the flow and invalidates its epoch. Suppress the
      // stale completion; a caller-owned AbortSignal still receives cancel.
      if (this.sessionEpoch !== epoch && options.signal?.aborted !== true) {
        return this.getPublicSnapshot();
      }
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', onCallerAbort);
      if (this.pendingDeviceAbortController === controller) {
        this.pendingDeviceAbortController = null;
      }
    }
  }

  /**
   * Concurrent callers share one rotation in this process. Other processes
   * sharing the profile wait for the rotation and adopt the saved credentials.
   */
  async refreshSession(
    refreshFn: RefreshFn,
    refreshWithinMs = Number.POSITIVE_INFINITY,
  ): Promise<SyncAuthSnapshot> {
    if (this.refreshInFlight !== null) {
      return this.refreshInFlight;
    }
    const run = this.doRefresh(refreshFn, refreshWithinMs).finally(() => {
      this.refreshInFlight = null;
    });
    this.refreshInFlight = run;
    return run;
  }

  private async doRefresh(
    refreshFn: RefreshFn,
    refreshWithinMs: number,
  ): Promise<SyncAuthSnapshot> {
    this.ensureCacheLoaded();
    const requested = this.cached;
    if (requested === null) {
      return this.getPublicSnapshot();
    }
    const epoch = this.sessionEpoch;
    const release = await this.waitForSessionLock(SESSION_REFRESH_LOCK, REFRESH_LOCK_WAIT_MS);
    try {
      if (this.sessionEpoch !== epoch) return this.getPublicSnapshot();
      const saved = (this.cached = this.readSavedSession());
      if (!sameCredential(saved, requested)) return this.getPublicSnapshot();
      if (Date.parse(saved.accessExpiresAt) - Date.now() > refreshWithinMs) {
        return this.getPublicSnapshot();
      }
      const refreshToken = this.readRefreshToken();
      if (refreshToken === null) {
        throw new Error(
          'Saved sync credentials are locked or unavailable. Unlock credential storage before reconnecting. The saved session was retained.',
        );
      }
      const encryption = createSecretEncryptionLease();
      try {
        let rotated: DeviceSession | null;
        try {
          rotated = await refreshFn({ refreshToken, enrollmentId: saved.enrollmentId });
        } catch (error) {
          if (errorCodeOf(error) !== 'refresh-reuse-detected') throw error;
          rotated = null;
        }
        // The server already rotated the token. Retain the result while another
        // process finishes writing, then check that the original still owns the file.
        const releaseWrite = await this.waitForSessionLock(
          SESSION_WRITE_LOCK,
          Number.POSITIVE_INFINITY,
        );
        try {
          if (this.sessionEpoch !== epoch) return this.getPublicSnapshot();
          this.cached = this.readSavedSession();
          if (!sameCredential(this.cached, saved)) return this.getPublicSnapshot();
          if (rotated === null) this.clearSession();
          else
            this.writeSession(
              saved.enrollmentClass === 'ephemeral'
                ? { ...rotated, enrollmentClass: 'ephemeral' }
                : rotated,
              saved.backendId,
              (value) => encryption.encrypt(value),
            );
        } finally {
          releaseWrite();
        }
        return this.getPublicSnapshot();
      } finally {
        encryption.dispose();
      }
    } finally {
      release();
    }
  }

  async revokeSession(revokeFn: RevokeFn): Promise<SyncAuthSnapshot> {
    this.ensureCacheLoaded();
    const cached = this.cached;
    if (cached === null) {
      return this.getPublicSnapshot();
    }
    const refreshToken = this.readRefreshToken();
    try {
      await revokeFn({
        enrollmentId: cached.enrollmentId,
        ...(refreshToken === null ? {} : { refreshToken }),
      });
    } catch (error) {
      const code = errorCodeOf(error);
      if (code === null) {
        throw error;
      }
    }
    this.wipeSession(cached);
    return this.getPublicSnapshot();
  }

  getPublicSnapshot(): SyncAuthSnapshot {
    this.ensureCacheLoaded();
    if (this.cached !== null) {
      return {
        state: 'signed-in',
        accountId: this.cached.accountId,
        enrollmentId: this.cached.enrollmentId,
        expiresAt: this.cached.accessExpiresAt,
      };
    }
    if (this.pending !== null) {
      return { state: 'enrolling', accountId: null, enrollmentId: null, expiresAt: null };
    }
    if (this.pendingDeviceAbortController !== null) {
      return { state: 'enrolling', accountId: null, enrollmentId: null, expiresAt: null };
    }
    return { state: 'signed-out', accountId: null, enrollmentId: null, expiresAt: null };
  }

  /** Writes a device session without going through enroll RPC. Used by the G1 spike injector. */
  installDeviceSession(session: DeviceSession, backendId: string | null): SyncAuthSnapshot {
    this.persistSession(session, backendId);
    return this.getPublicSnapshot();
  }

  /** A provider switch does not rewrap existing Sync tokens. Check the envelopes
   * as well as the selected store without decrypting tokens on every status poll. */
  credentialIssue(
    storage = getSecretStorageStatus(),
  ): 'locked' | 'unavailable' | 'invalid' | undefined {
    this.ensureCacheLoaded();
    if (this.cached === null) return;
    if (storage.state !== 'ready') return storage.state;
    const prefix = `${SECRET_ENVELOPE_PREFIX}vault:`;
    if (
      storage.vault.state !== 'ready' &&
      [this.cached.accessTokenEncrypted, this.cached.refreshTokenEncrypted].some(
        (payload) => fromEncryptedPayload(payload).subarray(0, prefix.length).toString() === prefix,
      )
    )
      return storage.vault.state;
  }

  getAccessToken(): string | null {
    this.ensureCacheLoaded();
    if (this.cached === null) return null;
    return (
      decryptSecret(fromEncryptedPayload(this.cached.accessTokenEncrypted), 'sync-mesh access') ??
      null
    );
  }

  getSessionScopeFields(): {
    accountId: string;
    enrollmentId: string;
    enrollmentClass?: 'ephemeral';
    datasetEpoch: string;
    backendId: string | null;
  } | null {
    this.ensureCacheLoaded();
    if (this.cached === null) return null;
    return {
      accountId: this.cached.accountId,
      enrollmentId: this.cached.enrollmentId,
      ...(this.cached.enrollmentClass === 'ephemeral'
        ? { enrollmentClass: 'ephemeral' as const }
        : {}),
      datasetEpoch: this.cached.datasetEpoch,
      backendId: this.cached.backendId,
    };
  }

  signOutLocal(expected?: SavedEnrollment | null): SyncAuthSnapshot {
    this.ensureCacheLoaded();
    this.cancelPendingLogin();
    this.wipeSession(expected === undefined ? this.cached : expected);
    return this.getPublicSnapshot();
  }

  cancelPendingLogin(): void {
    this.cancelPendingPkceLogin();
    this.pendingDeviceAbortController?.abort();
    this.pendingDeviceAbortController = null;
  }
}

export function createSyncAuthService(deps: SyncAuthServiceDeps): SyncAuthService {
  return new SyncAuthService(deps);
}
