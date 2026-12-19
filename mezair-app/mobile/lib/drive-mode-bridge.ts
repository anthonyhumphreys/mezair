import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import type { CompanionConnection } from './mezair-api';
import { getAccountConnection, setDriveAccountAccess } from './mezair-account';
import { mobileMeshAccountScope, onMobileMeshAccountInvalidated } from './mesh-account-lifecycle';
import { createDriveNote, fetchDriveVoiceStatus } from './drive-mode-api';

interface Setup {
  revision: string;
  workspaceId: string;
  connection: CompanionConnection;
  scope: string | null;
  notes: boolean;
  alias: string;
}

interface Turn {
  revision: string;
  requestId: string;
  body?: string;
  id?: string;
  expiresAt?: number;
}

interface DriveBridge {
  addListener(name: string): void;
  removeListeners(count: number): void;
  prepare(): Promise<string | null>;
  configure(settings: Partial<Pick<Setup, 'revision' | 'alias' | 'notes'>>): Promise<void>;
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

export async function driveSetup(): Promise<Setup | null> {
  if (Platform.OS !== 'ios') return null;
  const value = await SecureStore.getItemAsync(key);
  return value ? (JSON.parse(value) as Setup) : null;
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

export function enableDrive(
  connection: CompanionConnection,
  workspaceId: string,
  alias: string,
  notes: boolean,
) {
  return update(async (version) => {
    if (!driveBridge || !workspaceId) throw new Error('Choose a workspace first.');
    const message = await driveBridge.prepare();
    if (message) throw new Error(message);
    const account = connection.authMode === 'account' ? await getAccountConnection() : null;
    if (connection.authMode === 'account' && !account)
      throw new Error('Sign in to your account first.');
    const scope = account ? mobileMeshAccountScope(account) : null;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const status = await fetchDriveVoiceStatus(connection, workspaceId, controller.signal).finally(
      () => clearTimeout(timeout),
    );
    if (notes && !status.canSave)
      throw new Error('This host allows status only. Turn off note capture.');
    if (version !== generation) throw new Error('The selected host or workspace changed.');
    const revision = Crypto.randomUUID();
    const setup: Setup = { revision, workspaceId, scope, connection, notes, alias };
    try {
      await setDriveAccountAccess(scope);
      await SecureStore.setItemAsync(key, JSON.stringify(setup), {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
      if (version !== generation) throw new Error('The selected host or workspace changed.');
      await driveBridge.configure({ revision, alias, notes });
    } catch (error) {
      await clear();
      throw error;
    }
  });
}

export async function checkDriveSelection(
  connection: CompanionConnection,
  workspaceId: string | null,
) {
  if (!driveBridge) return;
  const setup = await driveSetup();
  if (!setup) return;
  const previous = setup.connection;
  if (
    workspaceId !== setup.workspaceId ||
    previous.id !== connection.id ||
    previous.authMode !== connection.authMode ||
    previous.enrollmentId !== connection.enrollmentId ||
    previous.token !== connection.token ||
    previous.baseUrl !== connection.baseUrl
  )
    await disableDrive();
}

async function dispatch(turn: Turn, signal: AbortSignal) {
  const setup = await driveSetup();
  if (!setup || setup.revision !== turn.revision || signal.aborted) return { failure: 'denied' };
  const { connection, workspaceId, scope } = setup;
  if (connection.authMode === 'account') {
    const account = await getAccountConnection();
    if (!account || scope !== mobileMeshAccountScope(account)) return { failure: 'denied' };
  }
  if (signal.aborted) return { failure: 'denied' };
  if (turn.body === undefined) {
    const { running, blocked, pending, desktop, canSave } = await fetchDriveVoiceStatus(
      connection,
      workspaceId,
      signal,
    );
    return { running, blocked, pending, desktop, canSave: setup.notes && canSave };
  }
  if (!setup.notes || !turn.id || !turn.expiresAt || turn.expiresAt <= Date.now())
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
