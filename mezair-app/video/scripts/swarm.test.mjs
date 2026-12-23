import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bpm, cue, fps, frames, layout, ports } from '../src/swarm/timeline.ts';

const wav = readFileSync('public/swarm.wav');
const rate = wav.readUInt32LE(24);
const frame = (beat) => (beat * 60 * fps) / bpm;
const rms = (beat) => {
  const samples = 2 * rate * 0.05;
  const start = 44 + (4 * frame(beat) * rate) / fps;
  let sum = 0;
  for (let i = 0; i < samples; i++) sum += (wav.readInt16LE(start + i * 2) / 32768) ** 2;
  return Math.sqrt(sum / samples);
};

test('Both cuts have the same 8-second stereo score and two-second CTA', () => {
  assert.equal(fps, 60);
  assert.equal(frames, 480);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(rate, 48000);
  assert.equal(wav.length, 44 + (4 * rate * frames) / fps);
  assert.equal(frames - frame(cue.brand), 2 * fps);
});

test('The swarm hits, the track clears for the follow-up, then Send and Linux answer in time', () => {
  assert.ok(rms(cue.swarm) > 0.27);
  assert.ok(rms(cue.phone + 0.7) < 0.06);
  assert.ok(rms(cue.send) > 0.045);
  assert.ok(rms(cue.tests) > 0.12);
  assert.ok(rms(cue.brand) > 0.3);
  assert.ok(rms(19.875) < 0.002);
});

test('All seven destinations are on screen together before the task burst', () => {
  for (const tall of [false, true]) {
    for (let i = frame(6); i < frame(7.6); i++) {
      const s = layout(i / frame(1), tall);
      const hosts = ports(s);
      assert.equal(hosts.length, 7);
      for (const p of hosts) {
        assert.equal(p.pop, 1);
        assert.ok(Math.abs(p.x) < s.w / 2 - 150 && Math.abs(p.y) < s.h / 2 - 72, p.label);
      }
    }
  }
});

test('The handoff lands on the next kick before the phone follow-up', () => {
  assert.equal(frame(cue.share), 216);
  assert.equal(frame(cue.pickup), 240);
  assert.ok(rms(cue.share) > 0.22 && rms(cue.pickup) > 0.22);
  assert.ok(rms(cue.swarm - 0.2) < rms(cue.swarm) * 0.25);
  assert.ok(cue.pickup < cue.phone);
});
