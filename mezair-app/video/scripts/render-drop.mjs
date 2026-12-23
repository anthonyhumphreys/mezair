// Pipe frames in timeline order so a 4K render doesn't require a frame cache.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bundle } from '@remotion/bundler';
import { renderFrames, selectComposition } from '@remotion/renderer';

import { cuts, gainDb } from '../src/pulse/score.ts';
const cut = cuts.find((c) => process.argv.includes('--' + c.id));
const feed = process.argv.includes('--swarm-feed');
const swarm = feed || process.argv.includes('--swarm');
const brace = process.argv.includes('--brace');
const onceFilm = process.argv.includes('--once');
const arena = process.argv.includes('--blackout');
const [id, file, track, concurrency] = swarm
  ? [feed ? 'SwarmFeed' : 'Swarm', feed ? 'Swarm-Feed' : 'Swarm', 'swarm', 2]
  : onceFilm || brace
    ? brace
      ? ['Brace', 'Brace', 'brace', 2]
      : ['Once', 'Once', 'once', 2]
    : arena
      ? ['Blackout', 'Blackout', 'blackout', 2]
      : cut
        ? ['Pulse' + cut.id, 'Pulse-' + cut.id, 'pulse-' + cut.id, 2]
        : process.argv.includes('--seat')
          ? ['LastSeat', 'The-Last-Seat', 'seat', 2]
          : process.argv.includes('--relay')
            ? ['Relay', 'Relay', 'relay', 2]
            : process.argv.includes('--overdrive')
              ? ['Overdrive', 'Overdrive-v3', 'overdrive', 1]
              : ['DropOnApproval', 'Drop-on-Approval-v2', 'drop', 1];
mkdirSync('out', { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'mezair-drop-'));
try {
  const serveUrl = await bundle({
    entryPoint: resolve('src/index.ts'),
    outDir: dir,
    enableCaching: false,
  });
  const options = { serveUrl, chromiumOptions: { gl: 'angle' }, inputProps: {} };
  const composition = await selectComposition({ ...options, id });
  const output = 'out/Mezair-' + file + '.mp4';
  const ffmpeg = spawn(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'image2pipe',
      '-framerate',
      String(composition.fps),
      '-vcodec',
      'mjpeg',
      '-i',
      'pipe:0',
      '-i',
      'public/' + track + '.wav',
      '-vf',
      'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '16',
      '-maxrate',
      feed ? '14M' : arena || onceFilm || brace || swarm ? '56M' : '27M',
      '-bufsize',
      feed ? '28M' : arena || onceFilm || brace || swarm ? '112M' : '54M',
      '-af',
      'volume=' + (onceFilm || brace || swarm ? -0.85 : cut ? gainDb(cut) : -3) + 'dB',
      '-c:a',
      onceFilm ? 'aac_at' : 'aac',
      '-b:a',
      '320k',
      '-movflags',
      '+faststart',
      output,
    ],
    { stdio: ['pipe', 'ignore', 'inherit'] },
  );
  const closed = once(ffmpeg, 'close');
  let next = 0;
  const pending = new Map();
  let error;
  ffmpeg.stdin.on('error', (e) => {
    error = e;
  });
  try {
    await renderFrames({
      ...options,
      composition,
      outputDir: null,
      imageFormat: 'jpeg',
      jpegQuality: 96,
      muted: true,
      concurrency,
      onStart: () => console.log('Rendering', composition.durationInFrames, 'frames'),
      onFrameUpdate: () => {},
      onFrameBuffer: (data, frame) => {
        if (error) throw error;
        pending.set(frame, data);
        while (pending.has(next)) {
          ffmpeg.stdin.write(pending.get(next));
          pending.delete(next++);
          if (next % 96 === 0) console.log(next, ffmpeg.stdin.writableLength);
        }
      },
    });
  } finally {
    ffmpeg.stdin.end();
  }
  const [status] = await closed;
  if (status !== 0 || next !== composition.durationInFrames)
    throw new Error('Incomplete render at frame ' + next);
  console.log(output);
} finally {
  rmSync(dir, { recursive: true });
}
