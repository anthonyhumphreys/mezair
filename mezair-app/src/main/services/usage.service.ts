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
/** Both stores save a turn's outcome in the same call, moments apart. */
const SAME_OUTCOME_MS = 5000;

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
  const savedOutcomes = new Map<string, number[]>();
  const seenUsage = new Set<string>();
  const cells = new Map<string, UsageRow>();
  /** The latest model each chat got an answer from, and whether that was in this turn. */
  const answered = new Map<string, { model: string; thisTurn: boolean }>();
  const lastSetting = new Map<string, string>();
  /** What a chat setting such as "opus" or "auto" last turned out to be. */
  const resolved = new Map<string, string>();

  const parse = (row: EventRow) => ({
    session: sessions.get(row.session_id),
    time: epoch(row.timestamp),
    event: JSON.parse(row.event_json) as CodexEvent,
  });
  type Entry = ReturnType<typeof parse>;
  const outcomeKey = (session: SessionRow, event: CodexEvent) =>
    `${session.id}\n${event.turnOutcome}`;

  /** Whether telemetry already has this transcript event. Usage is matched by its ID instead. */
  const inTelemetry = ({ session, time, event }: Entry): boolean => {
    if (!session || event.type === 'usage') return false;
    if (event.type !== 'turn_outcome') return recorded.has(session.id);
    const saved = savedOutcomes.get(outcomeKey(session, event)) ?? [];
    const match = saved.findIndex((other) => Math.abs(other - time) <= SAME_OUTCOME_MS);
    if (match < 0) return false;
    saved.splice(match, 1);
    return true;
  };

  const add = ({ session, time, event }: Entry) => {
    if (!session || !Number.isFinite(time)) return;
    const provider = session.provider ?? 'unknown';
    const named = event.model && !event.model.startsWith('<') ? event.model : null;
    const chatKey = `${provider}\n${session.thread_id}`;
    // Only usage events name the model that answered. The others carry the chat's setting,
    // so credit them to the model that setting stood for at the time.
    let model = named;
    if (event.type !== 'usage') {
      if (named) lastSetting.set(chatKey, named);
      const setting = named ?? lastSetting.get(chatKey);
      const settingKey = `${provider}\n${setting}`;
      const last = answered.get(chatKey);
      if (last?.thisTurn) {
        model = last.model;
        if (setting) resolved.set(settingKey, model);
      } else if (setting) model = resolved.get(settingKey) ?? setting;
      else model = last?.model ?? null;
      if (event.type === 'turn_outcome' && last) last.thisTurn = false;
    }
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
    if (named) answered.set(chatKey, { model: named, thisTurn: true });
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
  const entries = telemetry.map(parse);
  for (const { session, time, event } of entries) {
    if (!session || event.type !== 'turn_outcome') continue;
    const key = outcomeKey(session, event);
    const saved = savedOutcomes.get(key);
    if (saved) saved.push(time);
    else savedOutcomes.set(key, [time]);
  }
  entries.push(...transcript.map(parse).filter((entry) => !inTelemetry(entry)));
  // In time order, so nothing is credited to a model the chat only used later.
  for (const entry of entries.sort((a, b) => a.time - b.time)) add(entry);

  const rows = [...cells.values()].sort((a, b) => a.at - b.at);

  return {
    generatedAt: now.toISOString(),
    rows,
    threads: named('SELECT id, title AS name FROM chat_threads'),
    workspaces: named('SELECT id, name FROM workspaces'),
    repos: named('SELECT id, name FROM repos'),
    prices,
  };
}
