import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const wav = readFileSync('public/brace.wav');
const rate = 48000;
const framesPerBeat = 24;
const samplesPerFrame = rate / 60;

test('Brace runs for exactly five bars of stereo PCM at 150 BPM', () => {
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), rate);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.length - 44, 20 * framesPerBeat * samplesPerFrame * 4);
});

// Measure 50 ms of stereo power starting on an exact picture frame.
function rms(frame) {
  const start = 44 + frame * samplesPerFrame * 4;
  const count = 3 * samplesPerFrame * 2;
  let sum = 0;
  for (let i = 0; i < count; i++) sum += (wav.readInt16LE(start + 2 * i) / 32768) ** 2;
  return Math.sqrt(sum / count);
}

test('activation, agents, tap, devices and titles hit on the beat, with space for the last impact', () => {
  for (const beat of [0, 2, 4, 6, 8, 9, 10, 12, 14, 16]) {
    assert.ok(rms(beat * framesPerBeat) > 0.18, 'missing impact on beat ' + beat);
  }
  assert.ok(rms(16 * framesPerBeat) > 5 * rms(15 * framesPerBeat + 6));
  assert.ok(rms(477) < 0.004);
});
