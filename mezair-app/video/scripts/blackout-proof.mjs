import { bundle } from '@remotion/bundler';
import { selectComposition, renderFrames } from '@remotion/renderer';
import { resolve } from 'node:path';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
const onceFilm = process.argv.includes('--once');
const folder = onceFilm ? 'out/once-proof' : 'out/blackout-proof';
mkdirSync(folder, { recursive: true });
const serveUrl = await bundle({ entryPoint: resolve('src/index.ts'), enableCaching: false });
try {
  const options = { serveUrl, chromiumOptions: { gl: 'angle' }, inputProps: {} };
  const composition = await selectComposition({ ...options, id: onceFilm ? 'Once' : 'Blackout' });
  const range = process.argv
    .slice(2)
    .filter((x) => x !== '--once')
    .map(Number);
  await renderFrames({
    ...options,
    composition,
    scale: 0.25,
    outputDir: null,
    imageFormat: 'jpeg',
    jpegQuality: 94,
    muted: true,
    concurrency: 2,
    frameRange: range.length ? [range[0], range[1]] : [0, composition.durationInFrames - 1],
    everyNthFrame: onceFilm ? 25 : 48,
    onStart: () => {},
    onFrameUpdate: () => {},
    onFrameBuffer: (data, f) =>
      writeFileSync(folder + '/' + String(f).padStart(4, '0') + '.jpg', data),
  });
} finally {
  rmSync(serveUrl, { recursive: true, force: true });
}
