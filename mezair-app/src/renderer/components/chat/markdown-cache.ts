import { createContext } from 'react';
import type { Root } from 'mdast';
import { prepareChatMarkdown } from './chat-markdown';
import { parseChatMarkdown } from './streaming-markdown';

export function parseMarkdownBlock(source: string, tree = parseChatMarkdown(source)) {
  const content = prepareChatMarkdown(source, tree);
  return { content, tree: content === source ? tree : parseChatMarkdown(content) };
}

// Keep only syntax, never elements, handlers or view state. Bound both small
// messages and large histories, and release everything on transcript unmount.
export function createMarkdownCache() {
  const entries = new Map<string, ReturnType<typeof parseMarkdownBlock>>();
  const maxChars = 128 * 1024;
  let chars = 0;
  return (source: string, tree?: Root) => {
    const hit = entries.get(source);
    if (hit) {
      entries.delete(source);
      entries.set(source, hit);
      return hit;
    }
    const block = parseMarkdownBlock(source, tree);
    if (source.length > maxChars) return block;
    entries.set(source, block);
    chars += source.length;
    while (entries.size > 128 || chars > maxChars) {
      const oldest = entries.keys().next().value!;
      entries.delete(oldest);
      chars -= oldest.length;
    }
    return block;
  };
}

export const MarkdownCacheContext = createContext<ReturnType<typeof createMarkdownCache> | null>(
  null,
);
