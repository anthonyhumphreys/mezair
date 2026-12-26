import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import type { CompanionConnection } from './mezair-api';
import { getAccountConnection, setDriveAccountAccess } from './mezair-account';
import { mobileMeshAccountScope, onMobileMeshAccountInvalidated } from './mesh-account-lifecycle';
import { fetchThreads } from './mezair-api';
import { recentVoiceThreads, voiceTurn } from './drive-chat';
import { createDriveNote, fetchDriveVoiceStatus } from './drive-mode-api';

type Workspace = { id: string; name: string };
interface Setup {
  workspaces?: Workspace[];
  revision: string;
  // Older opt-ins only covered workspaceId. Never silently broaden them.
  workspaceIds?: string[];
  workspaceId?: string;
  connection: CompanionConnection;
  scope: string | null;
  notes: boolean;
  alias: string;
}

interface Turn {
  revision: string;
  requestId: string;
  conversationId?: string;
  recent?: boolean;
  threadId?: string;
  target?: 'conductor' | 'workspace';
  workspaceId?: string;
  message?: string;
  history?: string[];
  body?: string;
  id?: string;
  expiresAt?: number;
}

interface DriveBridge {
  addListener(name: string): void;
  removeListeners(count: number): void;
  prepare(): Promise<string | null>;
  configure(
    settings: { pinned?: boolean } & Partial<
      Pick<Setup, 'revision' | 'alias' | 'notes' | 'workspaces'>
    >,
  ): Promise<void>;
  reply(id: string, result: object): void;
  sample(): Promise<boolean>;
  stopSample(): void;
}

export const driveBridge: DriveBridge | undefined =
  Platform.OS === 'ios' ? NativeModules.MezairDriveModeBridge : undefined;

const key = 'mezair.drive.setup.v2';
let generation = 0;
let updating = Promise.resolve();
let active: { id: string; controller: AbortController } | undefined;

function update(work: (version: number) => Promise<void>) {
  const version = ++generation;
  active?.controller.abort();
  const action = updating.then(() => work(version));
  updating = action.catch(() => undefined);
  return action;
}

async function readStoredSetup(): Promise<Setup | null> {
  if (Platform.OS !== 'ios') return null;
  const value = await SecureStore.getItemAsync(key);
  return value ? (JSON.parse(value) as Setup) : null;
}

// Settings can render a new roster while its secure-store update is still queued.
export function driveSetup() {
  return updating.then(readStoredSetup);
}

async function clear() {
  await driveBridge?.configure({});
  await SecureStore.deleteItemAsync(key);
  await setDriveAccountAccess(null);
}

export function disableDrive() {
  if (!driveBridge) return Promise.resolve();
  return update(clear);
}

function sameHost(previous: CompanionConnection, connection: CompanionConnection) {
  return (
    previous.id === connection.id &&
    (previous.authMode ?? 'paired') === (connection.authMode ?? 'paired') &&
    previous.enrollmentId === connection.enrollmentId &&
    previous.token === connection.token &&
    (connection.authMode === 'account' || previous.baseUrl === connection.baseUrl)
  );
}

async function saveSetup(setup: Setup) {
  await SecureStore.setItemAsync(key, JSON.stringify(setup), {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

// Desktop 0.8.6 authorizes counts per workspace. Limit concurrent reads and
// withhold the entire answer if any scoped read fails or returns the wrong ID.
async function readStatus(setup: Setup, signal: AbortSignal) {
  const ids = setup.workspaceIds ?? (setup.workspaceId ? [setup.workspaceId] : []);
  if (!ids.length) throw new Error('Drive Mode needs an available workspace.');
  const totals = { running: 0, blocked: 0, pending: 0, desktop: 0, canSave: false };
  for (let index = 0; index < ids.length; index += 4) {
    if (signal.aborted) throw new Error('Drive request cancelled.');
    const counts = await Promise.all(
      ids.slice(index, index + 4).map((id) => fetchDriveVoiceStatus(setup.connection, id, signal)),
    );
    for (const status of counts) {
      for (const field of ['running', 'blocked', 'pending', 'desktop'] as const) {
        totals[field] += status[field];
        if (!Number.isSafeInteger(totals[field])) throw new Error('Invalid Drive count.');
      }
      if (setup.notes && status.workspaceId === setup.workspaceId) totals.canSave = status.canSave;
    }
  }
  return totals;
}

function sortedWorkspaces(rows: Workspace[]) {
  return rows.map(({ id, name }) => ({ id, name })).sort((a, b) => a.id.localeCompare(b.id));
}

export function enableDrive(
  connection: CompanionConnection,
  ids: string[],
  destination?: { workspaceId: string; alias: string },
  rows?: Workspace[],
) {
  const workspaces = rows && sortedWorkspaces(rows);
  return update(async (version) => {
    const workspaceIds = [...new Set(ids)].sort();
    if (!driveBridge || !workspaceIds.length || workspaceIds.some((id) => !id?.trim()))
      throw new Error('Drive Mode needs an available workspace.');
    if (destination && !workspaceIds.includes(destination.workspaceId))
      throw new Error('Drive Mode needs an available workspace for notes.');
    const account = connection.authMode === 'account' ? await getAccountConnection() : null;
    if (connection.authMode === 'account' && !account)
      throw new Error('Sign in to your account first.');
    const scope = account ? mobileMeshAccountScope(account) : null;
    const revision = Crypto.randomUUID();
    const notes = Boolean(destination);
    const alias = destination?.alias ?? '';
    const setup: Setup = {
      revision,
      workspaceIds,
      workspaces,
      workspaceId: destination?.workspaceId,
      scope,
      connection,
      notes,
      alias,
    };
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const status = await readStatus(setup, controller.signal).finally(() => clearTimeout(timeout));
    if (notes && !status.canSave)
      throw new Error('This host allows status only. Turn off note capture.');
    if (version !== generation) throw new Error('The selected host changed.');
    const message = await driveBridge.prepare();
    if (message) throw new Error(message);
    if (version !== generation) throw new Error('The selected host changed.');
    try {
      await setDriveAccountAccess(scope);
      await saveSetup(setup);
      if (version !== generation) throw new Error('The selected host changed.');
      await driveBridge.configure({
        revision,
        alias,
        notes,
        ...(workspaces ? { workspaces } : {}),
      });
    } catch (error) {
      await clear();
      throw error;
    }
  });
}

export async function checkDriveSelection(connection: CompanionConnection) {
  if (!driveBridge) return;
  const setup = await driveSetup();
  if (setup && !sameHost(setup.connection, connection)) await disableDrive();
}

// Run only for a live overview. Do not send a voice turn, record audio or enable
// notes on connection. iOS owns the microphone and speech permission prompts.
export function connectDrive(connection: CompanionConnection, rows: Workspace[]) {
  if (!driveBridge) return Promise.resolve();
  const workspaces = sortedWorkspaces(rows);
  const workspaceIds = workspaces.map((w) => w.id);
  const scheduled = generation;
  const action = updating.then(async () => {
    if (scheduled !== generation) return;
    const prior = await readStoredSetup();
    if (scheduled !== generation) return;
    if (prior && !sameHost(prior.connection, connection)) return;
    if (!workspaces.length && (!prior || prior.workspaceIds)) {
      active?.controller.abort();
      if (prior) await clear();
      return;
    }
    const account = connection.authMode === 'account' ? await getAccountConnection() : null;
    if (connection.authMode === 'account' && !account) throw new Error('Sign in first.');
    const scope = account ? mobileMeshAccountScope(account) : null;
    if (scheduled !== generation) return;
    if (prior && prior.scope !== scope) {
      await clear();
      return;
    }
    // Pre-roster setups were pinned to a single workspace. Don't migrate their
    // access to all workspaces without a fresh permission check on the phone.
    if (prior && !prior.workspaceIds) {
      const pinned = workspaces.find((w) => w.id === prior.workspaceId);
      if (!pinned) {
        // Retain the original restriction even while the workspace is unavailable.
        active?.controller.abort();
        await driveBridge.configure({});
        await saveSetup({
          ...prior,
          revision: Crypto.randomUUID(),
          workspaces: [],
          notes: false,
          alias: '',
        });
        return;
      }
      if (
        prior.workspaces?.length === 1 &&
        prior.workspaces[0].id === pinned.id &&
        prior.workspaces[0].name === pinned.name
      )
        return;
      active?.controller.abort();
      const setup = { ...prior, revision: Crypto.randomUUID(), workspaces: [pinned] };
      await saveSetup(setup);
      await driveBridge.configure({
        revision: setup.revision,
        notes: setup.notes,
        alias: setup.alias,
        workspaces: [pinned],
        pinned: true,
      });
      return;
    }
    if (prior && JSON.stringify(workspaces) === JSON.stringify(prior.workspaces)) return;
    // A roster write invalidates the active turn, not other queued live rosters.
    // Only explicit setup, host changes and sign-out advance generation.
    const version = scheduled;
    active?.controller.abort();
    if (!prior) {
      const error = await driveBridge.prepare();
      if (error) throw new Error(error);
    }
    if (version !== generation) return;
    const keepNotes =
      !!prior?.notes && !!prior.workspaceId && workspaceIds.includes(prior.workspaceId);
    const setup: Setup = {
      connection,
      scope,
      revision: Crypto.randomUUID(),
      workspaceIds,
      workspaces,
      notes: keepNotes,
      alias: keepNotes ? prior!.alias : '',
      workspaceId: keepNotes ? prior!.workspaceId : undefined,
    };
    try {
      if (!prior) await setDriveAccountAccess(scope);
      await saveSetup(setup);
      if (version !== generation) return;
      await driveBridge.configure({
        revision: setup.revision,
        notes: setup.notes,
        alias: setup.alias,
        workspaces,
      });
    } catch (error) {
      await clear();
      throw error;
    }
  });
  updating = action.catch(() => undefined);
  return action;
}

async function dispatch(turn: Turn, signal: AbortSignal) {
  const setup = await driveSetup();
  if (
    !setup ||
    setup.workspaces?.length === 0 ||
    setup.revision !== turn.revision ||
    signal.aborted
  )
    return { failure: 'denied' };
  const { connection, workspaceId, scope } = setup;
  if (connection.authMode === 'account') {
    const account = await getAccountConnection();
    if (!account || scope !== mobileMeshAccountScope(account)) return { failure: 'denied' };
  }
  if (signal.aborted) return { failure: 'denied' };
  if (turn.recent) {
    const roster = (setup.workspaces ?? []).filter(
      (w) => setup.workspaceIds?.includes(w.id) ?? w.id === setup.workspaceId,
    );
    if (!roster.length) return { failure: 'denied' };
    const threads = await fetchThreads(connection);
    if (signal.aborted) return { failure: 'denied' };
    return {
      threads: recentVoiceThreads({ threads }, roster)
        .slice(0, 6)
        .map((t) => ({
          id: t.id,
          title: (t.title?.trim() || 'Conversation').slice(0, 80),
          workspaceId: t.workspaceId,
        })),
    };
  }
  if (turn.target !== undefined || turn.message !== undefined) {
    if (
      !setup.workspaces?.length ||
      turn.body !== undefined ||
      !turn.message?.trim() ||
      !Array.isArray(turn.history)
    )
      return { failure: 'denied' };
    const { target, message, history, workspaceId: selected, conversationId } = turn;
    if (!conversationId || (target !== 'workspace' && target !== 'conductor'))
      return { failure: 'denied' };
    if (target === 'conductor' && (!setup.workspaceIds?.length || selected !== undefined))
      return { failure: 'denied' };
    const permitted = setup.workspaces.filter((w) =>
      setup.workspaceIds ? setup.workspaceIds.includes(w.id) : setup.workspaceId === w.id,
    );
    if (!permitted.length || (target === 'workspace' && !permitted.some((w) => w.id === selected)))
      return { failure: 'denied' };
    return voiceTurn(
      connection,
      permitted,
      {
        revision: setup.revision,
        conversationId,
        threadId: turn.threadId,
        target,
        workspaceId: selected,
        message,
        history,
      },
      signal,
    );
  }
  if (turn.body === undefined) return readStatus(setup, signal);
  if (!setup.notes || !workspaceId || !turn.id || !turn.expiresAt || turn.expiresAt <= Date.now())
    return { failure: 'denied' };
  await createDriveNote(
    connection,
    {
      source: 'carplay',
      workspaceId,
      body: turn.body,
      voice: { id: turn.id, expiresAt: turn.expiresAt },
    },
    signal,
  );
  return { saved: true };
}

export function subscribeDrive() {
  const bridge = driveBridge;
  if (!bridge) {
    if (Platform.OS === 'ios') void update(clear).catch(() => undefined);
    return;
  }
  const invalidate = onMobileMeshAccountInvalidated(() => {
    void disableDrive().catch(() => undefined);
  });
  const subscription = new NativeEventEmitter(bridge).addListener(
    'DriveTurn',
    (turn: Turn | { cancel: string }) => {
      if ('cancel' in turn) {
        if (active?.id === turn.cancel) active.controller.abort();
        return;
      }
      if (active?.id === turn.requestId) return;
      active?.controller.abort();
      const version = generation;
      const controller = new AbortController();
      active = { id: turn.requestId, controller };
      const finish = (result: object) => {
        if (!controller.signal.aborted && version === generation)
          bridge.reply(turn.requestId, result);
        if (active?.controller === controller) active = undefined;
      };
      void dispatch(turn, controller.signal).then(finish, (error: unknown) => {
        // Unknown failures (including revoked access and malformed replies) cannot use the cache.
        const offline =
          error instanceof Error &&
          /^(Network request failed|machine-route-unavailable|machine-request-timeout|Host connection unavailable\.)/.test(
            error.message,
          );
        finish({ failure: offline ? 'offline' : 'denied' });
      });
    },
  );
  return () => {
    active?.controller.abort();
    active = undefined;
    invalidate();
    subscription.remove();
  };
}
