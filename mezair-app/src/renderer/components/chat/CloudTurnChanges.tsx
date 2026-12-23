import { useState } from 'react';
import type { CloudPatch, CloudTurnReview } from '../../../shared/remote-chat';

export function CloudTurnChanges({
  chatId,
  turnId,
  review,
}: {
  chatId: string;
  turnId: string;
  review: CloudTurnReview;
}) {
  return (
    <section
      aria-label="Cloud workspace changes"
      className="space-y-2 rounded-lg border border-border bg-bg-secondary p-3 text-xs leading-5 text-text-secondary"
    >
      <h4 className="font-semibold text-text-primary">Changes since checkout</h4>
      {review.patches.map((repo) => (
        <PatchRow key={repo.repositoryId} chatId={chatId} turnId={turnId} repo={repo} />
      ))}
      {review.omitted > 0 && (
        <p className="text-warning">{review.omitted} more repositories could not be checked.</p>
      )}
      {review.patches.some((p) => p.artifactId) && (
        <p>
          Encrypted patches are available for seven days. Each covers the original commit through
          this turn. Saving a patch leaves your local files unchanged.
        </p>
      )}
      <h4 className="pt-1 font-semibold text-text-primary">Observed checks</h4>
      {review.checks.length ? (
        <ul>
          {review.checks.map((check, index) => (
            <li key={index}>
              <code>{check.runner}</code> ·{' '}
              <span className={check.exitCode === 0 ? 'text-success' : 'text-error'}>
                {check.exitCode === 0 ? 'Passed' : 'Failed with exit code ' + check.exitCode}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p>No test, lint or type-check results were reported to Mezair.</p>
      )}
    </section>
  );
}

function PatchRow({ chatId, turnId, repo }: { chatId: string; turnId: string; repo: CloudPatch }) {
  const [patch, setPatch] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  async function read(save: boolean) {
    if (busy) return;
    if (!save && patch) {
      setPatch(undefined);
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const text = await window.mezair.syncRuntime.remoteCloudPatch(
        { chatId, turnId, repositoryId: repo.repositoryId },
        save,
      );
      if (text === null) return;
      if (save) setNotice('Patch saved.');
      else setPatch(text);
    } catch {
      setNotice(
        save
          ? 'Could not save the patch. Choose a new filename and check that the patch is still available.'
          : 'Could not open this patch. Check Sync and the seven-day retention period.',
      );
    } finally {
      setBusy(false);
    }
  }
  const limit = 48000;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="break-all font-mono" title={repo.commit}>
          {repo.repositoryId} · {repo.commit.slice(0, 10)}
        </span>
        <span>
          {repo.files
            ? repo.files + (repo.files === 1 ? ' file' : ' files')
            : repo.partial
              ? 'Patch unavailable'
              : 'No changes'}
        </span>
        {repo.artifactId && (
          <>
            <button
              type="button"
              className="text-accent hover:underline disabled:opacity-50"
              disabled={busy}
              onClick={() => void read(false)}
            >
              {patch ? 'Hide diff' : 'View diff'}
            </button>
            <button
              type="button"
              className="text-accent hover:underline disabled:opacity-50"
              disabled={busy}
              onClick={() => void read(true)}
            >
              Save patch
            </button>
          </>
        )}
      </div>
      {repo.partial && (
        <p className="text-warning">
          Review incomplete. Large files, links and sensitive paths may be missing. Inspect the
          worker before ending it.
        </p>
      )}
      {patch && (
        <pre
          aria-label="Git patch"
          tabIndex={0}
          className="max-h-72 select-text overflow-auto rounded-md border border-border bg-bg-primary p-3 font-mono text-[11px] leading-4 text-text-primary"
        >
          {patch
            .slice(0, limit)
            .split('\n')
            .slice(0, 600)
            .map((line, i) => (
              <span
                key={i}
                className={
                  line.startsWith('+')
                    ? 'text-success'
                    : line.startsWith('-')
                      ? 'text-error'
                      : line.startsWith('@@')
                        ? 'text-accent'
                        : undefined
                }
              >
                {line}
                {'\n'}
              </span>
            ))}
          {(patch.length > limit || patch.split('\n', 601).length > 600) &&
            'Preview shortened. Save the patch to see the full diff.'}
        </pre>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  );
}
