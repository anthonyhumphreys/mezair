import type { CodexEvent } from '../../shared/types.js';
import type { DojoPrice } from '../../shared/dojo-types.js';
import { USAGE_BUCKET_MS, type UsageDataset, type UsageRow } from '../../shared/usage.js';
import { getDb } from '../db/database.js';
import {
  listDojoPrices,
  priceDojoUsage,
  reportedUsageCost,
  validDojoUsage,
} from './dojo-analytics.service.js';

interface EventRow {
  session_id: string;
  event_json: string;
  timestamp: string;
}

interface SessionRow {
  id: string;
  provider: string | null;
  thread_id: string | null;
  workspace_id: string | null;
  repo_id: string | null;
}

const USAGE_TYPES = "('usage','usage_context','turn_outcome')";
/** Usage events are tiny. Skipping larger ones avoids parsing every stored diff and log. */
const MAX_EVENT_BYTES = 4096;

function epoch(value: string): number {
  return Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
}

function named(sql: string): Record<string, string> {
  return Object.fromEntries(
    (getDb().prepare(sql).all() as Array<{ id: string; name: string }>).map((row) => [
      row.id,
      row.name,
    ]),
  );
}

/**
 * Every recorded token, cost and turn across all workspaces, compacted into a cube small
 * enough for the renderer to filter and regroup without another query.
 */
export function getUsageDataset(now = new Date()): UsageDataset {
  const db = getDb();
  const sessions = new Map(
    (
      db
        .prepare(
          `SELECT s.id, s.provider, s.thread_id, t.workspace_id,
             COALESCE(s.repo_id, t.active_repo_id, json_extract(t.repo_ids_json, '$[0]')) AS repo_id
           FROM chat_sessions s LEFT JOIN chat_threads t ON t.id = s.thread_id`,
        )
        .all() as SessionRow[]
    ).map((row) => [row.id, row]),
  );
  const telemetry = db
    .prepare(
      `SELECT session_id, event_json, timestamp FROM dojo_execution_events
       WHERE json_extract(event_json, '$.type') IN ${USAGE_TYPES}`,
    )
    .all() as EventRow[];
  // Some sessions only persisted these events with their chat.
  const transcript = db
    .prepare(
      `SELECT session_id, event_json, timestamp FROM chat_messages
       WHERE session_id IS NOT NULL AND event_json IS NOT NULL
         AND octet_length(event_json) < ${MAX_EVENT_BYTES}
         AND (event_json LIKE '%"usage%' OR event_json LIKE '%"turn_outcome"%')
         AND json_valid(event_json)
         AND json_extract(event_json, '$.type') IN ${USAGE_TYPES}`,
    )
    .all() as EventRow[];

  const prices = listDojoPrices();
  const priceFor = new Map(prices.map((price) => [`${price.provider}\n${price.model}`, price]));
  const recorded = new Set(telemetry.map((row) => row.session_id));
  const seenUsage = new Set<string>();
  const selectedModel = new Map<string, string>();
  const cells = new Map<string, UsageRow>();

  const add = (row: EventRow, fromTranscript: boolean) => {
    const session = sessions.get(row.session_id);
    const time = epoch(row.timestamp);
    if (!session || !Number.isFinite(time)) return;
    const event = JSON.parse(row.event_json) as CodexEvent;
    // Only usage events carry an ID. The others are written to both stores for one session.
    if (fromTranscript && event.type !== 'usage' && recorded.has(row.session_id)) return;

    const provider = session.provider ?? 'unknown';
    const named = event.model && !event.model.startsWith('<') ? event.model : null;
    const chatKey = `${provider}\n${session.thread_id}`;
    // Only usage events name the model that answered. The others carry the chat's setting,
    // which can be an alias such as "opus" or "auto".
    const model = event.type === 'usage' ? named : null;
    if (named && event.type !== 'usage') selectedModel.set(chatKey, named);
    const at = Math.floor(time / USAGE_BUCKET_MS) * USAGE_BUCKET_MS;
    const cell = (): UsageRow => {
      const key = [at, provider, model, session.id].join('\n');
      let value = cells.get(key);
      if (!value) {
        value = {
          at,
          provider,
          model,
          threadId: session.thread_id,
          workspaceId: session.workspace_id,
          repoId: session.repo_id,
          input: 0,
          cachedInput: 0,
          output: 0,
          measured: 0,
          reportedCost: 0,
          estimatedCost: 0,
          costed: 0,
          unpricedTokens: 0,
          turns: 0,
          failedTurns: 0,
        };
        cells.set(key, value);
      }
      return value;
    };

    if (event.type === 'turn_outcome') {
      if (!event.turnOutcome || event.turnOutcome === 'inProgress') return;
      const value = cell();
      value.turns++;
      if (event.turnOutcome === 'failed') value.failedTurns++;
      return;
    }
    const reported = reportedUsageCost(event);
    if (event.type === 'usage_context') {
      if (reported === null) return;
      const value = cell();
      value.reportedCost += reported;
      value.costed++;
      return;
    }
    if (!validDojoUsage(event.usage)) return;
    const tokens = event.usage.input + event.usage.output;
    if (tokens === 0 && !reported) return;
    if (event.usageId) {
      const key = `${provider}:${event.usageId}`;
      if (seenUsage.has(key)) return;
      seenUsage.add(key);
    }
    const value = cell();
    value.input += event.usage.input;
    value.cachedInput += event.usage.cachedInput;
    value.output += event.usage.output;
    value.measured++;
    const price: DojoPrice | undefined = event.usagePrice ?? priceFor.get(`${provider}\n${model}`);
    if (reported !== null) {
      value.reportedCost += reported;
      value.costed++;
    } else if (price) {
      value.estimatedCost += priceDojoUsage(event.usage, price);
      value.costed++;
    } else value.unpricedTokens += tokens;
  };
  for (const row of telemetry) add(row, false);
  for (const row of transcript) add(row, true);

  const rows = [...cells.values()].sort((a, b) => a.at - b.at);
  // Credit turns to the model their chat was using at the time, so a model filter keeps them.
  const lastModel = new Map<string, string>();
  for (const pass of [rows, [...rows].reverse()])
    for (const row of pass) {
      const key = `${row.provider}\n${row.threadId}`;
      if (row.model) lastModel.set(key, row.model);
      else if (!row.measured) row.model = lastModel.get(key) ?? null;
    }
  for (const row of rows)
    if (!row.model && !row.measured)
      row.model = selectedModel.get(`${row.provider}\n${row.threadId}`) ?? null;

  return {
    generatedAt: now.toISOString(),
    rows,
    threads: named('SELECT id, title AS name FROM chat_threads'),
    workspaces: named('SELECT id, name FROM workspaces'),
    repos: named('SELECT id, name FROM repos'),
    prices,
  };
}
