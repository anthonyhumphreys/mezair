import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { getDb } from '../db/database.js';
import { checkoutChannel, type LiveContext, type LiveAttempt } from './cloud-live.service.js';

type Pin = { repositoryId: string; commit: string };
type Connection = { context: () => LiveContext | null; attempt: LiveAttempt };
const MAX_CONTENT = 64 * 1024 * 1024;
const MAX_PACK = 72 * 1024 * 1024;
const MAX_FILES = 75000;
const CHUNK = 24 * 1024;
const WINDOW = 8;
const TIMEOUT = 300_000;

const failure = () =>
  new Error(
    'Could not transfer the reviewed checkout. Keep the original desktop online and start a new session.',
  );
const tooLarge = () =>
  new Error(
    'Cloud checkout supports up to 12 repositories, 75,000 entries and 64 MiB of committed files and metadata in total. Choose a smaller workspace.',
  );

/** No credential helper, network, replacement refs, global filters or shell.
 * Do not propagate Git diagnostics or command input to job events. */
function git(
  cwd: string,
  args: string[],
  maxBuffer: number,
  signal?: AbortSignal,
  input?: Buffer | string,
) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      'git',
      ['--no-replace-objects', '-c', 'core.hooksPath=' + devNull, ...args],
      {
        cwd,
        encoding: 'buffer',
        maxBuffer,
        timeout: 45_000,
        signal,
        windowsHide: true,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          GIT_ALLOW_PROTOCOL: '',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: devNull,
          GIT_NO_LAZY_FETCH: '1',
          GIT_TERMINAL_PROMPT: '0',
          LC_ALL: 'C',
        },
      },
      (err, stdout) => (err ? reject(failure()) : resolve(stdout)),
    );
    child.stdin?.on('error', () => reject(failure()));
    child.stdin?.end(input);
  });
}

function sourcePath(workspaceId: string, pin: Pin) {
  const row = getDb()
    .prepare(
      'SELECT r.path FROM repos r JOIN workspace_repo_definitions d ON r.id=d.mapped_repo_id WHERE d.workspace_id=? AND d.portable_id=?',
    )
    .get(workspaceId, pin.repositoryId) as { path: string } | undefined;
  if (!row?.path) throw failure();
  return row.path;
}

// Enumerate just the pinned commit and its own tree. Passing revision ranges
// to pack-objects would include history or omit unchanged blobs.
async function inventory(cwd: string, commit: string, signal?: AbortSignal) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw failure();
  const raw = await git(cwd, ['cat-file', 'commit', commit], 1024 * 1024, signal);
  const root = /^tree ([a-f0-9]+)\n/.exec(raw.toString('ascii', 0, 80))?.[1];
  if (!root || root.length !== commit.length) throw failure();
  const objects = new Set([commit, root]);
  const list = await git(cwd, ['ls-tree', '-rzlt', commit], 16 * 1024 * 1024, signal);
  let bytes = raw.length + list.length;
  let count = 0;
  for (const entry of list.toString('latin1').split('\0')) {
    if (!entry) continue;
    const meta = /^[0-7]{6} (tree|blob|commit) ([a-f0-9]+) +(\d+|-)\t/.exec(entry);
    if (!meta || meta[2].length !== commit.length) throw failure();
    if (meta[1] === 'commit')
      throw new Error(
        'Cloud checkout does not include submodules. Choose a workspace without submodules.',
      );
    if (meta[1] === 'blob') bytes += Number(meta[3]);
    objects.add(meta[2]);
    if (!Number.isSafeInteger(bytes) || bytes > MAX_CONTENT || ++count > MAX_FILES)
      throw tooLarge();
  }
  return { bytes, count, objects };
}

export async function reviewCloudCheckout(workspaceId: string, pins: Pin[]) {
  if (!pins.length || pins.length > 12) throw tooLarge();
  let total = 0,
    files = 0;
  for (const pin of pins) {
    const { bytes, count } = await inventory(sourcePath(workspaceId, pin), pin.commit);
    total += bytes;
    files += count;
    if (total > MAX_CONTENT || files > MAX_FILES) throw tooLarge();
  }
}

export async function packCommit(cwd: string, commit: string, signal?: AbortSignal) {
  const { objects } = await inventory(cwd, commit, signal);
  return git(
    cwd,
    [
      'pack-objects',
      '--stdout',
      '--no-reuse-object',
      '--window=0',
      '--threads=1',
      '--compression=3',
    ],
    MAX_PACK,
    signal,
    Array.from(objects).join('\n') + '\n',
  );
}

export function cloudRepoPath(root: string, id: string) {
  return join(root, 'repo-' + createHash('sha256').update(id).digest('hex').slice(0, 16));
}

export async function unpackCommit(root: string, pin: Pin, pack: Buffer, signal?: AbortSignal) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(pin.commit) || !pack.length || pack.length > MAX_PACK)
    throw failure();
  const cwd = cloudRepoPath(root, pin.repositoryId);
  await mkdir(root, { recursive: true, mode: 0o700 });
  if ((await realpath(root)) !== root) throw failure();
  await mkdir(cwd, { mode: 0o700 });
  const run = (args: string[], stdin?: Buffer) => git(cwd, args, 1024 * 1024, signal, stdin);
  try {
    await run([
      'init',
      '--quiet',
      '--template=',
      '--object-format=' + (pin.commit.length === 40 ? 'sha1' : 'sha256'),
    ]);
    await writeFile(join(cwd, '.git', 'shallow'), pin.commit + '\n', { flag: 'wx', mode: 0o600 });
    await run(['index-pack', '--stdin', '--max-input-size=' + MAX_PACK], pack);
    await run(['fsck', '--no-reflogs', '--no-dangling', pin.commit]);
    await run(['checkout', '--quiet', '--detach', pin.commit]);
    if ((await run(['rev-parse', 'HEAD'])).toString().trim() !== pin.commit) throw failure();
  } catch {
    await rm(cwd, { recursive: true, force: true });
    throw failure();
  }
}

/** Only the locally saved, reviewed job supplies paths and hashes. The
 * recipient asks for a numbered window, never a ref, command or path. */
export function serveCheckout(
  input: Connection & { workspaceId: string; pins: Pin[] },
  open = checkoutChannel,
) {
  const controller = new AbortController();
  let cached: { repo: number; data: Promise<Buffer> } | undefined;
  let epoch = 0,
    pending = false,
    nextSend = 0;
  const channel = open({
    ...input,
    side: 'source',
    ready() {
      epoch++;
      pending = false;
    },
    received(frame) {
      if (frame.kind !== 'pull' || pending || controller.signal.aborted) return;
      pending = true;
      const current = epoch;
      const publish = async () => {
        const { repo, offset } = frame;
        const pin = input.pins[repo];
        if (!pin || offset > MAX_PACK || offset % (WINDOW * CHUNK) !== 0) throw failure();
        if (cached?.repo !== repo)
          cached = {
            repo,
            data: packCommit(sourcePath(input.workspaceId, pin), pin.commit, controller.signal),
          };
        const pack = await cached.data;
        if (offset >= pack.length) throw failure();
        if (nextSend > Date.now())
          await new Promise((resolve) => setTimeout(resolve, nextSend - Date.now()));
        if (current !== epoch || controller.signal.aborted) return;
        nextSend = Date.now() + 60;
        for (let pos = offset; pos < Math.min(offset + WINDOW * CHUNK, pack.length); pos += CHUNK) {
          const bytes = pack.subarray(pos, pos + CHUNK).toString('base64');
          if (
            !channel.send({
              kind: 'part',
              repo,
              offset: pos,
              bytes,
              last: pos + CHUNK >= pack.length,
            })
          )
            break;
        }
      };
      void publish()
        .catch(() => {
          if (current === epoch) channel.send({ kind: 'unavailable' });
        })
        .finally(() => {
          if (current === epoch) pending = false;
        });
    },
  });
  return () => {
    controller.abort();
    channel.close();
    cached = undefined;
  };
}

/** The worker initiates transfer only after native device sign-in, where
 * needed. A reconnect requests the current window again. No disk spool. */
export async function receiveCheckout(
  input: Connection & { root: string; pins: Pin[]; cancelled: () => boolean },
  open = checkoutChannel,
) {
  const controller = new AbortController();
  const { signal } = controller;
  let repo = 0,
    offset = 0,
    total = 0,
    online = false,
    installing = false;
  let parts: Buffer[] = [];
  const end = Date.now() + TIMEOUT;
  let channel: ReturnType<typeof open> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    if (!input.pins.length || input.pins.length > 12) throw failure();
    await new Promise<void>((resolve, reject) => {
      const pull = () => {
        if (
          online &&
          !installing &&
          !signal.aborted &&
          !channel?.send({ kind: 'pull', repo, offset })
        )
          reject(failure());
      };
      timer = setInterval(() => {
        if (Date.now() >= end || input.cancelled()) reject(failure());
      }, 250);
      channel = open({
        ...input,
        side: 'worker',
        ready(connected) {
          online = connected;
          if (installing) return;
          const windowStart = Math.floor(offset / (WINDOW * CHUNK)) * WINDOW * CHUNK;
          total -= offset - windowStart;
          offset = windowStart;
          parts.length = offset / CHUNK;
          if (online) pull();
        },
        received(frame) {
          if (
            signal.aborted ||
            installing ||
            !online ||
            frame.kind !== 'part' ||
            frame.repo !== repo ||
            frame.offset !== offset ||
            input.cancelled()
          )
            return reject(failure());
          const bytes = Buffer.from(frame.bytes, 'base64');
          if (
            !bytes.length ||
            bytes.length > CHUNK ||
            (!frame.last && bytes.length !== CHUNK) ||
            (total += bytes.length) > MAX_PACK
          )
            return reject(failure());
          offset += bytes.length;
          parts.push(bytes);
          if (frame.last) {
            installing = true;
            const pack = Buffer.concat(parts);
            parts = [];
            void unpackCommit(input.root, input.pins[repo], pack, signal).then(() => {
              if (++repo === input.pins.length) return resolve();
              offset = 0;
              installing = false;
              pull();
            }, reject);
          } else if (parts.length % WINDOW === 0) pull();
        },
      });
    });
  } finally {
    clearInterval(timer);
    controller.abort();
    channel?.close();
  }
}
