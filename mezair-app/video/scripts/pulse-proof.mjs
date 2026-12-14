import { bundle } from '@remotion/bundler';
import { selectComposition, renderFrames } from '@remotion/renderer';
import { resolve } from 'node:path';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { cuts } from '../src/pulse/score.ts';
const serveUrl = await bundle({ entryPoint: resolve('src/index.ts') });
try {
  for (const cut of cuts) {
    const options = { serveUrl, chromiumOptions: { gl: 'angle' }, inputProps: {} };
    const composition = await selectComposition({ ...options, id: 'Pulse' + cut.id });
    const folder = 'out/proof-' + cut.id;
    mkdirSync(folder, { recursive: true });
    await renderFrames({
      ...options,
      composition,
      scale: 0.25,
      outputDir: null,
      imageFormat: 'jpeg',
      jpegQuality: 92,
      muted: true,
      concurrency: 2,
      frameRange: [0, composition.durationInFrames - 1],
      everyNthFrame: cut.step * 8,
      onStart: () => {},
      onFrameUpdate: () => {},
      onFrameBuffer: (data, f) =>
        writeFileSync(folder + '/' + String(f).padStart(4, '0') + '.jpg', data),
    });
    console.log(folder);
  }
} finally {
  rmSync(serveUrl, { recursive: true, force: true });
}
