import { ipcMain } from 'electron';
import type { AutomationDefinitionInput } from '../../shared/types.js';
import {
  createWorkspaceAutomation,
  deleteWorkspaceAutomation,
  getAutomationById,
  getAutomationDaemonRuntimeStatus,
  getAutomationRunById,
  listRunEventsForRun,
  listRunsForAutomation,
  listWorkspaceAutomations,
  listWorkspaceAutomationTriage,
  runAutomationNow,
  updateWorkspaceAutomation,
} from '../services/automation.service.js';
import { configureBackgroundWork } from '../services/background-work.service.js';

export function registerAutomationHandlers(quitAndStop: () => void): void {
  ipcMain.handle('automations:set-background-work', (_event, enabled: boolean) =>
    configureBackgroundWork(enabled),
  );
  ipcMain.handle('automations:quit-and-stop', quitAndStop);
  ipcMain.handle('automations:list', (_event, workspaceId: string) => {
    return listWorkspaceAutomations(workspaceId);
  });

  ipcMain.handle('automations:get', (_event, automationId: string) => {
    return getAutomationById(automationId);
  });

  ipcMain.handle(
    'automations:create',
    (_event, workspaceId: string, input: AutomationDefinitionInput) => {
      return createWorkspaceAutomation(workspaceId, input);
    },
  );

  ipcMain.handle(
    'automations:update',
    (_event, automationId: string, input: AutomationDefinitionInput) => {
      return updateWorkspaceAutomation(automationId, input);
    },
  );

  ipcMain.handle('automations:remove', (_event, automationId: string) => {
    deleteWorkspaceAutomation(automationId);
  });

  ipcMain.handle('automations:run-now', (_event, automationId: string) => {
    return runAutomationNow(automationId);
  });

  ipcMain.handle('automations:list-runs', (_event, automationId: string) => {
    return listRunsForAutomation(automationId);
  });

  ipcMain.handle('automations:triage', (_event, workspaceId: string) => {
    return listWorkspaceAutomationTriage(workspaceId);
  });

  ipcMain.handle('automations:get-run', (_event, runId: string) => {
    return getAutomationRunById(runId);
  });

  ipcMain.handle('automations:list-run-events', (_event, runId: string) => {
    return listRunEventsForRun(runId);
  });

  ipcMain.handle('automations:daemon-status', () => {
    return getAutomationDaemonRuntimeStatus();
  });
}
