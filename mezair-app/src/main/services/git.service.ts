import { checkoutHead } from './git-head.js';
import { simpleGit, type SimpleGit } from 'simple-git';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  RepoInfo,
  GitStatusResult,
  GitFileChange,
  GitFileStatus,
  GitLogEntry,
  GitBranchInfo,
  GitDiffResult,
  GitPullRequestCreateResult,
} from '../../shared/types.js';
import {
  buildSingleHunkPatch,
  parseFileDiff,
  selectHunk,
  type GitHunkAction,
} from '../../shared/git-hunks.js';
import { parseAdoRemoteUrl, parseGitHubRemoteUrl } from './code-review-pr.service.js';
import { getSettings } from './settings.service.js';
import { acquireCheckpointPaths } from './chat-checkpoint-locks.js';
import { runReviewedGit, type ReviewedGitOptions } from './git-reviewed-command.js';
import { callLlm } from './llm.service.js';

const execFileAsync = promisify(execFile);
const COMMIT_MESSAGE_DIFF_LIMIT = 18_000;
const CONVENTIONAL_COMMIT_TYPES = new Set([
  'feat',
  'fix',
  'docs',
  'test',
  'refactor',
  'chore',
  'build',
  'ci',
  'perf',
  'style',
]);

type CommitStatusFile = {
  path: string;
  index: string;
  working_dir: string;
};

export function isGitRepo(dirPath: string): boolean {
  return fs.existsSync(path.join(dirPath, '.git'));
}

export function repoIdFromPath(dirPath: string): string {
  return crypto.createHash('sha256').update(dirPath).digest('hex').slice(0, 16);
}

function gitClient(repoPath: string): SimpleGit {
  return simpleGit(repoPath);
}

async function readLog(repoPath: string, count: number, decorate = false) {
  try {
    return await gitClient(repoPath).log({
      maxCount: count,
      ...(decorate ? { '--decorate': null } : {}),
    });
  } catch (error) {
    if ((await checkoutHead(repoPath)) === null) return null;
    throw error;
  }
}

export async function getRepoMetadata(
  repoPath: string,
): Promise<Omit<RepoInfo, 'status' | 'lastIndexed'>> {
  const git = gitClient(repoPath);

  const [remotes, branches, log] = await Promise.all([
    git.getRemotes(true),
    git.branch(),
    readLog(repoPath, 1),
  ]);

  const remoteUrl = remotes.find((r) => r.name === 'origin')?.refs?.fetch;
  const defaultBranch = branches.current || (await git.raw(['branch', '--show-current'])).trim();
  const branchCount = branches.all.length;
  const lastCommit = log?.latest;

  // Count tracked files
  const lsFiles = await git.raw(['ls-files']);
  const fileCount = lsFiles.trim().split('\n').filter(Boolean).length;

  return {
    id: repoIdFromPath(repoPath),
    name: path.basename(repoPath),
    path: repoPath,
    remoteUrl,
    defaultBranch,
    languages: [], // populated by indexer
    fileCount,
    branchCount,
    lastCommitMessage: lastCommit?.message,
    lastCommitDate: lastCommit?.date,
  };
}

export async function getRecentCommits(
  repoPath: string,
  count = 10,
): Promise<{ hash: string; message: string; author: string; date: string }[]> {
  const log = await readLog(repoPath, count);
  if (!log) return [];
  return log.all.map((c) => ({
    hash: c.hash.slice(0, 8),
    message: c.message,
    author: c.author_name,
    date: c.date,
  }));
}

export async function getDiffStatSinceDate(
  repoPath: string,
  sinceDate: string,
): Promise<{ filesChanged: number; insertions: number; deletions: number }> {
  const git = gitClient(repoPath);
  try {
    const diff = await git.raw(['diff', '--stat', `--since=${sinceDate}`, 'HEAD']);
    const match = diff.match(/(\d+) files? changed(?:, (\d+) insertions?)?(?:, (\d+) deletions?)?/);
    if (!match) return { filesChanged: 0, insertions: 0, deletions: 0 };
    return {
      filesChanged: parseInt(match[1], 10) || 0,
      insertions: parseInt(match[2], 10) || 0,
      deletions: parseInt(match[3], 10) || 0,
    };
  } catch {
    return { filesChanged: 0, insertions: 0, deletions: 0 };
  }
}

export async function getCurrentBranch(repoPath: string): Promise<string> {
  const git = gitClient(repoPath);
  return (await git.raw(['branch', '--show-current'])).trim();
}

export async function branchExists(repoPath: string, branchName: string): Promise<boolean> {
  const git = gitClient(repoPath);
  const branches = await git.branch(['-a']);
  return branches.all.includes(branchName);
}

export async function checkoutBranch(
  repoPath: string,
  branchName: string,
  create = false,
): Promise<void> {
  const git = gitClient(repoPath);
  if (create) {
    await git.checkoutLocalBranch(branchName);
  } else {
    await git.checkout(branchName);
  }
}

export async function stashChanges(repoPath: string): Promise<string | null> {
  const git = gitClient(repoPath);
  const status = await git.status();
  if (status.files.length === 0) return null;
  await git.stash(['push', '-m', 'Mezair BA session auto-stash']);
  return 'stash@{0}';
}

export async function popStash(repoPath: string): Promise<void> {
  const git = gitClient(repoPath);
  try {
    await git.stash(['pop']);
  } catch {
    // stash may be empty — swallow the error
  }
}

export async function hasUncommittedChanges(repoPath: string): Promise<boolean> {
  const git = gitClient(repoPath);
  const status = await git.status();
  return status.files.length > 0;
}

export async function autoCommit(repoPath: string, message: string): Promise<void> {
  const git = gitClient(repoPath);
  await git.add('.');
  await git.commit(message);
}

// ---------------------------------------------------------------------------
// Git Client — full operations
// ---------------------------------------------------------------------------

function mapFileStatus(index: string, working: string): GitFileStatus {
  if (index === '?' || working === '?') return 'untracked';
  if (index === 'U' || working === 'U') return 'conflicted';
  if (index === 'A' || working === 'A') return 'added';
  if (index === 'D' || working === 'D') return 'deleted';
  if (index === 'R' || working === 'R') return 'renamed';
  if (index === 'C' || working === 'C') return 'copied';
  return 'modified';
}

export async function getFullStatus(repoPath: string): Promise<GitStatusResult> {
  const git = gitClient(repoPath);
  const status = await git.status();

  const files: GitFileChange[] = status.files.map((f) => ({
    path: f.path,
    status: mapFileStatus(f.index, f.working_dir),
    staged: f.index !== ' ' && f.index !== '?' && f.index !== '!',
    workingTreeChanged: f.working_dir !== ' ',
    oldPath: (f as unknown as { from?: string }).from || undefined,
  }));

  return {
    branch: status.current ?? 'HEAD',
    ahead: status.ahead,
    behind: status.behind,
    tracking: status.tracking ?? undefined,
    files,
  };
}

export async function generateConventionalCommitMessage(repoPath: string): Promise<string> {
  const git = gitClient(repoPath);
  const status = await git.status();
  if (status.files.length === 0) {
    throw new Error('There are no repository changes to commit.');
  }

  const heuristic = generateHeuristicConventionalCommitMessage(status.files);

  try {
    const context = await buildCommitMessageContext(git, status.files);
    const response = await callLlm(buildCommitMessagePrompt(context, heuristic), 160, 0.2, 1, {
      cwd: repoPath,
      taskClass: 'short-summary',
    });
    const message = normaliseLlmCommitMessage(response);
    if (message) return message;
    console.warn('[Git] LLM returned an invalid commit message; using heuristic fallback.');
  } catch (err) {
    console.warn(
      '[Git] Failed to generate commit message with LLM; using heuristic fallback:',
      err,
    );
  }

  return heuristic;
}

export async function createPullRequestFromChanges(
  repoId: string,
  repoName: string,
  repoPath: string,
): Promise<GitPullRequestCreateResult> {
  const git = gitClient(repoPath);
  const status = await git.status();
  const remoteUrl = await getOriginRemoteUrl(git);
  if (!remoteUrl) {
    throw new Error('Creating a pull request requires an origin remote.');
  }
  if (!status.current) {
    throw new Error('Creating a pull request requires a named branch.');
  }
  if (status.files.length === 0) {
    throw new Error('There are no repository changes to turn into a pull request.');
  }

  const commitMessage = await generateConventionalCommitMessage(repoPath);
  await git.add('.');
  const commit = await git.commit(commitMessage);
  const branch = status.current;
  await pushBranch(repoPath, 'origin', branch, !status.tracking);
  const baseBranch = await resolveDefaultBaseBranch(git, branch);
  const pullRequestUrl = await createProviderPullRequest(
    remoteUrl,
    branch,
    baseBranch,
    commitMessage,
  );

  return {
    repoId,
    repoName,
    branch,
    baseBranch,
    commitHash: commit.commit,
    commitMessage,
    pullRequestUrl,
  };
}

export async function stageFiles(repoPath: string, paths: string[]): Promise<void> {
  const git = gitClient(repoPath);
  paths.forEach((value) => assertRepoRelativePath(repoPath, value));
  await git.raw(['--literal-pathspecs', 'add', '--', ...paths]);
}

export async function unstageFiles(repoPath: string, paths: string[]): Promise<void> {
  const git = gitClient(repoPath);
  const status = await git.status();
  const targets = new Set(paths);
  for (const rename of status.renamed) if (targets.has(rename.to)) targets.add(rename.from);
  await git.raw(['--literal-pathspecs', 'reset', 'HEAD', '--', ...targets]);
}

export async function discardFiles(
  repoPath: string,
  paths: string[],
  assertCanDiscard?: () => void,
): Promise<void> {
  paths.forEach((value) => assertRepoRelativePath(repoPath, value));
  const release = acquireCheckpointPaths([repoPath]);
  try {
    assertCanDiscard?.();
    const git = gitClient(repoPath);
    // Separate untracked from tracked
    const status = await git.status();
    const untracked = new Set(status.not_added);

    const tracked = paths.filter((p) => !untracked.has(p));
    const untrackedToRemove = paths.filter((p) => untracked.has(p));

    assertCanDiscard?.();
    if (tracked.length > 0) {
      await git.raw(['--literal-pathspecs', 'checkout', '--', ...tracked]);
    }
    for (const f of untrackedToRemove) {
      const fullPath = path.join(repoPath, f);
      if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    }
  } finally {
    release();
  }
}

export async function commitChanges(repoPath: string, message: string): Promise<string> {
  const git = gitClient(repoPath);
  const resolvedMessage = message.trim() || (await generateConventionalCommitMessage(repoPath));
  const result = await git.commit(resolvedMessage);
  return result.commit;
}

export async function pushBranch(
  repoPath: string,
  remote = 'origin',
  branch?: string,
  setUpstream = false,
): Promise<string> {
  const git = gitClient(repoPath);
  const args: string[] = [];
  if (setUpstream) args.push('-u');
  args.push(remote);
  if (branch) args.push(branch);
  const result = await git.push(args);
  return result?.pushed?.[0]?.local ?? branch ?? 'pushed';
}

async function runCheckoutCommand(
  repoPath: string,
  args: string[],
  options?: ReviewedGitOptions,
): Promise<string> {
  const result = await runReviewedGit(repoPath, args, options);
  if (result.code !== 0)
    throw new Error(
      result.stderr.trim() || result.stdout.trim() || 'Git checkout operation failed.',
    );
  return result.stdout.trim() || 'Completed';
}

export async function pullBranch(
  repoPath: string,
  remote = 'origin',
  branch?: string,
): Promise<string> {
  const release = acquireCheckpointPaths([repoPath]);
  try {
    const args = ['pull', '--progress', remote, ...(branch ? [branch] : [])];
    return await runCheckoutCommand(repoPath, args, {
      timeoutMs: 30 * 60_000,
      idleTimeoutMs: 5 * 60_000,
      label: 'Git pull',
    });
  } finally {
    release();
  }
}

export async function fetchRemote(repoPath: string, remote = 'origin'): Promise<void> {
  const git = gitClient(repoPath);
  await git.fetch(remote, ['--prune']);
}

export async function fetchRef(
  repoPath: string,
  remote: string,
  sourceRef: string,
  targetRef?: string,
): Promise<void> {
  const git = gitClient(repoPath);
  const refspec = targetRef ? `${sourceRef}:${targetRef}` : sourceRef;
  await git.fetch(remote, refspec, ['--force', '--prune']);
}

export async function getLog(repoPath: string, count = 50): Promise<GitLogEntry[]> {
  const log = await readLog(repoPath, count, true);
  if (!log) return [];
  return log.all.map((c) => ({
    hash: c.hash,
    shortHash: c.hash.slice(0, 7),
    message: c.message,
    author: c.author_name,
    date: c.date,
    refs: c.refs || undefined,
  }));
}

export async function listBranches(repoPath: string): Promise<GitBranchInfo[]> {
  const git = gitClient(repoPath);
  const branches = await git.branch(['-vv']);
  return branches.all.map((name) => {
    const info = branches.branches[name];
    return {
      name,
      current: info?.current ?? false,
      lastCommit: info?.commit?.slice(0, 7),
      tracking: info?.label?.match(/\[(.+?)\]/)?.[1],
    };
  });
}

export async function createBranch(
  repoPath: string,
  name: string,
  startPoint?: string,
): Promise<void> {
  const release = acquireCheckpointPaths([repoPath]);
  try {
    await runCheckoutCommand(repoPath, [
      'checkout',
      '-b',
      name,
      ...(startPoint ? [startPoint] : []),
    ]);
  } finally {
    release();
  }
}

export async function switchBranch(repoPath: string, name: string): Promise<void> {
  const release = acquireCheckpointPaths([repoPath]);
  try {
    await runCheckoutCommand(repoPath, ['checkout', name]);
  } finally {
    release();
  }
}

export async function deleteBranch(repoPath: string, name: string, force = false): Promise<void> {
  const git = gitClient(repoPath);
  await git.branch([force ? '-D' : '-d', name]);
}

export async function addWorktree(
  repoPath: string,
  worktreePath: string,
  branchName: string,
  startPoint = 'HEAD',
): Promise<void> {
  const git = gitClient(repoPath);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  await git.raw(['worktree', 'add', '-b', branchName, worktreePath, startPoint]);
}

/**
 * Removes a linked worktree. By default Git refuses dirty or locked worktrees, so user work is
 * kept. Pass `force` only for a disposable worktree Mezair created and filled itself.
 */
export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  options: { force?: boolean } = {},
): Promise<void> {
  const git = gitClient(repoPath);
  try {
    await git.raw(
      options.force
        ? ['worktree', 'remove', '--force', worktreePath]
        : ['worktree', 'remove', worktreePath],
    );
  } finally {
    await git.raw(['worktree', 'prune']).catch(() => undefined);
  }
}

async function reviewedFilePatch(
  repoPath: string,
  filePath: string,
  staged: boolean,
): Promise<string> {
  assertRepoRelativePath(repoPath, filePath);
  const git = gitClient(repoPath);
  const tracked = await git
    .raw(['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', filePath])
    .then(
      () => true,
      () => false,
    );
  const args = [
    '--literal-pathspecs',
    'diff',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--binary',
    '--unified=3',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    ...(!tracked && !staged ? ['--no-index'] : []),
    ...(staged ? ['--cached'] : []),
    '--',
    ...(!tracked && !staged ? ['/dev/null'] : []),
    filePath,
  ];
  const result = await runReviewedGit(repoPath, args);
  if (result.code !== 0 && !(!tracked && !staged && result.code === 1))
    throw new Error('Could not read the reviewed diff.');
  return result.stdout;
}

async function assertNotSubmodulePath(repoPath: string, filePath: string): Promise<void> {
  const entry = await runReviewedGit(repoPath, [
    '--literal-pathspecs',
    'ls-files',
    '--stage',
    '-z',
    '--',
    filePath,
  ]);
  if (entry.stdout.split('\0').some((line) => line.startsWith('160000 ')))
    throw new Error(
      'Review and discard submodule files inside the submodule. Its working files were not changed.',
    );
}

/** Reverse exactly the reviewed patch. Git rejects overlapping concurrent edits. */
export async function discardReviewedFile(
  repoPath: string,
  filePath: string,
  fingerprint: string,
  assertCanDiscard?: () => void,
): Promise<void> {
  const release = acquireCheckpointPaths([repoPath]);
  try {
    assertCanDiscard?.();
    const patch = await reviewedFilePatch(repoPath, filePath, false);
    await assertNotSubmodulePath(repoPath, filePath);
    if (!patch || crypto.createHash('sha256').update(patch).digest('hex') !== fingerprint)
      throw new Error(
        'This file changed since it was shown. Refresh and review it before discarding.',
      );
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezair-discard-'));
    try {
      const patchPath = path.join(dir, 'reviewed.patch');
      fs.writeFileSync(patchPath, patch);
      assertCanDiscard?.();
      await execFileAsync(
        'git',
        ['apply', '--reverse', '--binary', '--whitespace=nowarn', patchPath],
        { cwd: repoPath, timeout: 30000 },
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    release();
  }
}

export async function getFileDiff(
  repoPath: string,
  filePath: string,
  staged: boolean,
): Promise<GitDiffResult> {
  const git = gitClient(repoPath);

  const hunks = await reviewedFilePatch(repoPath, filePath, staged);

  // Get old/new content for the diff viewer
  let oldContent = '';
  let newContent = '';

  try {
    if (staged) {
      oldContent = await git.raw(['show', `HEAD:${filePath}`]).catch(() => '');
      newContent = await git.raw(['show', `:${filePath}`]).catch(() => '');
    } else {
      oldContent = await git.raw(['show', `HEAD:${filePath}`]).catch(() => '');
      const fullPath = path.join(repoPath, filePath);
      newContent = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf-8') : '';
    }
  } catch {
    // New/deleted files won't have both versions
  }

  return {
    filePath,
    oldContent,
    newContent,
    hunks,
    reviewFingerprint: crypto.createHash('sha256').update(hunks).digest('hex'),
  };
}

/** Rejects absolute paths and paths that escape the repository root. */
export function assertRepoRelativePath(repoPath: string, filePath: string): void {
  if (!filePath || path.isAbsolute(filePath))
    throw new Error('A repository-relative path is required.');
  const resolved = path.resolve(repoPath, filePath);
  const root = path.resolve(repoPath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error('The path is outside the repository.');
  }
}

/**
 * Applies one hunk of a file's current diff: `stage` copies it into the index,
 * `unstage` removes it from the index, and `discard` reverts it in the working
 * tree. The renderer passes the fingerprint it rendered; a hunk that changed
 * since is refused rather than applied to the wrong lines.
 */
export async function applyFileHunk(
  repoPath: string,
  filePath: string,
  hunkIndex: number,
  fingerprint: string,
  action: GitHunkAction,
  assertCanDiscard?: () => void,
): Promise<void> {
  const release = action === 'discard' ? acquireCheckpointPaths([repoPath]) : () => undefined;
  try {
    if (action === 'discard') assertCanDiscard?.();
    assertRepoRelativePath(repoPath, filePath);
    if (!Number.isInteger(hunkIndex) || hunkIndex < 0) throw new Error('Invalid hunk.');
    if (action !== 'stage' && action !== 'unstage' && action !== 'discard') {
      throw new Error('Invalid hunk action.');
    }
    const git = gitClient(repoPath);
    if (
      action === 'unstage' &&
      (await git.status()).renamed.some(
        (rename) => rename.to === filePath || rename.from === filePath,
      )
    )
      throw new Error('Unstage renamed files as a whole file to preserve both paths.');
    const diff = await reviewedFilePatch(repoPath, filePath, action === 'unstage');
    if (action === 'discard') await assertNotSubmodulePath(repoPath, filePath);
    const parsed = parseFileDiff(diff);
    if (parsed.binary) throw new Error('Binary changes cannot be split into hunks.');
    const hunk = selectHunk(parsed, hunkIndex, fingerprint);
    const patch = buildSingleHunkPatch(parsed, hunk);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezair-hunk-'));
    const patchFile = path.join(dir, 'hunk.patch');
    try {
      fs.writeFileSync(patchFile, patch, 'utf-8');
      const args =
        action === 'stage'
          ? ['apply', '--cached', '--whitespace=nowarn', patchFile]
          : action === 'unstage'
            ? ['apply', '--cached', '-R', '--whitespace=nowarn', patchFile]
            : ['apply', '-R', '--whitespace=nowarn', patchFile];
      if (action === 'discard') assertCanDiscard?.();
      await execFileAsync('git', args, { cwd: repoPath, timeout: 30_000 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    release();
  }
}

export async function mergeBranch(repoPath: string, branch: string): Promise<string> {
  const release = acquireCheckpointPaths([repoPath]);
  try {
    return await runCheckoutCommand(repoPath, ['merge', branch]);
  } finally {
    release();
  }
}

function generateHeuristicConventionalCommitMessage(files: CommitStatusFile[]): string {
  const paths = files.map((file) => file.path);
  const type = inferCommitType(paths, files);
  const scope = inferCommitScope(paths);
  const action = inferCommitAction(files);
  const subject = `${action} ${scope ? scope.replace(/[-_]/g, ' ') : 'workspace changes'}`;

  return `${type}${scope ? `(${scope})` : ''}: ${subject}`.slice(0, 120);
}

async function buildCommitMessageContext(
  git: SimpleGit,
  files: CommitStatusFile[],
): Promise<string> {
  const stagedFiles = files.filter((file) => isStagedStatus(file));
  const targetFiles = stagedFiles.length > 0 ? stagedFiles : files;
  const diffArgs = stagedFiles.length > 0 ? ['diff', '--cached'] : ['diff'];
  const [diffStat, diff] = await Promise.all([
    git.raw([...diffArgs, '--stat']).catch(() => ''),
    git.raw(diffArgs).catch(() => ''),
  ]);
  const statusLines = targetFiles
    .map((file) => `${file.index}${file.working_dir} ${file.path}`)
    .join('\n');
  const mode =
    stagedFiles.length > 0
      ? 'Use staged changes only.'
      : 'No staged changes were found; use the full working tree.';

  return [
    `Mode: ${mode}`,
    '',
    'Changed files:',
    statusLines || '(none)',
    '',
    'Diff stat:',
    diffStat.trim() || '(no diff stat available)',
    '',
    'Diff:',
    truncateForPrompt(diff.trim() || '(no textual diff available)', COMMIT_MESSAGE_DIFF_LIMIT),
  ].join('\n');
}

function buildCommitMessagePrompt(context: string, heuristic: string): string {
  return [
    'Generate exactly one Git conventional commit message for these repository changes.',
    '',
    'Rules:',
    '- Return one line only. No markdown, no quotes, no code fence, no explanation.',
    '- Use format: type(scope): subject',
    '- Valid types: feat, fix, docs, test, refactor, chore, build, ci, perf, style.',
    '- Use a short lowercase scope when a clear area exists; omit the scope if not.',
    '- Keep the subject imperative and specific, ideally under 72 characters.',
    '- Do not include a body, footer, issue reference, or co-author trailer.',
    '',
    `Heuristic fallback if unsure: ${heuristic}`,
    '',
    context,
  ].join('\n');
}

function normaliseLlmCommitMessage(response: string): string | null {
  const withoutFences = response.replace(/```[a-zA-Z0-9_-]*\n?/g, '').replace(/```/g, '');
  const lines = withoutFences
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    const cleaned = line
      .replace(/^[-*]\s+/, '')
      .replace(/^["'`]+|["'`]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const match = cleaned.match(/^([a-zA-Z]+)(?:\(([^)]+)\))?:\s+(.+)$/);
    if (!match) continue;

    const type = match[1].toLowerCase();
    if (!CONVENTIONAL_COMMIT_TYPES.has(type)) continue;

    const scope = match[2] ? sanitiseCommitScope(match[2]) : '';
    const subject = match[3]
      .replace(/(?:\s+Co-authored-by:.*)$/i, '')
      .replace(/[.!?]+$/g, '')
      .trim();
    if (!subject) continue;

    const message = `${type}${scope ? `(${scope})` : ''}: ${subject}`.slice(0, 120);
    if (isValidConventionalCommitMessage(message)) return message;
  }

  return null;
}

function isValidConventionalCommitMessage(message: string): boolean {
  if (/co-authored-by/i.test(message)) return false;
  return /^(feat|fix|docs|test|refactor|chore|build|ci|perf|style)(\([a-z0-9._-]+\))?: .{3,100}$/.test(
    message,
  );
}

function isStagedStatus(file: CommitStatusFile): boolean {
  return file.index !== ' ' && file.index !== '?' && file.index !== '!';
}

function truncateForPrompt(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}\n\n[diff truncated to ${maxChars} characters]`;
}

function inferCommitType(paths: string[], files: CommitStatusFile[]): string {
  if (paths.every((filePath) => /\.(md|mdx|rst|txt)$/i.test(filePath))) return 'docs';
  if (
    paths.some((filePath) =>
      /(^|\/)(__tests__|tests?|specs?)(\/|$)|\.(test|spec)\./i.test(filePath),
    )
  ) {
    return 'test';
  }
  if (
    paths.some((filePath) =>
      /package\.json|pnpm-lock\.yaml|yarn\.lock|package-lock\.json/i.test(filePath),
    )
  ) {
    return 'chore';
  }
  if (files.some((file) => file.index === 'A' || file.working_dir === 'A' || file.index === '?')) {
    return 'feat';
  }
  return 'fix';
}

function inferCommitScope(paths: string[]): string {
  const meaningful = paths
    .map((filePath) => filePath.split('/').filter(Boolean))
    .filter((parts) => parts.length > 0);
  if (meaningful.length === 0) return '';

  const firstSegments = new Set(meaningful.map((parts) => parts[0]));
  if (firstSegments.size === 1) return sanitiseCommitScope(meaningful[0][0]);

  const srcChildren = meaningful
    .filter((parts) => parts[0] === 'src' && parts[1])
    .map((parts) => parts[1]);
  if (srcChildren.length === meaningful.length) {
    const unique = new Set(srcChildren);
    if (unique.size === 1) return sanitiseCommitScope(srcChildren[0]);
  }

  return '';
}

function inferCommitAction(files: CommitStatusFile[]): string {
  if (files.every((file) => file.index === 'A' || file.working_dir === 'A' || file.index === '?')) {
    return 'add';
  }
  if (files.every((file) => file.index === 'D' || file.working_dir === 'D')) return 'remove';
  return 'update';
}

function sanitiseCommitScope(scope: string): string {
  return scope
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
}

export async function getOriginRemoteUrl(git: SimpleGit): Promise<string | undefined> {
  const remotes = await git.getRemotes(true);
  return remotes.find((remote) => remote.name === 'origin')?.refs.fetch;
}

export async function resolveDefaultBaseBranch(
  git: SimpleGit,
  currentBranch: string,
): Promise<string> {
  const originHead = await git
    .raw(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
    .catch(() => '');
  const defaultBranch = originHead.trim().replace(/^origin\//, '');
  if (defaultBranch && defaultBranch !== currentBranch) return defaultBranch;

  const branches = await git.branch(['-a']);
  for (const candidate of ['main', 'master', 'develop']) {
    if (candidate !== currentBranch && branches.all.some((branch) => branch.endsWith(candidate))) {
      return candidate;
    }
  }

  throw new Error('Could not determine a target branch for the pull request.');
}

export async function createProviderPullRequest(
  remoteUrl: string,
  branch: string,
  baseBranch: string,
  title: string,
  description = 'Created from workspace changes in Mezair.',
): Promise<string | undefined> {
  const github = parseGitHubRemoteUrl(remoteUrl);
  if (github) {
    const args = [
      'pr',
      'create',
      '--repo',
      github.host === 'github.com'
        ? `${github.owner}/${github.repo}`
        : `${github.host}/${github.owner}/${github.repo}`,
      '--base',
      baseBranch,
      '--head',
      branch,
      '--title',
      title,
      '--body',
      description,
    ];
    const { stdout } = await execFileAsync('gh', args, { encoding: 'utf-8', timeout: 60_000 });
    return stdout.trim() || undefined;
  }

  const ado = parseAdoRemoteUrl(remoteUrl);
  if (ado) {
    const settings = getSettings();
    if (!settings.adoPat) {
      throw new Error('Azure DevOps PAT must be configured in Settings to create pull requests.');
    }

    const response = await fetch(
      `${ado.baseUrl}/${encodeURIComponent(ado.project)}/_apis/git/repositories/${encodeURIComponent(
        ado.repo,
      )}/pullrequests?api-version=7.1`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`:${settings.adoPat}`).toString('base64')}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sourceRefName: `refs/heads/${branch}`,
          targetRefName: `refs/heads/${baseBranch}`,
          title,
          description,
        }),
      },
    );

    if (!response.ok) {
      throw new Error(
        `Azure DevOps pull request creation failed: ${response.status} ${response.statusText}`,
      );
    }

    const data = (await response.json()) as { pullRequestId: number };
    return `${ado.baseUrl}/${encodeURIComponent(ado.project)}/_git/${encodeURIComponent(
      ado.repo,
    )}/pullrequest/${data.pullRequestId}`;
  }

  throw new Error('Creating a pull request requires a GitHub or Azure DevOps origin remote.');
}
