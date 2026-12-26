import { describe, expect, it } from 'vitest';
import {
  normaliseDebugModel,
  readTomlAgentsMaxThreads,
  updateTomlAgentsMaxThreads,
} from '../codex-bridge.service';

describe('Codex model catalog', () => {
  it.each(['hide', 'hidden'])('recognises the CLI visibility value %s', (visibility) => {
    expect(normaliseDebugModel({ slug: 'internal', visibility })?.hidden).toBe(true);
  });

  it('keeps Persistent distinct from Medium and ignores duplicate or unknown levels', () => {
    const levels = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'];
    expect(
      normaliseDebugModel({
        slug: 'gpt-6.3-astra',
        default_reasoning_level: 'persistent',
        supported_reasoning_levels: [...levels, 'future', 'medium'].map((effort) => ({ effort })),
      }),
    ).toMatchObject({
      supportedReasoningEfforts: levels,
      defaultReasoningEffort: 'persistent',
    });
  });

  it('uses a supported default even if the CLI default is unknown', () => {
    expect(
      normaliseDebugModel({
        slug: 'custom',
        default_reasoning_level: 'future',
        supported_reasoning_levels: [{ effort: 'high' }, {}, null],
      }),
    ).toMatchObject({ supportedReasoningEfforts: ['high'], defaultReasoningEffort: 'high' });
  });
});

describe('Codex agent configuration', () => {
  it('reads max_threads only from the agents section', () => {
    const config =
      'max_threads = 99\n\n[agents]\nmax_threads = 8\n\n[features]\nmulti_agent = true\n';
    expect(readTomlAgentsMaxThreads(config)).toBe(8);
  });

  it('adds an agents section while preserving existing config', () => {
    const config = 'model = "gpt-5.6"\n';
    expect(updateTomlAgentsMaxThreads(config, 6)).toBe(
      'model = "gpt-5.6"\n\n[agents]\nmax_threads = 6\n',
    );
  });

  it('updates max_threads without changing the rest of the section', () => {
    const config =
      '[agents]\nmax_threads = 4 # keep this comment\nmax_depth = 2\n\n[features]\nmulti_agent = true\n';
    const updated = updateTomlAgentsMaxThreads(config, 12);
    expect(updated).toContain('max_threads = 12 # keep this comment');
    expect(updated).toContain('max_depth = 2');
    expect(updated).toContain('[features]\nmulti_agent = true');
  });

  it('rejects values outside the supported range', () => {
    expect(() => updateTomlAgentsMaxThreads('', 0)).toThrow('between 1 and 64');
    expect(() => updateTomlAgentsMaxThreads('', 65)).toThrow('between 1 and 64');
    expect(() => updateTomlAgentsMaxThreads('', 1.5)).toThrow('between 1 and 64');
  });
});
