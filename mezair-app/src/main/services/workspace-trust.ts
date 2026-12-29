import { BrowserWindow, dialog } from 'electron';
import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parse } from 'smol-toml';
import { isAcpAgentProvider } from '../../shared/agent-providers.js';
import type {
  AgentProvider,
  MobileStartChatInput,
  MobileWorkspaceChallenge,
} from '../../shared/types.js';

export interface WorkspaceGrant {
  root: string;
  assertUnchanged: () => void;
}

export function checkoutIdentity(repoId: string, path: string) {
  const root = realpathSync(path);
  const stat = statSync(root, { bigint: true });
  if (!stat.isDirectory()) throw new Error('The chat checkout is no longer a directory.');
  return { root, key: JSON.stringify([repoId, root, String(stat.dev), String(stat.ino)]) };
}

// A writable Codex thread may persist project trust without the interactive terminal prompt.
// For a linked worktree the project is the primary checkout, not the worktree directory.
function codexProject(root: string): string {
  for (let dir = root; ; dir = dirname(dir)) {
    const git = join(dir, '.git');
    const meta = statSync(git, { throwIfNoEntry: false });
    if (meta?.isDirectory()) return dir;
    if (meta?.isFile()) {
      const relative = /^gitdir:\s*(.+)$/i.exec(readSmallFile(git).trim())?.[1];
      if (!relative) return dir;
      const gitDir = resolve(dir, relative);
      const common = join(gitDir, 'commondir');
      if (!statSync(common, { throwIfNoEntry: false })) return dir;
      const shared = realpathSync(resolve(gitDir, readSmallFile(common).trim()));
      return basename(shared) === '.git' ? dirname(shared) : dir;
    }
    if (dirname(dir) === dir) return root;
  }
}

function readSmallFile(file: string): string {
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 16_384) throw new Error('Invalid checkout metadata.');
  return readFileSync(file, 'utf8');
}

function hasCodexTrustChoice(project: string): boolean {
  try {
    const home = process.env.CODEX_HOME || join(homedir(), '.codex');
    const config = parse(readFileSync(join(home, 'config.toml'), 'utf8'));
    const projects = config.projects;
    if (!projects || typeof projects !== 'object' || !Object.hasOwn(projects, project))
      return false;
    const entry = (projects as Record<string, unknown>)[project];
    if (!entry || typeof entry !== 'object' || !('trust_level' in entry)) return false;
    return entry.trust_level === 'trusted' || entry.trust_level === 'untrusted';
  } catch {
    // Missing or unreadable configuration never counts as consent.
    return false;
  }
}

interface TrustTarget {
  provider: AgentProvider;
  repoId: string;
  cwd: string;
  readOnly: boolean;
}

function inspect(target: TrustTarget) {
  const { provider, repoId, cwd, readOnly } = target;
  if (provider !== 'muse' && (readOnly || isAcpAgentProvider(provider))) return undefined;
  const { root, key } = checkoutIdentity(repoId, cwd);
  const project = provider === 'muse' ? undefined : codexProject(root);
  // The gateway rebuilds an isolated config before each launch.
  const decided = project && provider !== 'llmgateway' && hasCodexTrustChoice(project);
  const projectKey = project && checkoutIdentity(repoId, project).key;
  const identity = JSON.stringify([provider, key, projectKey]);
  const grant: WorkspaceGrant = {
    root,
    assertUnchanged() {
      if (
        checkoutIdentity(repoId, cwd).key !== key ||
        (project &&
          (codexProject(root) !== project ||
            checkoutIdentity(repoId, project).key !== projectKey)) ||
        (decided && !hasCodexTrustChoice(project))
      ) {
        throw new Error('The checkout or its trust settings changed. Confirm the folder again.');
      }
    },
  };
  return { identity, project, grant, decided };
}

export async function confirmCodexWorkspace(
  target: TrustTarget,
): Promise<WorkspaceGrant | undefined> {
  const info = inspect(target);
  if (!info || info.decided) return info?.grant;
  const options: Electron.MessageBoxOptions = {
    type: 'warning',
    title: 'Codex',
    message: 'Trust this project for Codex?',
    detail:
      info.grant.root +
      (info.project !== info.grant.root ? '\n\nProject: ' + info.project : '') +
      '\n\nStarting a writable chat can save trust for this project in Codex. Project configuration, hooks and tool servers can run code. Continue only if you trust the project.',
    buttons: ['Cancel', 'Trust and continue'],
    defaultId: 0,
    cancelId: 0,
  };
  const parent = BrowserWindow.getFocusedWindow();
  const result = await (parent
    ? dialog.showMessageBox(parent, options)
    : dialog.showMessageBox(options));
  if (result.response !== 1)
    throw new Error('Cancelled before starting Codex. The folder was not trusted.');
  info.grant.assertUnchanged();
  return info.grant;
}

export class WorkspaceTrustRequired extends Error {
  constructor(readonly challenge: MobileWorkspaceChallenge) {
    super('Confirm the checkout on your phone before starting this chat.');
  }
}

const pending = new Map<string, { key: string; expires: number }>();
const ttl = 5 * 60_000;
export type CompanionWorkspaceConfirmation = (target: TrustTarget) => WorkspaceGrant | undefined;

/** Check before creating a thread, taking attachments or stopping a previous agent.
 * The confirmation is an in-process function. No wire value can stand in for this check. */
export function authorizeCompanionWorkspace(
  target: TrustTarget,
  source: string,
  input: Pick<MobileStartChatInput, 'threadId' | 'workspaceId' | 'repoIds' | 'workspaceTrust'>,
): CompanionWorkspaceConfirmation {
  const info = inspect(target);
  const receipt = input.workspaceTrust;
  const key = JSON.stringify([
    source,
    input.workspaceId,
    input.threadId,
    input.repoIds,
    info?.identity,
  ]);
  if (receipt?.token !== undefined) {
    const ticket = pending.get(receipt.token);
    if (receipt.version !== 1 || !ticket || ticket.key !== key || ticket.expires <= Date.now())
      throw new Error(
        'Folder confirmation expired or the checkout changed. Send again to review it.',
      );
    pending.delete(receipt.token);
  } else if (info && !info.decided) {
    if (receipt?.version !== 1)
      throw new Error(
        'This folder needs confirmation. Update Companion or start this chat on Desktop.',
      );
    for (const [token, entry] of pending) {
      if (entry.expires <= Date.now()) pending.delete(token);
    }
    if (pending.size >= 128) pending.delete(pending.keys().next().value!);
    const token = randomUUID();
    pending.set(token, { key, expires: Date.now() + ttl });
    // Never copy absolute host paths into a Mesh command response.
    throw new WorkspaceTrustRequired({
      token,
      provider: target.provider,
      repoId: target.repoId,
      checkout: basename(info.grant.root),
      ...(info.project && info.project !== info.grant.root
        ? { project: basename(info.project) }
        : {}),
    });
  }
  return (actual) => {
    if (
      target.provider !== actual.provider ||
      target.repoId !== actual.repoId ||
      target.cwd !== actual.cwd ||
      (target.readOnly && !actual.readOnly)
    )
      throw new Error('The chat target changed. Confirm the folder again.');
    info?.grant.assertUnchanged();
    return info?.grant;
  };
}
