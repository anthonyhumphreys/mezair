import { describe, expect, it } from 'vitest';
import { createMarkdownCache, parseMarkdownBlock } from '../markdown-cache';
import { createStreamingMarkdown, parseChatMarkdown } from '../streaming-markdown';

describe('chat Markdown parse reuse', () => {
  it('reuses only exact tails across block cuts, rewrites and document-wide references', () => {
    const split = createStreamingMarkdown();
    for (const text of [
      'First\n\nSecond',
      'First\n\nSecond\n\nThird',
      'First\n\nSecond\n\nThird grows',
      'Replacement with [link][id]\n\n[id]: https://example.org',
    ]) {
      const blocks = split(text);
      for (const block of blocks) {
        const result = parseMarkdownBlock(block.content, block.tree);
        expect(result.tree).toEqual(parseChatMarkdown(block.content));
        if (block.tree) expect(result.tree).toBe(block.tree);
      }
    }
    expect(split('New tail')[0].tree).toBeDefined();
  });

  it('reparses generated file links and caches only the exact source', () => {
    const cache = createMarkdownCache();
    const source = 'Open src/main.ts:17';
    const tree = parseChatMarkdown(source);
    const block = cache(source, tree);
    expect(block.content).not.toBe(source);
    expect(block.tree).not.toBe(tree);
    expect(block.tree).toEqual(parseChatMarkdown(block.content));
    expect(cache(source)).toBe(block);
    expect(cache(source + '0')).not.toBe(block);
    expect(createMarkdownCache()(source)).not.toBe(block);
  });

  it('evicts least recently used blocks and skips oversized messages', () => {
    const cache = createMarkdownCache();
    const first = cache('first');
    const second = cache('second');
    for (let i = 0; i < 126; i++) cache(String(i));
    expect(cache('first')).toBe(first);
    cache('another');
    expect(cache('first')).toBe(first);
    expect(cache('second')).not.toBe(second);
    const large = 'a'.repeat(128 * 1024 + 1);
    expect(cache(large)).not.toBe(cache(large));
    expect(cache('first')).toBe(first);
  });
});
