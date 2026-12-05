import type {
  DojoAnalytics,
  DojoPeriod,
  DojoRun,
  DojoRecommendationState,
} from '../../src/shared/dojo-types';
import type { DojoConfig, DojoReport, WorkspaceWithRepos } from '../../src/shared/types';

// All measurements, report text, evidence identifiers and follow-through are synthetic.
// Topic provenance is documented in README.md. Never reads the user's databases.
export const workspace: WorkspaceWithRepos = {
  id: 'synthetic-mezair',
  name: 'Mezair',
  syncSelected: false,
  createdAt: '2026-10-01T09:00:00.000Z',
  updatedAt: '2026-11-13T09:00:00.000Z',
  repos: [
    {
      id: 'synthetic-mezair-repo',
      name: 'mezair',
      path: '/workspace/mezair',
      remoteUrl: '',
      defaultBranch: 'main',
      languages: [],
      status: 'indexed',
      fileCount: 2840,
      branchCount: 8,
    },
  ],
};
export const config: DojoConfig = {
  workspaceId: workspace.id,
  enabled: true,
  lookbackDays: 30,
  scheduleCron: '0 9 * * 1',
  timezone: 'Europe/London',
  lastRunAt: '2026-11-13T09:00:00.000Z',
  nextRunAt: '2026-11-16T09:00:00.000Z',
  updatedAt: '2026-11-09T09:00:00.000Z',
};
const topics = [
  ['Simplify model selection and remember view preferences', 'Model picker', 'implementation'],
  ['Verify hosted Sync and Mesh readiness', 'Hosted Sync & Mesh', 'review'],
  ['Trace macOS launch failure through packaged dependencies', 'Desktop release', 'debugging'],
  ['Add persistent worktrees to chat threads', 'Persistent worktrees', 'implementation'],
  ['Check keyboard focus through chat recovery', 'Chat recovery', 'review'],
  ['Build checkpoints and hunk-level review', 'Chat recovery', 'implementation'],
  ['Capture companion flows for the homepage', 'Website & companion', 'implementation'],
  ['Show progress while generating factory drafts', 'Factory progress', 'implementation'],
  ['Profile first-run onboarding and repository enrichment', 'Onboarding performance', 'debugging'],
  ['Fence stale provider permissions after reconnect', 'Provider permissions', 'review'],
  ['Design owner-hosted MCP access for external agents', 'MCP architecture', 'planning'],
  ['Review factory intake across work-item providers', 'Factory progress', 'planning'],
] as const;
const failures = [
  'Native module ABI mismatch after switching from tests to Electron',
  'Keyboard focus lost after chat recovery',
  'Provider connection interrupted during a long run',
];
const end = Date.parse('2026-11-13T18:00:00.000Z');
export const runs: DojoRun[] = Array.from({ length: 48 }, (_, i) => {
  const [title, workItem, role] = topics[i % topics.length];
  const startedAt = new Date(
    end - Math.floor(i * 0.6) * 86400000 - (i % 3) * 3600000,
  ).toISOString();
  const durationMs = (11 + ((i * 13) % 43) + (i > 23 ? 10 : 0)) * 60000;
  const outcome = [2, 17, 32].includes(i)
    ? 'failed'
    : [9, 30].includes(i)
      ? 'interrupted'
      : i === 27
        ? 'unfinished'
        : i === 41
          ? 'unknown'
          : 'completed';
  const input = 180000 + ((i * 47917) % 700000);
  const output = 4800 + ((i * 1711) % 26000);
  const measured = i % 11 !== 7;
  const cost =
    measured && i % 13 !== 6
      ? Number(((input / 1000000) * 1.25 + (output / 1000000) * 10).toFixed(4))
      : null;
  return {
    id: `synthetic-run-${i + 1}`,
    threadId: `synthetic-thread-${i + 1}`,
    title,
    provider: 'codex',
    model: role === 'planning' ? 'gpt-6-astra' : 'gpt-6.1-sol',
    role,
    workItem,
    startedAt,
    endedAt:
      outcome === 'unfinished' ? null : new Date(Date.parse(startedAt) + durationMs).toISOString(),
    durationMs: outcome === 'unfinished' ? null : durationMs,
    outcome,
    userMessages: 7 + (i % 8),
    corrections: i < 24 ? (i % 9 === 0 ? 1 : 0) : 1 + (i % 3 === 0 ? 1 : 0),
    estimatedTokens: 12000 + i * 510,
    usage: measured
      ? { input, cachedInput: Math.round(input * (0.61 + (i % 6) * 0.035)), output }
      : null,
    cost,
    pricedUsageCount: cost === null ? 0 : 12 + (i % 18),
    usageCount: measured ? 12 + (i % 18) : 0,
    failures:
      outcome === 'failed' || i % 8 === 0
        ? [
            {
              label: failures[i % 3],
              timestamp: new Date(Date.parse(startedAt) + 240000).toISOString(),
            },
          ]
        : [],
    retries: outcome === 'failed' ? 2 : i % 8 === 0 ? 1 : 0,
    tools: 21 + ((i * 7) % 84),
    goalsCompleted: outcome === 'completed' ? 1 : 0,
    contextCompactions: i % 7 === 0 ? 1 : 0,
    contextPercent: 22 + ((i * 7) % 61),
    agents:
      i === 3
        ? [
            {
              id: 'synthetic-agent-review',
              label: 'Review branch isolation',
              model: 'gpt-6.1-sol',
              status: 'completed',
              startedAt: new Date(Date.parse(startedAt) + 180000).toISOString(),
              endedAt: new Date(Date.parse(startedAt) + 1380000).toISOString(),
            },
            {
              id: 'synthetic-agent-verify',
              label: 'Verify recovery and cleanup',
              model: 'gpt-6.1-sol',
              status: 'completed',
              startedAt: new Date(Date.parse(startedAt) + 360000).toISOString(),
              endedAt: new Date(Date.parse(startedAt) + 2160000).toISOString(),
            },
          ]
        : [],
  };
});
export function period(items: DojoRun[]): DojoPeriod {
  const times = items
    .flatMap((r) => (r.durationMs === null ? [] : [r.durationMs]))
    .sort((a, b) => a - b);
  const userMessages = items.reduce((n, r) => n + r.userMessages, 0);
  const corrections = items.reduce((n, r) => n + r.corrections, 0);
  const priced = items.filter((r) => r.cost !== null);
  return {
    runs: items.length,
    completed: items.filter((r) => r.outcome === 'completed').length,
    failed: items.filter((r) => r.outcome === 'failed').length,
    interrupted: items.filter((r) => r.outcome === 'interrupted').length,
    unfinished: items.filter((r) => r.outcome === 'unfinished').length,
    unknown: items.filter((r) => r.outcome === 'unknown').length,
    medianMs: times.length ? times[Math.floor(times.length / 2)] : null,
    p90Ms: times.length ? times[Math.floor(times.length * 0.9)] : null,
    userMessages,
    corrections,
    correctionRate: userMessages ? (corrections / userMessages) * 100 : null,
    measuredRuns: items.filter((r) => r.usage).length,
    tokens: items.reduce((n, r) => n + (r.usage ? r.usage.input + r.usage.output : 0), 0),
    estimatedTokens: items.filter((r) => !r.usage).reduce((n, r) => n + r.estimatedTokens, 0),
    cost: priced.length ? priced.reduce((n, r) => n + r.cost!, 0) : null,
    pricedRuns: priced.length,
    retries: items.reduce((n, r) => n + r.retries, 0),
    toolFailures: items.reduce((n, r) => n + r.failures.length, 0),
  };
}
export const followThrough: DojoRecommendationState[] = [
  ['crafted:0', 'accepted'],
  ['crafted:1', 'applied'],
  ['prompt:0', 'applied'],
  ['prompt:1', 'accepted'],
  ['curated:1', 'dismissed'],
].map(([key, status]) => ({
  reportId: status === 'applied' ? 'synthetic-review-oct29' : 'synthetic-review-nov13',
  key,
  status: status as DojoRecommendationState['status'],
  updatedAt: status === 'applied' ? '2026-10-30T09:00:00.000Z' : '2026-11-13T18:00:00.000Z',
  appliedAt: status === 'applied' ? '2026-10-30T09:00:00.000Z' : null,
}));
export function analytics(days = 30): DojoAnalytics {
  const start = new Date(end - (days - 1) * 86400000);
  start.setUTCHours(0, 0, 0, 0);
  const selected = runs.filter((r) => r.startedAt >= start.toISOString());
  const previous = runs.map((r, i) => ({
    ...r,
    durationMs: (r.durationMs ?? 1800000) + 600000,
    corrections: 1 + (i % 2),
  }));
  return {
    workspaceId: workspace.id,
    windowStart: start.toISOString(),
    windowEnd: new Date(end).toISOString(),
    timezone: 'Europe/London',
    current: period(selected),
    previous: period(previous),
    runs: selected,
    days: Array.from({ length: days }, (_, i) => {
      const date = new Date(start.getTime() + i * 86400000).toISOString().slice(0, 10);
      const group = selected.filter((r) => r.startedAt.startsWith(date));
      const p = period(group);
      return {
        date,
        runs: p.runs,
        completed: p.completed,
        failed: p.failed,
        tokens: p.tokens,
        corrections: p.corrections,
        userMessages: p.userMessages,
        durationMs: p.medianMs,
        cost: p.cost,
      };
    }),
    prices: [],
    followThrough,
    deliveries: [
      'Persistent worktrees',
      'Chat recovery',
      'Website & companion',
      'Factory progress',
      'Provider permissions',
    ].map((workItem) => ({ workItem, completedAt: '2026-11-11T16:00:00.000Z' })),
    reviews: { completed: 2, failed: 0, running: 0, latestError: null },
  };
}
const evidence = (start: number) =>
  Array.from({ length: 3 }, (_, i) => `synthetic-evidence-${start + i}`);
export const report: DojoReport = {
  id: 'synthetic-review-nov13',
  workspaceId: workspace.id,
  status: 'completed',
  trigger: 'manual',
  windowStart: '2026-10-15T00:00:00.000Z',
  windowEnd: '2026-11-13T18:00:00.000Z',
  startedAt: '2026-11-13T18:00:00.000Z',
  completedAt: '2026-11-13T18:02:00.000Z',
  sampleMessageCount: 180,
  metrics: {
    threadCount: 36,
    sessionCount: 48,
    userMessageCount: period(runs).userMessages,
    assistantMessageCount: 720,
    estimatedInputTokens: 340000,
    estimatedOutputTokens: 120000,
    frustrationCount: 3,
    profanityCount: 0,
    correctionCount: period(runs).corrections,
    providers: [],
  },
  summary:
    'Mezair work moves fastest when the request names a concrete user journey and a visible acceptance check. The strongest examples pair chat recovery or worktree changes with a focused replay. Most avoidable rework comes from switching runtime environments and leaving interaction details implicit. Keep the journey-led approach, and make those two checks repeatable.',
  observations: [
    {
      title: 'Verify the journey before calling it done',
      detail:
        'Keyboard focus, recovery, and model selection need a visible check through the full interaction. A passing helper test does not show that focus returns to the composer or that the selected model survives reopening Settings.',
      impact: 'high',
      category: 'accuracy',
    },
    {
      title: 'Make the Node → Electron handoff explicit',
      detail:
        'Package and launch investigations repeatedly cross native-module boundaries. Record the runtime, rebuild for Electron after tests, and launch the packaged artifact before diagnosing another application-level failure.',
      impact: 'medium',
      category: 'workflow',
    },
  ],
  craftedSkills: [
    {
      name: 'mezair-journey-verification',
      description: 'Turn a desktop interaction change into a short, repeatable acceptance pass.',
      reason: 'Repeated across chat recovery, persistent worktrees, and model-picker changes',
      instructions:
        '# Mezair journey verification\n\n1. Name the user journey, starting state, and expected visible result.\n2. Read the affected renderer, preload contract, and service path.\n3. Use an isolated profile with synthetic workspace data.\n4. Exercise the happy path, recovery, keyboard focus, and persistence.\n5. Run the narrow service or utility checks for the changed behavior.\n6. Capture the real component after the action completes.\n7. Report what was observed and any unverified paths.',
      evidenceIds: evidence(1),
      evidenceThreads: [
        { messageId: 'synthetic-evidence-1', threadId: 'synthetic-thread-5' },
        { messageId: 'synthetic-evidence-2', threadId: 'synthetic-thread-4' },
        { messageId: 'synthetic-evidence-3', threadId: 'synthetic-thread-1' },
      ],
    },
    {
      name: 'mezair-native-runtime-handoff',
      description:
        'Keep Node tests, Electron launches, and packaged smoke checks in the right order.',
      reason: 'Repeated during launch troubleshooting and onboarding performance work',
      instructions:
        '# Native runtime handoff\n\n1. Confirm the current Node and Electron versions.\n2. Run the focused Node tests.\n3. Run pnpm run rebuild:native:electron before launching Desktop.\n4. Unset ELECTRON_RUN_AS_NODE for an Electron launch.\n5. Launch with MEZAIR_DEV_USER_DATA_PATH pointing to an isolated profile.\n6. Run scripts/smoke-package.mjs against the packaged artifact.\n7. Record the artifact and runtime that were actually checked.',
      evidenceIds: evidence(4),
      evidenceThreads: [{ messageId: 'synthetic-evidence-4', threadId: 'synthetic-thread-3' }],
    },
  ],
  skillRecommendations: [
    {
      rank: 1,
      library: 'Matt Pocock skills',
      skill: 'diagnosing-bugs',
      reason:
        'Use a structured diagnosis loop for packaged launch failures and onboarding regressions. Capture the runtime and a minimal reproduction before changing code.',
      url: 'https://github.com/mattpocock/skills/tree/main/skills/engineering/diagnosing-bugs',
    },
    {
      rank: 2,
      library: 'Matt Pocock skills',
      skill: 'writing-for-agents',
      reason:
        'Promote repeated acceptance checks and workspace boundaries into durable instructions that the next session can follow.',
      url: 'https://github.com/mattpocock/skills/tree/main/skills/productivity/writing-for-agents',
    },
  ],
  promptRecommendations: [
    {
      title: 'State the visible finish line',
      prompt:
        'Implement the full approved scope. Before finishing, exercise the affected user journey in the real UI with synthetic data. Check keyboard focus, recovery, and saved preferences where relevant; report the observed result.',
      reason: 'The best outcomes included an explicit interaction and acceptance check.',
      evidenceCount: 6,
    },
    {
      title: 'Carry repository boundaries through the change',
      prompt:
        'Read the project AGENTS.md and relevant PATCH.md entry. Keep each workspace’s install and checks local. When owned behavior changes, update the intent guide in the same change.',
      reason: 'Desktop, hosted services, and website work often cross independent workspaces.',
      evidenceCount: 4,
    },
  ],
};
