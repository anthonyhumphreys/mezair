import { ROLE_FEATURES, type Feature } from '../../shared/types.js';
import type { ComplianceSuggestion } from '../../shared/compliance-project.js';
import { getDb } from '../db/database.js';
import { listLibraryItems } from './library.service.js';
import { getSettings } from './settings.service.js';
import { cachedWorkItemRows } from './workitem-context.service.js';
import { getWorkspace } from './workspace.service.js';
import { linkedComplianceRepos } from './compliance-project.service.js';

function repositoryKey(remote?: string | null) {
  if (!remote) return;
  try {
    const url = new URL(remote.replace(/^git@([^:]+):/, 'https://$1/'));
    if (!['ssh:', 'https:'].includes(url.protocol)) return;
    return url.host + url.pathname.replace(/\/$/, '').replace(/\.git$/, '');
  } catch {
    return;
  }
}

// Only titles and run counts are offered locally. The user edits the precise
// source and statement before any part of a suggestion goes to Compliance.
export async function complianceSuggestions(workspaceId: string) {
  const linked = linkedComplianceRepos(workspaceId);
  const settings = getSettings();
  const allowed = (feature: Feature) =>
    settings.showAllTools ||
    !settings.userRole ||
    ROLE_FEATURES[settings.userRole]?.includes(feature);
  const repos = getWorkspace(workspaceId).repos.filter((repo) => linked.includes(repo.id));
  const work = allowed('workitems') && repos.length ? cachedWorkItemRows(workspaceId) : [];
  const suggestions: ComplianceSuggestion[] = [];
  for (const repo of repos) {
    const add = (source: string, fact: string) =>
      suggestions.push({
        repoId: repo.id,
        sourceLabel: (repo.name + ' · ' + source).slice(0, 300),
        fact: fact.slice(0, 2000),
      });
    if (allowed('adrs')) {
      const adrs = await listLibraryItems(workspaceId, { repoId: repo.id, kind: 'adr' });
      for (const item of adrs.slice(0, 5)) add('ADR', item.title);
    }
    const checks = [
      {
        feature: 'security',
        name: 'Security audit',
        query: `SELECT a.completed_at AS date,
          (SELECT COUNT(*) FROM security_findings f WHERE f.audit_id = a.id AND f.dismissed = 0) AS count
          FROM security_audits a WHERE a.repo_id = ? AND a.status='completed' AND a.completed_at IS NOT NULL
          ORDER BY a.completed_at DESC LIMIT 1`,
      },
      {
        feature: 'codereview',
        name: 'Code review',
        query: `SELECT r.completed_at AS date,
          (SELECT COUNT(*) FROM code_review_findings f WHERE f.review_id = r.id AND f.dismissed = 0) AS count
          FROM code_reviews r WHERE r.repo_id = ? AND r.status='completed' AND r.completed_at IS NOT NULL
          ORDER BY r.completed_at DESC LIMIT 1`,
      },
    ] as const;
    for (const check of checks) {
      if (!allowed(check.feature)) continue;
      const result = getDb().prepare(check.query).get(repo.id) as
        { date: string; count: number } | undefined;
      if (result)
        add(
          check.name,
          check.name +
            ' completed ' +
            result.date.slice(0, 10) +
            ' with ' +
            result.count +
            ' non-dismissed findings.',
        );
    }
    const key = repositoryKey(repo.remoteUrl);
    if (key)
      for (const item of work.filter((row) => repositoryKey(row.repo_url) === key).slice(0, 5))
        add('Work item ' + item.id, item.title + ' (' + item.state + ')');
  }
  const current = linkedComplianceRepos(workspaceId);
  return suggestions.filter((item) => current.includes(item.repoId));
}
