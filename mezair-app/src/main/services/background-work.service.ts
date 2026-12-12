import { dialog } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';
import type { AutomationDaemonStatus } from '../../shared/types.js';
import { FACTORY_TERMINAL_STAGES } from '../../shared/factories.js';
import { getDb } from '../db/database.js';
import { countEnabledAutomations } from './automation-persistence.service.js';
import { countEnabledDojoConfigs } from './dojo.service.js';
import {
  getAutomationDaemonStatus,
  installAutomationDaemon,
  setBackgroundWorkEnabled,
  isAutomationDaemonMode,
  uninstallAutomationDaemon,
} from './automation-daemon.service.js';

export function backgroundWorkNeeded(): boolean {
  if (countEnabledAutomations() || countEnabledDojoConfigs()) return true;
  // Paused organisation executors still receive remote Resume commands.
  // A stopped factory can still owe a pending cancellation or merge receipt.
  const terminal = FACTORY_TERMINAL_STAGES;
  return Boolean(
    getDb()
      .prepare(
        `
        SELECT 1 FROM factory_definitions AS f
        WHERE json_extract(f.record_json, '$.executionOwner') IS NOT 0
          AND (
            json_extract(f.record_json, '$.status') = 'active'
            OR EXISTS (
              SELECT 1 FROM factory_commands AS c
              WHERE c.factory_id = f.id AND c.status = 'local-activation'
                AND julianday(c.updated_at) > julianday('now', '-10 minutes')
            )
            OR (json_extract(f.record_json, '$.status') = 'paused'
              AND json_extract(f.record_json, '$.definition.access.kind') = 'organization'
              AND json_extract(f.record_json, '$.activatedAt') IS NOT NULL)
            OR EXISTS (
              SELECT 1 FROM factory_runs AS r
              WHERE r.factory_id = f.id AND (
                json_extract(r.record_json, '$.pendingControl') IS NOT NULL
                OR (r.stage NOT IN (${terminal.map(() => '?').join(',')})
                  AND (r.stage NOT IN ('paused','blocked')
                    OR json_extract(f.record_json, '$.definition.access.kind') = 'organization'))
              )
            )
          )
        LIMIT 1
      `,
      )
      .get(...terminal),
  );
}

export function reconcileAutomationDaemon(): AutomationDaemonStatus {
  const status = getAutomationDaemonStatus();
  if (!status.supported || isAutomationDaemonMode()) return status;
  if (status.enabled && backgroundWorkNeeded()) {
    const result = installAutomationDaemon();
    if (!result.loaded || !result.installed)
      throw new Error(result.lastError ?? 'Could not start background work.');
    return result;
  }
  return status.loaded || status.installed ? uninstallAutomationDaemon() : status;
}

// Config and run-control writes have already committed. Report a service failure
// separately so callers still receive the saved state and don't repeat the write.
export function reconcileAfterSave(): void {
  try {
    reconcileAutomationDaemon();
  } catch (error) {
    dialog.showErrorBox('Changes saved, but background work could not be updated', String(error));
  }
}

export async function configureBackgroundWork(enabled: boolean): Promise<AutomationDaemonStatus> {
  if (enabled && !getAutomationDaemonStatus().supported)
    throw new Error('Background work is unavailable on this device.');
  setBackgroundWorkEnabled(enabled);
  let status = reconcileAutomationDaemon();
  // launchctl bootout accepts the request before the process has exited.
  // Allow for launchd's five-second termination grace period without blocking Electron.
  for (let retry = 0; !enabled && status.loaded && retry < 30; retry++) {
    await delay(200);
    status = getAutomationDaemonStatus();
    if (status.enabled) throw new Error('Background work was enabled in another window.');
  }
  if (!enabled && (status.installed || status.loaded))
    throw new Error('Could not stop background work.');
  return status;
}
