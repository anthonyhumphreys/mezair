import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { cuts, makeScore } from '../src/pulse/score.ts';
import { stories } from '../src/pulse/stories.ts';

for (const cut of cuts) {
  const { id, step, mesh } = cut;
  const { events, length, sends, kick, bar } = makeScore(cut);
  const wav = readFileSync('public/pulse-' + id + '.wav');
  const samples = (a, b) => wav.subarray(44 + 3200 * a, 44 + 3200 * b);
  test(id + ' has a complete 48 kHz stereo mix on the 60 fps grid', () => {
    assert.equal(wav.readUInt32LE(24), 48000);
    assert.equal(wav.readUInt16LE(22), 2);
    assert.equal(wav.length, 44 + 3200 * length);
    assert.ok(events.every((e) => e.frame % step === 0 && e.frame < length && e.frame >= 0));
    assert.equal(kick(bar * 24), 1);
    for (let b = 0; b < 25; b++) assert.ok(samples(b * bar, (b + 1) * bar).some(Boolean));
  });
  test(id + ' cuts the mix for each pickup and hits the next downbeat', () => {
    assert.ok(sends.includes((mesh + 5) * bar - step), 'mobile send');
    assert.ok(sends.includes(22 * bar - step), 'resolution');
    for (const f of sends) {
      assert.ok(samples(f - 17, f).every((v) => !v));
      assert.ok(samples(f, f + 1).some(Boolean));
      assert.equal(kick(f + step), 1);
      assert.ok(
        samples(f + step, f + step + 1).some(
          (v, i, buf) => i % 4 === 0 && Math.abs(buf.readInt16LE(i)) > 14000,
        ),
      );
    }
  });
  test(id + ' pairs every desktop action with a sound', () => {
    const { shots } = stories[id];
    shots.forEach(([start, , , , action], i) => {
      const end = Math.min(shots[i + 1]?.[0] ?? 22, start < mesh ? mesh : 22);
      assert.ok(start < end);
      if (action)
        assert.ok(
          events.some((e) => e.frame === end * bar - step && [9, 10].includes(e.pad)),
          action,
        );
    });
  });
}
test('the metronome loses 100 ms over 300 beats when each interval is rounded', () => {
  const period = 60000 / 180;
  assert.equal(Math.round(period * 300) - Math.round(period) * 300, 100);
});
test('the four bars in Loop repeat over playback', () => {
  const { bass } = makeScore(cuts[1]);
  assert.deepEqual([14, 15, 16, 17].map(bass), [18, 19, 20, 21].map(bass));
});
