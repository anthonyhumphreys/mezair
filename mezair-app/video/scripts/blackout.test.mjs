import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bar, events, gate, impact, length, pickups } from '../src/blackout/score.ts';
import { proof } from '../src/blackout/replay.ts';
import { proof as replay } from './blackout-replay.mjs';

const pcm = readFileSync('public/blackout.wav');
const range = (a, b) => pcm.subarray(44 + a * 3200, 44 + b * 3200);
function rms(a, b) {
  const span = range(a, b);
  let sum = 0;
  for (let i = 0; i < span.length; i += 2) sum += (span.readInt16LE(i) / 32768) ** 2;
  return Math.sqrt(sum / (span.length / 2));
}
test('the film uses the same outcomes as a fresh failover replay', () => {
  assert.deepEqual(proof, replay);
  assert.equal(proof.count, 16384);
  assert.ok(proof.live.epoch > proof.stale.epoch && proof.live.seq < proof.stale.seq);
  assert.equal(proof.counter.lost, proof.count);
  assert.equal(proof.volatile.spoiled, proof.count / 4);
  assert.equal(proof.durable.spoiled, 0);
  assert.equal(proof.durable.ignored, proof.count);
});
test('64 bars at 150 BPM with sample-accurate stereo audio', () => {
  assert.equal(pcm.readUInt32LE(24), 48000);
  assert.equal(pcm.readUInt16LE(22), 2);
  assert.equal(pcm.length, 44 + length * 3200);
  assert.equal(length, (64 * 4 * 60 * 60) / 150);
  assert.ok(events.every((e) => e.frame % 6 === 0 && e.frame < length));
});
test('the stage loses all sound for one bar, including reverb tails', () => {
  assert.equal(rms(3 * bar, 4 * bar), 0);
  assert.ok(rms(2 * bar, 3 * bar) > 0.1);
  assert.ok(rms(4 * bar, 5 * bar) > 0.1);
});
test('both light simulations trigger their sound at the arrival frame', () => {
  for (const b of [8, 32]) {
    for (const f of [b * bar + 48, b * bar + 108])
      assert.ok(events.some((e) => e.frame === f && (e.pad === 9 || e.pad === 10)));
  }
});
test('mobile, handoff, cloud, council, repair, Full Stop, merge and encore have isolated pickups', () => {
  assert.deepEqual(
    pickups.map((f) => (f + 6) / bar),
    [16, 22, 24, 26, 36, 44, 48, 54, 56],
  );
  for (const at of pickups) {
    assert.equal(gate(at), 1);
    assert.equal(rms(at - 18, at), 0);
    assert.ok(rms(at, at + 1) > 0.02);
    assert.equal(impact(at + 6), 1);
    assert.ok(rms(at + 6, at + 7) > 0.18);
  }
});
test('Full Stop leaves space before the human decision and the last drop', () => {
  assert.equal(
    events.some((e) => e.pad === 0 && e.frame >= 50 * bar && e.frame < 52 * bar),
    false,
  );
  assert.ok(rms(56 * bar, 62 * bar) > rms(50 * bar, 52 * bar) * 1.7);
  for (let b = 56; b < 62; b++)
    for (let beat = 0; beat < 4; beat++) assert.equal(impact(b * bar + beat * 24), 1);
});
