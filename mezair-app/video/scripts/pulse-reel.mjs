// Assemble a chaptered watch-through with no second picture encode. Concatenate
// the PCM scores, so AAC encoder priming can't accumulate at the chapter cuts.
import { execFileSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { cuts, gainDb, makeScore } from '../src/pulse/score.ts';
import { stories } from '../src/pulse/stories.ts';

function inspect(file, frames) {
  const data = JSON.parse(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_chapters',
      '-show_streams',
      '-of',
      'json',
      file,
    ]),
  );
  const video = data.streams.find((x) => x.codec_type === 'video');
  const audio = data.streams.find((x) => x.codec_type === 'audio');
  assert.deepEqual(
    [video.width, video.height, video.codec_name, video.avg_frame_rate, Number(video.nb_frames)],
    [3840, 2160, 'h264', '60/1', frames],
  );
  assert.deepEqual(
    [audio.codec_name, Number(audio.sample_rate), audio.channels],
    ['aac', 48000, 2],
  );
  for (const stream of [video, audio]) {
    assert.ok(Math.abs(Number(stream.start_time)) < 1 / 60);
    assert.ok(Math.abs(Number(stream.duration) - frames / 60) < 1 / 60);
  }
  console.log(file, frames, 'frames', audio.duration, 'seconds');
  return data.chapters;
}

const work = mkdtempSync(join(tmpdir(), 'mezair-reel-'));
const ffmpeg = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
try {
  const video = [],
    audio = [],
    metadata = [';FFMETADATA1', 'title=Mezair — Pulse', 'artist=Mezair'];
  let frame = 0;
  for (const cut of cuts) {
    const master = 'out/Mezair-Pulse-' + cut.id + '.mp4';
    const { length } = makeScore(cut);
    inspect(master, length);
    ffmpeg('-i', master, '-map', '0:v:0', '-c', 'copy', join(work, cut.id + '.mp4'));
    video.push('file ' + cut.id + '.mp4', 'duration ' + (length / 60).toFixed(6));
    audio.push('-i', resolve('public/pulse-' + cut.id + '.wav'));
    metadata.push(
      '[CHAPTER]',
      'TIMEBASE=1/60',
      'START=' + frame,
      'END=' + (frame + length),
      'title=' + cut.id + ' — ' + stories[cut.id].tag,
    );
    frame += length;
  }
  const list = join(work, 'clips.txt'),
    meta = join(work, 'chapters.txt');
  writeFileSync(list, video.join('\n') + '\n');
  writeFileSync(meta, metadata.join('\n') + '\n');
  const full = 'out/Mezair-Pulse.mp4';
  const filter =
    cuts.map((cut, i) => `[${i + 1}:a]volume=${gainDb(cut)}dB[part${i}];`).join('') +
    cuts.map((_, i) => `[part${i}]`).join('') +
    `concat=n=${cuts.length}:v=0:a=1[score]`;
  ffmpeg(
    '-f',
    'concat',
    '-i',
    list,
    ...audio,
    '-f',
    'ffmetadata',
    '-i',
    meta,
    '-filter_complex',
    filter,
    '-map',
    '0:v',
    '-map',
    '[score]',
    '-map_metadata',
    String(cuts.length + 1),
    '-map_chapters',
    String(cuts.length + 1),
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '320k',
    '-movflags',
    '+faststart',
    full,
  );
  const chapters = inspect(full, frame);
  assert.equal(chapters.length, cuts.length);
  let at = 0;
  for (const [i, cut] of cuts.entries()) {
    assert.ok(Math.abs(Number(chapters[i].start_time) - at / 60) < 0.001);
    at += makeScore(cut).length;
  }
} finally {
  rmSync(work, { force: true, recursive: true });
}
