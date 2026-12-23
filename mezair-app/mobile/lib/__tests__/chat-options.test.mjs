import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chatRequestOptions,
  chooseProvider,
  effectiveProvider,
  selectedRepoIds,
  sendRoute,
} from '../chat-options.ts';

const option = (id, extra = {}) => ({
  id,
  label: id,
  available: true,
  defaultModel: 'auto',
  models: [],
  reasoningEfforts: [],
  ...extra,
});
const codex = option('codex', { reasoningEfforts: ['low', 'medium'] });
const claude = option('claude', { models: [{ id: 'opus', label: 'Opus' }] });
const settings = { collaborationMode: 'plan', reasoningEffort: 'medium' };

test('uses the explicit choice, then the thread or host default', () => {
  const providers = [codex, claude];
  assert.equal(effectiveProvider(settings, providers, 'claude').id, 'claude');
  assert.equal(
    effectiveProvider({ ...settings, provider: 'codex' }, providers, 'claude').id,
    'codex',
  );
  // A provider the host no longer lists must not silently become another one.
  assert.equal(
    effectiveProvider({ ...settings, provider: 'devin' }, providers, 'codex'),
    undefined,
  );
  assert.equal(
    effectiveProvider(settings, [option('codex', { available: false }), claude], 'agy').id,
    'claude',
  );
  assert.equal(effectiveProvider(settings, undefined, 'claude'), undefined);
});

test('changing provider drops a model that belongs to the old one', () => {
  const next = chooseProvider({ ...settings, provider: 'codex', model: 'gpt-5.6-sol' }, 'claude');
  assert.equal(next.provider, 'claude');
  assert.equal(next.model, undefined);
});

test('sends an effort only where the provider accepts one', () => {
  assert.deepEqual(chatRequestOptions({ ...settings, model: 'opus' }, claude), {
    provider: 'claude',
    collaborationMode: 'plan',
    model: 'opus',
  });
  assert.equal(chatRequestOptions(settings, codex).reasoningEffort, 'medium');
  assert.deepEqual(chatRequestOptions(settings, undefined), settings);
});

test('messages a live agent, hands off in place, and only forks on old hosts', () => {
  const live = { activeSessionId: 's', threadProvider: 'codex' };
  assert.equal(sendRoute({ ...live, provider: codex }), 'message');
  assert.equal(sendRoute({ ...live, provider: claude }), 'continue');
  assert.equal(sendRoute({ threadProvider: 'codex', provider: codex }), 'continue');
  assert.equal(sendRoute({ ...live }), 'message');
  assert.equal(sendRoute({ threadProvider: 'codex' }), 'new-thread');
});

test('turning off the last repository selects none, and a new workspace starts with all', () => {
  const repos = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(selectedRepoIds(repos, 'w1', { ids: [] }), ['a', 'b']);
  assert.deepEqual(selectedRepoIds(repos, 'w1', { workspaceId: 'w1', ids: ['a', 'b'] }), []);
  assert.deepEqual(selectedRepoIds(repos, 'w2', { workspaceId: 'w1', ids: ['a'] }), ['a', 'b']);
});

test('refresh drops stale model overrides for changed, unavailable and legacy hosts', () => {
  const draft = { ...settings, model: 'opus' };
  assert.equal(chatRequestOptions(draft, claude).model, 'opus');
  for (const provider of [
    undefined,
    codex,
    { ...claude, available: false },
    { ...claude, models: [] },
  ]) {
    assert.equal(chatRequestOptions(draft, provider).model, undefined);
  }
});
