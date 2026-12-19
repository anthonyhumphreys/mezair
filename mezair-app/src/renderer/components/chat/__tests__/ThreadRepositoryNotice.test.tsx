import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { RepoInfo } from '../../../../shared/types';
import { AttachThreadRepo } from '../ThreadRepositoryNotice';

const repo: RepoInfo = {
  id: 'app',
  name: 'App',
  path: '/work/app',
  defaultBranch: 'trunk',
  branchCount: 0,
  status: 'indexed',
  fileCount: 1,
  languages: [],
};

it('offers the only repo explicitly and requires a choice with multiple repos', () => {
  const attach = vi.fn();
  const render = (repos: RepoInfo[], busy = false) =>
    renderToStaticMarkup(<AttachThreadRepo repos={repos} busy={busy} onAttach={attach} />);
  expect(render([repo])).toMatch(/<button(?![^>]*disabled=)[^>]*>Attach App/);
  expect(render([repo], true)).toMatch(/<button[^>]*disabled=/);
  const choices = render([repo, { ...repo, id: 'second', path: '/other/app' }]);
  expect(choices).toContain('/other/app');
  expect(choices).toMatch(/<button[^>]*disabled=/);
  expect(attach).not.toHaveBeenCalled();
});
