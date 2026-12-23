import { execFile } from 'node:child_process';
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import type { CodexEvent } from '../../shared/types.js';
import type { CloudPatch, CloudCheck } from '../../shared/remote-chat.js';
import { uploadCloudPatch } from './mesh-artifact.service.js';

const exec = promisify(execFile);
const maxBytes = 1024 * 1024;
const maxFiles = 256;
const sensitive =
  /(?:^|\/)(?:\.git|\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|\.ssh|\.codex|\.claude|\.aws|\.config|\.docker|\.cursor|\.gnupg|credentials(?:\..*)?|auth\.json|id_(?:rsa|ed25519)|.*\.(?:key|p12|pfx|pem))($|\/)/i;

async function safeFile(root: string, path: string): Promise<boolean> {
  const parts = path.split('/');
  if (
    !path ||
    sensitive.test(path) ||
    parts.some((part) => !part || part === '.' || part === '..') ||
    path.includes('\\') ||
    /\p{Cc}/u.test(path)
  )
    return false;
  try {
    let parent = root;
    for (const part of parts.slice(0, -1)) {
      parent = join(parent, part);
      if (!(await lstat(parent)).isDirectory()) return false;
    }
    const file = await lstat(join(root, path));
    return file.isFile() && file.nlink === 1 && file.size <= maxBytes;
  } catch (error) {
    // A deletion is allowed, a symlink or unreadable directory is not.
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Compare the original pin to the final checkout, including new files and
 * commits. Use a disposable, trusted index. Never run hooks, filters or diff
 * programs configured in the checkout, and never stage into the user's index. */
export async function checkoutPatch(root: string, base: string, deadline = Date.now() + 15000) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base)) throw new Error('Invalid patch base');
  root = await realpath(root);
  const objects = join(root, '.git', 'objects');
  if ((await realpath(objects)) !== objects || objects.includes(delimiter))
    throw new Error('Unsafe checkout');
  const directory = await mkdtemp(join(tmpdir(), 'mezair-review-'));
  const env = {
    PATH: '/usr/bin:/bin:/usr/local/bin',
    HOME: directory,
    LANG: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_ALLOW_PROTOCOL: '',
  };
  const run = async (args: string[], init = false) => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new Error('Patch timed out');
    const { stdout } = await exec('git', args, {
      cwd: init ? directory : root,
      encoding: 'buffer',
      timeout,
      maxBuffer: maxBytes,
      env: init
        ? env
        : {
            ...env,
            GIT_DIR: directory,
            GIT_INDEX_FILE: join(directory, 'index'),
            GIT_WORK_TREE: root,
            GIT_LITERAL_PATHSPECS: '1',
            GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
          },
    });
    return new TextDecoder('utf-8', { fatal: true }).decode(stdout);
  };
  try {
    await run(
      [
        'init',
        '--bare',
        '--template=',
        '--object-format=' + (base.length === 64 ? 'sha256' : 'sha1'),
        '.',
      ],
      true,
    );
    await run(['read-tree', base]);
    const changed = (await run(['ls-files', '-z', '--modified', '--others', '--exclude-standard']))
      .split('\0')
      .filter(Boolean);
    const files: string[] = [];
    let bytes = 0;
    for (const file of changed.slice(0, maxFiles)) {
      if (Date.now() >= deadline) throw new Error('Patch timed out');
      if (!(await safeFile(root, file))) continue;
      const size = await lstat(join(root, file)).then(
        (s) => s.size,
        () => 0,
      );
      if (bytes + size > 8 * maxBytes) continue;
      bytes += size;
      files.push(file);
    }
    const partial = files.length !== changed.length;
    if (!files.length) return { patch: '', files: 0, partial };
    await run(['add', '-A', '--', ...files]);
    const patch = await run([
      'diff',
      '--cached',
      '--binary',
      '--full-index',
      '--no-renames',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      base,
      '--',
    ]);
    return { patch, files: patch.match(/^diff --git /gm)?.length ?? 0, partial };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function collectCloudPatches(
  jobId: string,
  attemptId: string,
  repos: Array<{ repositoryId: string; path: string; commit: string }>,
  cancelled: () => boolean,
) {
  const patches: CloudPatch[] = [];
  const deadline = Date.now() + 20000;
  for (const repo of repos.slice(0, 12)) {
    if (cancelled()) break;
    const entry = { repositoryId: repo.repositoryId, commit: repo.commit };
    try {
      const { patch, files, partial } = await checkoutPatch(repo.path, repo.commit, deadline);
      if (cancelled()) break;
      const artifactId = patch
        ? await uploadCloudPatch(jobId, attemptId, repo.repositoryId, patch)
        : undefined;
      patches.push({ ...entry, files, partial, artifactId });
    } catch {
      patches.push({ ...entry, files: 0, partial: true });
    }
  }
  return { patches, omitted: Math.max(0, repos.length - patches.length) };
}

// Capture observed command outcomes only. Arguments, output and terminal
// keystrokes can contain secrets and must never be copied into the summary.
export function observedCheck(event: CodexEvent): CloudCheck | undefined {
  if (
    event.type !== 'command_exec' ||
    typeof event.command !== 'string' ||
    !Number.isSafeInteger(event.exitCode)
  )
    return;
  const command = event.command
    .trim()
    .replace(/^(?:\/[^\s]+\/)?(?:bash|sh|zsh) -[lc]+ ['"]?(.*?)(?:['"])?$/, '$1');
  if (/[;&|\x60$\n<>]/.test(command)) return;
  const test = command.match(
    /^(?:(?:pnpm|npm|yarn|bun) (?:run )?(?:test(?::[a-z-]+)?|typecheck|lint|(?:exec )?(?:vitest|jest))|(?:npx )?(?:vitest|jest)|(?:python3? -m )?pytest|cargo test|go test|dotnet test|node --test)(?=\s|$)/i,
  );
  return test ? { runner: test[0], exitCode: event.exitCode! } : undefined;
}
