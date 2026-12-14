import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { barFrames, events, impact, length } from '../src/drop/overdrive-score.ts';

const wav = readFileSync('public/overdrive.wav');
const frameBytes = (48000 / 60) * 4;
const slice = (a, b) => wav.subarray(44 + frameBytes * a, 44 + frameBytes * b);

test('Overdrive has 26 bars of stereo audio on an exact 180 BPM grid', () => {
  assert.equal(barFrames, (4 * 60 * 60) / 180);
  assert.equal(length, 2080);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.length, 44 + frameBytes * length);
  assert.ok(events.every(({ frame }) => frame % 5 === 0 && frame >= 0 && frame < length));
  assert.deepEqual(
    new Set(events.map((e) => e.pad)),
    new Set(Array.from({ length: 16 }, (_, i) => i)),
  );
});

test('silent hold, pickup, kick attacks and fake-out stay aligned with the cut', () => {
  assert.ok(slice(1092, 1115).every((byte) => byte === 0));
  assert.equal(impact(1115, 9), 1);
  assert.ok(slice(1115, 1116).some(Boolean));
  assert.ok(impact(1440, 0) < 0.1);
  for (const frame of [0, 1120, 1460, 1520, 1920]) {
    assert.equal(impact(frame, 0), 1);
    const hit = slice(frame, frame + 1);
    assert.ok(hit.some((_, i) => i % 4 === 0 && Math.abs(hit.readInt16LE(i)) > 15500));
  }
});
