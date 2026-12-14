import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Euler, Quaternion, Vector3 } from 'three';
import { ribbon, transferDevices } from '../src/drop/transfer.ts';
import { fps, frames, hits, stepSeconds, voices } from '../src/drop/score.ts';

const mix = readFileSync('public/drop.wav');
const rate = mix.readUInt32LE(24);
const segment = (start, end) =>
  mix.subarray(44 + Math.round(start * rate) * 4, 44 + Math.round(end * rate) * 4);

test('24 bars at 150 BPM fit the 60 fps cut and stereo master exactly', () => {
  assert.equal(4 * stepSeconds * fps, 24);
  assert.equal(frames, 2304);
  assert.equal(mix.readUInt16LE(22), 2);
  assert.equal(rate, 48000);
  assert.equal(mix.length, 44 + (frames / fps) * rate * 4);
});

test('silence, approval pickup, and main drop', () => {
  assert.ok(segment(22, 22.3).every((byte) => !byte));
  assert.ok(segment(22.3, 22.32).some(Boolean));
  const kick = hits.find((h) => h.pad === 0 && h.step * stepSeconds >= 22);
  assert.equal(Math.round(kick.step * stepSeconds * fps), 1344);
  const attack = segment(22.4, 22.45);
  assert.ok(attack.some((_, i) => i % 4 === 0 && Math.abs(attack.readInt16LE(i)) > 13000));
});

test('each instrument pad has its own audible sample and appears in the drop', () => {
  const kit = readFileSync('out/Mezair-Pads.html', 'utf8');
  const samples = JSON.parse(kit.split('const samples=')[1].split(';')[0]);
  assert.deepEqual(
    samples.map((s) => s.name),
    voices,
  );
  assert.equal(new Set(samples.map((s) => s.audio)).size, 16);
  samples.forEach(({ audio }, i) => {
    assert.ok(hits.some((h) => h.step >= 224 && h.pad === i));
    const wav = Buffer.from(audio, 'base64');
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.ok(wav.subarray(44).some(Boolean));
  });
});

test('transfer stays in front of both displays through the entrance, hold and exit', () => {
  const local = new Vector3();
  for (let frame = Math.ceil(13.12 * fps); frame < 18.05 * fps; frame++) {
    const t = frame / fps;
    const path = ribbon(t);
    assert.equal(path.blend, 1);
    const { mac, phone } = transferDevices(t);
    for (const device of [mac, phone]) {
      const origin = new Vector3(...device.position);
      const inverse = new Quaternion().setFromEuler(new Euler(...device.rotation)).invert();
      const eye = new Vector3(0, 0, 24).sub(origin).applyQuaternion(inverse);
      const displayZ = device === mac ? 0.14 : 0.232;
      for (let step = 0; step <= 128; step++) {
        const u = step / 128;
        for (const seed of [-1, -0.5, 0, 0.5, 1]) {
          const point = path.at(u, seed);
          local.copy(point).sub(origin).applyQuaternion(inverse);
          // Circumscribed radius of the largest rotating shard at this point.
          const radius = 0.133 * (0.14 + 0.68 * Math.sin(Math.PI * u));
          assert.ok(local.z - radius > displayZ * device.scale, 'Intersection at frame ' + frame);
          if (device === phone) {
            // Project the rightmost extent through the camera onto the angled glass.
            // A local X comparison alone ignores perspective when the ribbon bows forward.
            const ratio = (eye.z - displayZ * phone.scale) / (eye.z - local.z + radius);
            const projectedX = eye.x + (local.x + radius - eye.x) * ratio;
            assert.ok(projectedX < (-3.53 / 2) * phone.scale, 'Overshoot at frame ' + frame);
          }
        }
      }
    }
  }
});
