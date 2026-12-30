import assert from 'node:assert/strict';
import test from 'node:test';
import { loadNewTaskDraft, saveNewTaskDraft, clearNewTaskDraft } from '../new-task-draft.ts';
import {
  changedChoices,
  canSendToThread,
  chatReasoning,
  chatRequestOptions,
  chooseProvider,
  effectiveProvider,
  followThread,
  selectedRepoIds,
  settingsForStart,
  sendRoute,
  threadModel,
  threadSettings,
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
    effectiveProvider(settings, [option('codex', { available: false }), claude], 'agy'),
    undefined,
  );
  assert.equal(effectiveProvider(settings, undefined, 'claude'), undefined);
});

test('local chats stay pinned, send model-specific effort and never silently change Plan to Build', () => {
  const build = { collaborationMode: 'default' };
  const muse = option('muse', {
    models: [
      { id: 'auto' },
      { id: 'spark', supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low' },
    ],
  });
  const agy = option('agy', { models: [{ id: 'auto' }] });
  assert.equal(effectiveProvider(build, [codex], 'muse'), undefined);
  assert.deepEqual(
    chatRequestOptions({ ...build, model: 'spark', reasoningEffort: 'high' }, muse),
    { ...build, model: 'spark', reasoningEffort: 'high', provider: 'muse' },
  );
  for (const provider of [muse, agy]) {
    assert.throws(() => chatRequestOptions(settings, provider), /Build only/);
    assert.throws(
      () => chatRequestOptions({ ...build, provider: provider.id }, undefined),
      /choose another/,
    );
    assert.deepEqual(chatRequestOptions({ ...build, reasoningEffort: 'high' }, provider), {
      ...build,
      model: 'auto',
      provider: provider.id,
    });
  }
});

test('sends the exact Antigravity variant on start and resume without a separate effort', () => {
  const model = 'gemini-helium-medium';
  const agy = option('agy', { models: [{ id: 'auto' }, { id: model, label: 'Gemini Helium (Medium)' }] });
  const selection = { provider: 'agy', collaborationMode: 'default', model };
  for (const context of ['start', 'thread']) {
    assert.deepEqual(chatRequestOptions({ ...selection, reasoningEffort: 'high' }, agy, context), selection);
  }
});

test('preserves a missing Antigravity choice across refresh and blocks fallback until reselected', () => {
  const model = 'gemini-helium-high';
  const missing = option('agy', { models: [{ id: 'auto' }] });
  const refreshed = option('agy', { models: [...missing.models, { id: model }] });
  const choice = { provider: 'agy', collaborationMode: 'default', model };
  const current = threadSettings({ collaborationMode: 'default' }, choice);
  assert.deepEqual(settingsForStart(choice, missing), choice);
  for (const context of ['start', 'thread']) {
    for (const draft of [choice, current]) {
      assert.throws(() => chatRequestOptions(draft, missing, context), /Refresh.*choose/i);
      assert.deepEqual(chatRequestOptions(draft, refreshed, context), choice);
      assert.equal(chatRequestOptions({ ...draft, model: 'auto' }, missing, context).model, 'auto');
    }
  }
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
  assert.equal(sendRoute({ ...live, provider: codex, restartForAccess: true }), 'continue');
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

test('an opened thread shows and sends its own model and effort', () => {
  const thread = { provider: 'codex', model: 'gpt-6.3-astra', reasoningEffort: 'high' };
  const host = {
    ...codex,
    models: [
      { id: 'gpt-6.3-astra', label: 'Astra', supportedReasoningEfforts: ['medium', 'high'] },
    ],
  };
  const shown = threadSettings({ collaborationMode: 'default' }, thread);
  assert.deepEqual(chatRequestOptions(shown, host), {
    provider: 'codex',
    collaborationMode: 'default',
    model: 'gpt-6.3-astra',
    reasoningEffort: 'high',
  });
});

test('changing the mode leaves the thread free to follow a model change on Desktop', () => {
  const thread = { provider: 'codex', model: 'a', reasoningEffort: 'high' };
  const choices = { collaborationMode: 'default' };
  const shown = threadSettings(choices, thread);
  const planned = changedChoices(choices, shown, { ...shown, collaborationMode: 'plan' });
  assert.deepEqual(threadSettings(planned, { ...thread, model: 'b', reasoningEffort: 'low' }), {
    provider: undefined,
    model: 'b',
    collaborationMode: 'plan',
    reasoningEffort: 'low',
  });
  const picked = changedChoices(planned, shown, { ...shown, model: 'c' });
  assert.equal(threadSettings(picked, { ...thread, model: 'b' }).model, 'c');
});

test('handing a thread to another provider does not carry its model across', () => {
  const thread = { provider: 'codex', model: 'gpt-6.3-astra', reasoningEffort: 'high' };
  const choices = { collaborationMode: 'default' };
  const shown = threadSettings(choices, thread);
  const next = changedChoices(choices, shown, chooseProvider(shown, 'claude'));
  assert.equal(threadModel(next, thread), undefined);
  assert.equal(threadSettings(next, thread).model, undefined);
});

test('a newer saved selection replaces the choice made on this screen', () => {
  const choices = { collaborationMode: 'plan', model: 'gpt-5.5', reasoningEffort: 'low' };
  const thread = { provider: 'codex', model: 'gpt-6.3-astra', reasoningEffort: 'high' };
  assert.deepEqual(threadSettings(followThread(choices, thread), thread), {
    provider: undefined,
    model: 'gpt-6.3-astra',
    collaborationMode: 'plan',
    reasoningEffort: 'high',
  });
  // Older hosts report neither, and an unsent handoff belongs to another provider.
  assert.equal(followThread(choices, { provider: 'codex' }), choices);
  const handoff = { ...choices, provider: 'claude', model: 'opus' };
  assert.equal(followThread(handoff, thread), handoff);
});

test('dismissing a draft keeps the screenshot until the task starts', () => {
  const images = [{ id: 'screenshot' }];
  saveNewTaskDraft({ ...loadNewTaskDraft(), text: 'Fix this', images });
  assert.deepEqual(loadNewTaskDraft().images, images);
  clearNewTaskDraft();
  assert.deepEqual(loadNewTaskDraft(), {
    text: '',
    settings: { collaborationMode: 'default' },
    images: [],
  });
});

test('only existing threads can keep an agent whose catalogue was filtered', () => {
  const filtered = { ...codex, available: false, existingThreadsOnly: true };
  assert.equal(canSendToThread(filtered, 'codex'), true);
  assert.equal(canSendToThread(filtered, 'claude'), false);
  assert.equal(canSendToThread({ ...codex, available: false }, 'codex'), false);
  assert.equal(canSendToThread(undefined, 'codex'), false);
});

test('a removed model falls back only on a new task, never on an existing thread', () => {
  const host = {
    ...codex,
    defaultModel: 'current',
    models: [{ id: 'current', supportedReasoningEfforts: ['low'] }],
  };
  assert.equal(
    chatRequestOptions({ ...settings, model: 'current' }, host, 'thread').model,
    'current',
  );
  const stale = { ...settings, model: 'removed' };
  assert.deepEqual(chatRequestOptions(stale, host), {
    provider: 'codex',
    collaborationMode: 'plan',
    model: 'current',
    reasoningEffort: 'low',
  });
  assert.deepEqual(chatRequestOptions(stale, host, 'thread'), {
    provider: 'codex',
    collaborationMode: 'plan',
  });
});

test('new tasks start in Build and follow the desktop model and effort', () => {
  const draft = loadNewTaskDraft().settings;
  const provider = {
    ...codex,
    defaultModel: 'astra',
    defaultReasoningEffort: 'high',
    models: [
      { id: 'astra', supportedReasoningEfforts: ['high', 'persistent'] },
      { id: 'sol', supportedReasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'low' },
      { id: 'fixed', supportedReasoningEfforts: [] },
    ],
  };
  assert.deepEqual(chatRequestOptions(draft, provider), {
    collaborationMode: 'default',
    provider: 'codex',
    model: 'astra',
    reasoningEffort: 'high',
  });
  assert.deepEqual(chatRequestOptions(draft, provider, 'thread'), {
    provider: 'codex',
    collaborationMode: 'default',
  });
  const choice = { ...draft, reasoningEffort: 'persistent' };
  assert.equal(chatRequestOptions(choice, provider, 'thread').model, undefined);
  assert.deepEqual(chatReasoning(choice, provider), {
    efforts: ['high', 'persistent'],
    selected: 'persistent',
  });
  assert.equal(chatRequestOptions(choice, provider).reasoningEffort, 'persistent');
  assert.equal(
    chatRequestOptions(
      { ...choice, model: 'sol' },
      { ...provider, defaultReasoningEffort: 'medium' },
    ).reasoningEffort,
    'low',
  );
  assert.equal(
    chatRequestOptions({ ...choice, model: 'fixed' }, provider).reasoningEffort,
    undefined,
  );
  const other = chooseProvider(choice, 'claude');
  assert.equal(other.reasoningEffort, undefined);
  assert.equal(chatRequestOptions(other, claude).reasoningEffort, undefined);
});
