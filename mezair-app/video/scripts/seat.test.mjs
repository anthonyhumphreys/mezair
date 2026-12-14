import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { length, events, sends, kick } from '../src/seat/score.ts';
import { replay } from '../src/seat/replay.ts';
const wav = readFileSync('public/seat.wav');
const range = (a, b) => wav.subarray(44 + 3200 * a, 44 + 3200 * b);
test('the two checkouts produce one conflict after the atomic claim', () => {
  assert.deepEqual(replay.before, [201, 201]);
  assert.deepEqual(replay.after, [201, 409]);
  assert.equal(replay.trials, 100);
});
test('the mix covers exactly 36 bars at 180 BPM', () => {
  assert.equal(length, 2880);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.length, 44 + length * 3200);
  assert.ok(events.every((e) => e.frame % 5 === 0 && e.frame < length));
});
test('the mobile challenge, atomic write and merge hit the kick after a silent hold', () => {
  assert.deepEqual(sends, [1035, 1755, 2555]);
  for (const f of sends) {
    assert.ok(range(f - 17, f).every((x) => !x));
    assert.ok(range(f, f + 1).some(Boolean));
    assert.equal(kick(f + 5), 1);
    assert.ok(
      range(f + 5, f + 6).some((_, i, b) => i % 4 === 0 && Math.abs(b.readInt16LE(i)) > 14000),
    );
  }
});
