import { describe, expect, it } from 'vitest';
import type { CodexRegisteredSkill } from '../../../../shared/types';
import {
  buildFileMentionOptionId,
  findActiveSkillMention,
  findActiveSlashCommand,
  getAcpReasoningSummary,
  getCompactModelLabel,
  getCursorModelReasoningEffort,
  getSkillMentionResults,
  getSlashCommandResults,
  getRunSettingsDetail,
  getRunSettingsLabel,
  shouldSendChatMessageFromKey,
  composerEnterMode,
  resolveComposerEnter,
  busyEnterHint,
  type ChatSlashCommand,
} from '../ChatInput';

describe('getRunSettingsDetail', () => {
  const base = {
    model: 'gpt-6.1-sol',
    modelProvider: 'codex' as const,
    reasoningLevel: 'high' as const,
    collaborationMode: 'default' as const,
    fastMode: false,
    fastModeAvailable: true,
  };

  it('names only what differs from the default build run', () => {
    expect(getRunSettingsDetail(base)).toBe('High');
    expect(getRunSettingsDetail({ ...base, reasoningLevel: 'xhigh' })).toBe('Extra high');
    expect(getRunSettingsDetail({ ...base, collaborationMode: 'plan', fastMode: true })).toBe(
      'Plan · High · Fast',
    );
  });

  it('omits effort the model does not support and fast mode that is unavailable', () => {
    expect(
      getRunSettingsDetail({
        ...base,
        reasoningOptions: ['medium'],
        fastMode: true,
        fastModeAvailable: false,
      }),
    ).toBe('');
  });

  it('leaves reasoning to ACP model labels, which already carry it', () => {
    expect(getRunSettingsDetail({ ...base, model: 'gpt-5-high', modelProvider: 'cursor' })).toBe(
      '',
    );
  });
});

describe('getAcpReasoningSummary', () => {
  it('names the selected Antigravity variant and reads its embedded thinking level', () => {
    expect(getCompactModelLabel('auto', 'Auto', 'agy')).toBe('Antigravity default');
    expect(getCompactModelLabel('gemini-helium-xhigh', 'Gemini Helium (XHigh)', 'agy')).toBe(
      'Gemini Helium (XHigh)',
    );
    expect(getAcpReasoningSummary('agy', 'gemini-helium-xhigh').value).toBe('Extra high');
  });

  it('names each agent-client provider in its own reasoning wording', () => {
    const cursor = getAcpReasoningSummary('cursor', 'composer-2');
    expect(cursor.value).toBe('Set by the Grok Build model');
    expect(cursor.hint).toMatch(/^Grok Build model IDs/);

    const devin = getAcpReasoningSummary('devin', 'swe-2');
    expect(devin.value).toBe('Set by the Devin model');
    expect(devin.hint).toContain('Devin');
    expect(devin.hint).not.toContain('Cursor');

    const claude = getAcpReasoningSummary('claude', 'opus');
    expect(claude.value).toBe('Claude Code settings');
    expect(claude.hint).toContain('Claude Code');
    expect(claude.hint).not.toContain('Cursor');
  });

  it('reads the effort from Cursor and Devin model ids in either suffix form', () => {
    expect(getAcpReasoningSummary('cursor', 'gpt-5-high').value).toBe('High');
    expect(getAcpReasoningSummary('cursor', 'gpt-5.6-sol[reasoning=medium]').value).toBe('Medium');
    expect(getAcpReasoningSummary('devin', 'swe-2-xhigh').value).toBe('Extra high');
  });

  it('never reads an effort from a Claude Code model id, which Mezair does not use for reasoning', () => {
    expect(getAcpReasoningSummary('claude', 'claude-opus-high').value).toBe('Claude Code settings');
    expect(
      getRunSettingsDetail({
        model: 'claude-opus-high',
        modelProvider: 'claude',
        reasoningLevel: 'high',
        collaborationMode: 'default',
        fastMode: false,
        fastModeAvailable: false,
      }),
    ).toBe('');
  });
});

describe('getRunSettingsLabel', () => {
  it('summarises mode, model, and reasoning in one compact label', () => {
    expect(getRunSettingsLabel('5.6 Sol', 'default', 'medium')).toBe('Build · 5.6 Sol · Medium');
    expect(getRunSettingsLabel('5.6 Terra', 'plan', 'high')).toBe('Plan · 5.6 Terra · High');
  });

  it('omits separate reasoning when the selected model controls it', () => {
    expect(getRunSettingsLabel('Fable 5 Thinking High', 'default')).toBe(
      'Build · Fable 5 Thinking High',
    );
  });
});

describe('Cursor model labels', () => {
  it('keeps model, reasoning, and strategy legible in the compact trigger', () => {
    expect(getCursorModelReasoningEffort('claude-fable-5-thinking-high')).toBe('high');
    expect(
      getCompactModelLabel(
        'claude-fable-5-thinking-high',
        'Fable 5 1M Thinking (NO ZDR)',
        'cursor',
      ),
    ).toBe('Fable 5');
    expect(
      getRunSettingsLabel(
        getCompactModelLabel(
          'claude-fable-5-thinking-high',
          'Fable 5 1M Thinking (NO ZDR)',
          'cursor',
        ),
        'default',
        getCursorModelReasoningEffort('claude-fable-5-thinking-high'),
      ),
    ).toBe('Build · Fable 5 · High');
  });

  it('keeps automatic model routing distinct from the build mode', () => {
    expect(getCompactModelLabel('auto', 'Auto (current, default)', 'cursor')).toBe(
      'Grok Build auto',
    );
    expect(getCursorModelReasoningEffort('auto')).toBeUndefined();
    expect(getRunSettingsLabel('Grok Build auto', 'default')).toBe('Build · Grok Build auto');
  });
});

describe('shouldSendChatMessageFromKey', () => {
  it('requires an explicit modifier to send during an active run', () => {
    expect(shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: false, busy: true })).toBe(false);
    expect(
      shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: false, busy: true, metaKey: true }),
    ).toBe(true);
    expect(
      shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: false, busy: true, ctrlKey: true }),
    ).toBe(true);
    expect(
      shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: true, busy: true, metaKey: true }),
    ).toBe(false);
    expect(
      shouldSendChatMessageFromKey({
        key: 'Enter',
        shiftKey: false,
        busy: true,
        metaKey: true,
        isComposing: true,
      }),
    ).toBe(false);
  });
  it('sends on Enter with or without command modifiers', () => {
    expect(shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: false })).toBe(true);
    expect(shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: false, metaKey: true })).toBe(
      true,
    );
    expect(shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: false, ctrlKey: true })).toBe(
      true,
    );
  });

  it('keeps Shift+Enter available for new lines', () => {
    expect(shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: true })).toBe(false);
  });

  it('does not send while an input method editor is composing text', () => {
    expect(shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: false, isComposing: true })).toBe(
      false,
    );
    expect(shouldSendChatMessageFromKey({ key: 'Enter', shiftKey: false, keyCode: 229 })).toBe(
      false,
    );
  });

  it('ignores non-send keys', () => {
    expect(shouldSendChatMessageFromKey({ key: 'Tab', shiftKey: false })).toBe(false);
    expect(shouldSendChatMessageFromKey({ key: 'a', shiftKey: false })).toBe(false);
  });
});

describe('buildFileMentionOptionId', () => {
  it('builds stable DOM-safe ids for file mention options', () => {
    expect(
      buildFileMentionOptionId({
        repoId: 'repo 1',
        repoName: 'App',
        name: 'Thing.tsx',
        path: '/repo/src/components/Thing.tsx',
        relativePath: 'src/components/Thing.tsx',
        size: 123,
      }),
    ).toBe('chat-file-mention-option-repo-1-src-components-Thing-tsx');
  });
});

describe('findActiveSlashCommand', () => {
  it('detects slash commands only at the start of the composer', () => {
    expect(findActiveSlashCommand('/pl', 3)).toEqual({ start: 0, end: 3, query: 'pl' });
    expect(findActiveSlashCommand('please /pl', 10)).toBeNull();
    expect(findActiveSlashCommand('/plan ADO-', 10)).toBeNull();
  });
});

describe('findActiveSkillMention', () => {
  it('detects dollar-prefixed skill mentions at token boundaries', () => {
    expect(findActiveSkillMention('use $front', 10)).toEqual({
      start: 4,
      end: 10,
      query: 'front',
    });
    expect(findActiveSkillMention('cost is $front', 14)).toEqual({
      start: 8,
      end: 14,
      query: 'front',
    });
    expect(findActiveSkillMention('email$a', 7)).toBeNull();
  });
});

describe('getSlashCommandResults', () => {
  it('filters commands by command, label, and description', () => {
    const commands: ChatSlashCommand[] = [
      { id: 'plan', command: '/plan', label: 'Plan work item', description: 'Create a plan' },
      { id: 'fix', command: '/fix', label: 'Fix work item', description: 'Implement a ticket' },
    ];

    expect(getSlashCommandResults(commands, 'imp').map((command) => command.id)).toEqual(['fix']);
    expect(getSlashCommandResults(commands, '').map((command) => command.id)).toEqual([
      'plan',
      'fix',
    ]);
  });
});

describe('getSkillMentionResults', () => {
  it('filters skills by name, description, scope, and source', () => {
    const skills: CodexRegisteredSkill[] = [
      {
        id: 'project:add-feature',
        name: 'add-feature',
        description: 'Feature workflow',
        path: '/repo/.agents/skills/add-feature/SKILL.md',
        directory: '/repo/.agents/skills/add-feature',
        scope: 'project',
      },
      {
        id: 'plugin:frontend-app-builder',
        name: 'frontend-app-builder',
        description: 'Build UI',
        path: '/skills/frontend/SKILL.md',
        directory: '/skills/frontend',
        scope: 'plugin',
      },
    ];

    expect(getSkillMentionResults(skills, 'front').map((skill) => skill.name)).toEqual([
      'frontend-app-builder',
    ]);
    expect(getSkillMentionResults(skills, 'project').map((skill) => skill.name)).toEqual([
      'add-feature',
    ]);
  });
});

describe('resolveComposerEnter', () => {
  const enter = (busy: boolean, extra: { shiftKey?: boolean; metaKey?: boolean } = {}) => ({
    key: 'Enter',
    shiftKey: false,
    busy,
    ...extra,
  });

  it('sends the selected option when idle', () => {
    expect(resolveComposerEnter(enter(false), 'guide')).toBe('selected');
    expect(resolveComposerEnter(enter(false, { shiftKey: true }), 'guide')).toBeNull();
  });

  it('guides on Enter and queues on the modifier by default', () => {
    expect(resolveComposerEnter(enter(true), 'guide')).toBe('guide');
    expect(resolveComposerEnter(enter(true, { metaKey: true }), 'guide')).toBe('queue');
  });

  it('follows the visible busy action and preserves explicit newline mode', () => {
    expect(resolveComposerEnter(enter(true), composerEnterMode('guide', 'queue'))).toBe('queue');
    expect(resolveComposerEnter(enter(true), composerEnterMode('queue', 'guide'))).toBe('guide');
    expect(resolveComposerEnter(enter(true), composerEnterMode('guide', 'side'))).toBe('selected');
    expect(resolveComposerEnter(enter(true), composerEnterMode('newline', 'side'))).toBeNull();
  });

  it('honours the queue preference', () => {
    expect(resolveComposerEnter(enter(true), 'queue')).toBe('queue');
    expect(resolveComposerEnter(enter(true, { metaKey: true }), 'queue')).toBe('guide');
  });

  it('keeps the legacy newline behaviour when chosen', () => {
    expect(resolveComposerEnter(enter(true), 'newline')).toBeNull();
    expect(resolveComposerEnter(enter(true, { metaKey: true }), 'newline')).toBe('selected');
  });

  it('never sends on Shift+Enter or during IME composition', () => {
    expect(resolveComposerEnter(enter(true, { shiftKey: true }), 'guide')).toBeNull();
    expect(resolveComposerEnter({ ...enter(true), isComposing: true }, 'guide')).toBeNull();
  });

  it('describes only the modes the provider supports', () => {
    expect(busyEnterHint('guide', true, true)).toMatch(/Enter to guide now · .* to queue next/);
    expect(busyEnterHint('guide', false, true)).toBe('Enter to queue next');
    expect(busyEnterHint('queue', true, false)).toBe('Enter to guide now');
  });
});
