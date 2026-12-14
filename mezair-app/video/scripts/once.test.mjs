import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { bar, cuts, length, shot, impact } from '../src/once/score.ts';

const replay = JSON.parse(readFileSync('src/once/replay.json', 'utf8'));
const file = readFileSync('public/once.wav');
const pcm = new Int16Array(file.buffer, file.byteOffset + 44, (file.length - 44) / 2);
const samplesPerFrame = 48000 / 60;
const samplesPerBar = bar * samplesPerFrame;

test('the lost reply creates a duplicate only with changing payment keys', () => {
  assert.deepEqual(replay, {
    amount: 8400,
    before: 2,
    after: 1,
    trials: 1000,
    retries: 2000,
    duplicates: 0,
  });
});

test('52 bars of stereo 16-bit PCM end exactly on the last picture frame', () => {
  assert.equal(file.toString('ascii', 0, 4), 'RIFF');
  assert.equal(file.readUInt16LE(20), 1);
  assert.equal(file.readUInt16LE(22), 2);
  assert.equal(file.readUInt32LE(24), 48000);
  assert.equal(file.readUInt16LE(34), 16);
  assert.equal(pcm.length, length * samplesPerFrame * 2);
  assert.equal(length, 52 * bar);
  assert.equal((60 * 60 * 4) / bar, 144);
  for (const [index, b] of cuts.entries()) {
    assert.equal(shot(b), b);
    if (index) assert.equal(shot(b - 1 / bar), cuts[index - 1]);
  }
});

test('kick transients in the actual mix match every visual pulse to the nearest frame', () => {
  // The first 34 ms of a clean house kick distinguish it from claps and bass.
  // Compare in mono so a stereo lead cannot trigger the camera.
  const mono = (i) => (pcm[2 * i] + pcm[2 * i + 1]) / 2;
  const reference = Float64Array.from({ length: 1640 }, (_, i) => mono(5 * samplesPerBar + i));
  const norm = Math.sqrt(reference.reduce((sum, x) => sum + x * x, 0));
  const detected = [];
  for (let at = 0; at < pcm.length / 2; at += samplesPerBar / 16) {
    let dot = 0,
      power = 0;
    for (let i = 0; i < reference.length; i++) {
      const sample = mono(at + i);
      dot += reference[i] * sample;
      power += sample * sample;
    }
    if (power && dot / (norm * Math.sqrt(power)) > 0.5)
      detected.push(Math.round(at / samplesPerFrame));
  }
  const pulses = Array.from({ length }, (_, f) => f).filter((f) => impact(f) === 1);
  assert.ok(detected.length > 150);
  assert.deepEqual(detected, pulses);
});

test('the drops have space, the approval break falls back, and the tail fades', () => {
  let peak = 0,
    width = 0;
  for (let i = 0; i < pcm.length; i += 2) {
    peak = Math.max(peak, Math.abs(pcm[i]), Math.abs(pcm[i + 1]));
    width += (pcm[i] - pcm[i + 1]) ** 2;
  }
  assert.ok(peak > 22000 && peak < 30000);
  assert.ok(Math.sqrt(width / (pcm.length / 2)) > 2000);
  for (const b of [12, 20, 22, 28, 32, 40, 46]) {
    const end = (b * samplesPerBar - 5000) * 2;
    assert.ok(pcm.subarray(end - 15600, end).every((x) => x === 0));
  }
  const energy = (b) =>
    pcm
      .subarray(b * samplesPerBar * 2, (b + 2) * samplesPerBar * 2)
      .reduce((sum, x) => sum + x * x, 0);
  assert.ok(energy(46) > 4 * energy(42));
  assert.ok(energy(32) > 1.5 * energy(28));
  assert.ok(pcm.subarray(-4800).every((x) => Math.abs(x) < 4));
});
