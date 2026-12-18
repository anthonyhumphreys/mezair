import { constants } from 'node:fs';
import { open, readdir, realpath } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

// Only probe common asset locations. Never walk the checkout or fetch a remote icon.
const DIRECTORIES = [
  'public',
  'app',
  'src/app',
  '.',
  'static',
  'assets',
  'src/assets',
  'resources',
  'web/public',
  'website/public',
  'apps/web/public',
  'apps/web/app',
  'apps/web/src/app',
];
const NAMES = [
  'favicon.svg',
  'favicon.png',
  'favicon.ico',
  'favicon-32x32.png',
  'apple-touch-icon.png',
  'icon.svg',
  'icon.png',
  'logo.svg',
  'logo.png',
  'logo.webp',
];
const MAX_BYTES = 256 * 1024;

// Only pass image-like bytes across IPC. The renderer still needs to decode them.
function imageType(bytes: Buffer, extension: string): string | null {
  switch (extension) {
    case '.png':
      return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' ? 'png' : null;
    case '.ico':
      return bytes.length >= 6 && bytes.readUInt32LE(0) === 65536 && bytes.readUInt16LE(4) > 0
        ? 'x-icon'
        : null;
    case '.webp':
      return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
        ? 'webp'
        : null;
    case '.svg':
      return /<svg[\s>]/i.test(bytes.toString('utf8', 0, 4096)) ? 'svg+xml' : null;
    default:
      return null;
  }
}

async function readCandidate(path: string): Promise<string | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) return null;
    const bytes = Buffer.alloc(stat.size);
    if ((await file.read(bytes)).bytesRead !== stat.size) return null;
    const mime = imageType(bytes, extname(path));
    if (!mime) return null;
    return `data:image/${mime};base64,${bytes.toString('base64')}`;
  } finally {
    await file.close();
  }
}

// The renderer decodes candidates in order as images only. Allow a corrupt
// favicon to fall back to another asset without shipping an entire asset tree.
export async function findWorkspaceLogos(roots: string[]): Promise<string[]> {
  const results: string[] = [];
  for (const root of roots) {
    const checkout = await realpath(root).catch(() => null);
    if (!checkout) continue;
    const project = basename(checkout);
    const names = [
      ...NAMES,
      `${project}-icon.png`,
      `${project}-logo.svg`,
      `${project}-logo.png`,
      `${project}-mark.svg`,
    ];
    for (const directory of [
      ...DIRECTORIES,
      `${project}-website/public`,
      `${project}-web/public`,
    ]) {
      const dir = join(checkout, directory);
      if ((await realpath(dir).catch(() => null)) !== dir) continue;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      const files = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
      for (const name of names) {
        if (!files.has(name)) continue;
        const image = await readCandidate(join(dir, name)).catch(() => null);
        if (image) results.push(image);
        if (results.length === 3) return results;
      }
    }
  }
  return results;
}
