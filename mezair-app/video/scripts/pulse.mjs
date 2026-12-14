import { execFileSync } from 'node:child_process';
import { cuts } from '../src/pulse/score.ts';

const [, , action, name] = process.argv;
const playlist = cuts.filter(({ id }) => !name || name === id);
if (!playlist.length || !['render', 'score'].includes(action))
  throw Error('Expected render or score and an optional film ID');
for (const { id } of playlist) {
  const run = (script) =>
    execFileSync(
      process.execPath,
      ['--experimental-strip-types', 'scripts/' + script + '.mjs', '--' + id],
      { stdio: 'inherit' },
    );
  console.log(id, new Date().toISOString());
  run('overdrive');
  if (action === 'render') run('render-drop');
}
