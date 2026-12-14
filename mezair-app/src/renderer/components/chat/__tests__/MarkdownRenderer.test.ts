import { createMarkdownCache, MarkdownCacheContext } from '../markdown-cache';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { prepareChatMarkdown } from '../chat-markdown';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { MessageStreamingContext } from '../surface-fences';

vi.mock('../../../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ activeWorkspace: { id: 'test-workspace' } }),
}));

function renderMarkdown(content: string, streaming = false): string {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(
        MessageStreamingContext.Provider,
        { value: streaming },
        createElement(MarkdownRenderer, { content }),
      ),
    ),
  );
}

describe('chat Markdown links', () => {
  it('converts bare source paths into markdown links', () => {
    expect(renderMarkdown('See src/renderer/App.tsx:31 for the route.')).toContain(
      'title="src/renderer/App.tsx#L31"',
    );
  });

  it('keeps punctuation outside the generated link', () => {
    expect(renderMarkdown('Open src/main/index.ts, then retry.')).toContain(
      'index.ts</button>, then retry.',
    );
  });

  it('does not linkify fenced or inline code', () => {
    const content = [
      'Run `cat src/main/index.ts`.',
      '',
      '```ts',
      'import "./src/renderer/App.tsx";',
      '```',
    ].join('\n');

    expect(prepareChatMarkdown(content)).toBe(content);
  });

  it('does not rewrite existing markdown links', () => {
    const content = 'Use [src/renderer/App.tsx](<src/renderer/My App.tsx:31>) first.';
    expect(prepareChatMarkdown(content)).toBe(content);
  });

  it('ignores ordinary slash text without a file signal', () => {
    expect(prepareChatMarkdown('This is product/design language, not a file.')).toBe(
      'This is product/design language, not a file.',
    );
  });

  it('renders a Codex output citation in both streaming and saved replies', () => {
    const content =
      'Output ready.\n\n:codex-file-citation{path="/tmp/fri-4-12.pptx" purpose="output"}';
    for (const streaming of [true, false]) {
      const markup = renderMarkdown(content, streaming);
      expect(markup).toContain('title="/tmp/fri-4-12.pptx"');
      expect(markup).toContain('fri-4-12.pptx</button>');
      expect(markup).not.toContain('codex-file-citation');
    }
  });

  it('keeps partial citations inert until their attributes finish streaming', () => {
    const content = 'Output ready: :codex-file-citation{path="/tmp/fri-4-12.pptx"';
    expect(renderMarkdown(content, true)).not.toContain('<button');
    expect(renderMarkdown(`${content} purpose="output"}`, true)).toContain('<button');
  });

  it('renders legacy locators and preserves literal punctuation in cited filenames', () => {
    const content =
      'See :codex-file-citation[codex-file-citation]{line_range_start=12 line_range_end=16 path="src/a [b] *draft* # %20?.ts" purpose=source}.';
    const markup = renderMarkdown(content);
    expect(markup).toContain('title="./src/a [b] *draft* # %20?.ts#L12"');
    expect(markup).toContain('a [b] *draft* # %20?.ts:12</button>.');
    expect(markup).not.toContain('codex-file-citation');
  });

  it('renders standard file URLs and Windows links as editor controls', () => {
    const markup = renderMarkdown(
      String.raw`[File](<file:///tmp/Local%20report.txt#L8>) and [App](<C:\repo\app.ts:12>)`,
    );
    expect(markup).toContain('title="/tmp/Local report.txt#L8"');
    expect(markup).toContain('title="C:\\repo\\app.ts#L12"');
    expect(markup).not.toContain('href="file:');
  });

  it('keeps code, escaped markers, link labels and reference definitions literal', () => {
    const citation = ':codex-file-citation{path="/tmp/report.txt"}';
    const content = [
      `\`\` ${citation} \`\``,
      `~~~markdown\n${citation}\n~~~`,
      `    ${citation}`,
      `\\${citation}`,
      `[${citation}](https://example.test)`,
      `[src/demo.ts]: https://example.test`,
      `[src/demo.ts][]`,
    ].join('\n\n');
    expect(prepareChatMarkdown(content)).toBe(content);
  });

  it('allows web citations and keeps privileged URI schemes inert', () => {
    const markup = renderMarkdown(
      'See :codex-file-citation{path="https://example.test/doc?a=1&b=2" purpose=source}. ' +
        '[bad](javascript:alert(1)) [remote](file://remote.test/tmp/secret.txt)',
    );
    expect(markup).toContain('href="https://example.test/doc?a=1&amp;b=2"');
    expect(markup).not.toContain('href="javascript:');
    expect(markup).not.toContain('href="file:');
    expect(markup).not.toContain('<button');
  });

  it('keeps an unfinished streamed fence visible as code', () => {
    const markup = renderToStaticMarkup(
      createElement(MarkdownRenderer, { content: 'Answer so far:\n\n```ts\nconst answer = 42;' }),
    );

    expect(markup).toContain('data-line-number-gutter="true"');
    expect(markup).toContain('const answer = 42;');
  });

  it('keeps Mermaid source available while an incomplete diagram is rendering', () => {
    const markup = renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        content: '```mermaid\ngraph TD\n  A -->',
      }),
    );

    expect(markup).toContain('Rendering diagram');
    expect(markup).toContain('Show Mermaid source');
    expect(markup).toContain('A --&gt;');
  });

  it('reserves a stable image frame and exposes loading state', () => {
    const markup = renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        content: '![Build output](https://example.test/build.png)',
      }),
    );

    expect(markup).toContain('aspect-video');
    expect(markup).toContain('Loading image');
    expect(markup).toContain('loading="lazy"');
  });

  it('does not request an image while its markdown destination is unfinished', () => {
    const markup = renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        content: '![Build output](https://example.test/build.png',
      }),
    );

    expect(markup).not.toContain('<img');
    expect(markup).not.toContain('Loading image');
  });
});

it('retains GFM, file links and URL filtering when remounting a cached reply', () => {
  const cache = createMarkdownCache();
  const content = [
    '- [x] ~~done~~ src/main.ts:17',
    '',
    'a | b',
    '--|--',
    '1 | 2',
    '',
    '[bad](javascript:alert(1))',
  ].join('\n');
  const render = () =>
    renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(
          MarkdownCacheContext.Provider,
          { value: cache },
          createElement(MarkdownRenderer, { content }),
        ),
      ),
    );
  const first = render();
  expect(render()).toBe(first);
  expect(first).toContain('<del>done</del>');
  expect(first).toContain('type="checkbox"');
  expect(first).toContain('<table');
  expect(first).toContain('title="src/main.ts#L17"');
  expect(first).not.toContain('href="javascript:');
});
