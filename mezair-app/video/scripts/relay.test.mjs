import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { events, length, pulse, send, split } from '../src/relay/score.ts';
import { relayMix } from './relay-mix.mjs';

const wav = readFileSync('public/relay.wav');
const section = (a, b) => wav.subarray(44 + 3200 * a, 44 + 3200 * b);

test('Relay spans exactly 30 bars on the 60 fps grid', () => {
  assert.equal(length, 30 * 80);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.length, 44 + 3200 * length);
  assert.ok(events.every((e) => e.frame % 5 === 0 && e.frame < length));
});

test('both sends break the silence one sixteenth before the kick', () => {
  for (const frame of [send, split - 5]) {
    assert.ok(section(frame - 17, frame).every((x) => x === 0));
    assert.ok(section(frame, frame + 1).some(Boolean));
    assert.equal(pulse(frame + 5), 1);
    assert.ok(
      section(frame + 5, frame + 6).some(
        (_, i, b) => i % 4 === 0 && Math.abs(b.readInt16LE(i)) > 15000,
      ),
    );
  }
});

test('the lead alternates left and right after the split and stays audible in mono', () => {
  const pans = [];
  relayMix({
    music: 1,
    drums: 2,
    events: events.filter((e) => e.frame >= split && e.pad >= 12),
    s: Math.sin,
    random: () => 0,
    voice: (bus, frame, duration, gain, pan) => {
      if (bus === 1 && duration === 0.69 && frame < split + 80 && gain > 0.1)
        pans.push(Math.sign(pan));
    },
  });
  assert.deepEqual(pans, [-1, 1, -1, 1]);
  let sum = 0,
    difference = 0;
  const audio = section(split, 2080);
  for (let i = 0; i < audio.length; i += 4) {
    const l = audio.readInt16LE(i),
      r = audio.readInt16LE(i + 2);
    sum += (l + r) ** 2;
    difference += (l - r) ** 2;
  }
  assert.ok(difference > sum * 0.001 && sum > difference);
});
