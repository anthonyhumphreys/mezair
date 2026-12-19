import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { RepoInfo } from '../../../shared/types';

const noticeClass =
  'mx-4 mt-3 flex shrink-0 flex-wrap items-center gap-2 text-xs text-text-secondary xl:mx-6';

export function AttachThreadRepo({
  repos,
  busy,
  onAttach,
}: {
  repos: RepoInfo[];
  busy: boolean;
  onAttach: (repo: RepoInfo) => Promise<void>;
}) {
  const [selected, setSelected] = useState('');
  const [saving, setSaving] = useState(false);
  const repo = repos.length === 1 ? repos[0] : repos.find((item) => item.id === selected);
  return (
    <div className={noticeClass}>
      <span>No repository is attached to this thread.</span>
      {repos.length > 1 && (
        <select
          className="min-w-0 max-w-full rounded border border-border bg-bg-secondary p-1"
          aria-label="Repository to attach"
          disabled={saving || busy}
          value={repo?.id ?? ''}
          onChange={(event) => setSelected(event.target.value)}
        >
          <option value="">Choose a repository</option>
          {repos.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} · {item.path}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        title={repo?.path}
        className="max-w-full truncate font-medium text-accent hover:underline disabled:opacity-50"
        disabled={!repo || saving || busy}
        onClick={async () => {
          if (!repo) return;
          setSaving(true);
          try {
            await onAttach(repo);
          } finally {
            setSaving(false);
          }
        }}
      >
        {saving ? 'Attaching…' : repos.length === 1 ? `Attach ${repo?.name}` : 'Attach repository'}
      </button>
    </div>
  );
}

export function FirstCommitNotice({ repo, busy }: { repo: RepoInfo; busy: boolean }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (busy) return;
    let current = true;
    // The stored branch count dates from connection. Confirm against Git before prompting.
    const refresh = async () => {
      try {
        const history = await window.mezair.git.log(repo.id, 1);
        const hasChanges =
          !history.length && (await window.mezair.git.status(repo.id)).files.length > 0;
        if (current) setVisible(hasChanges);
      } catch {
        if (current) setVisible(false);
      }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      current = false;
      window.removeEventListener('focus', refresh);
    };
  }, [repo.id, busy]);
  if (!visible || busy) return null;
  return (
    <div className={noticeClass}>
      <span>
        {repo.name} has no commits yet. A first commit lets you create isolated worktrees.
      </span>
      <Link
        className="font-medium text-accent hover:underline"
        to={`/git?repo=${encodeURIComponent(repo.id)}&tab=changes`}
      >
        Review changes and commit
      </Link>
    </div>
  );
}
