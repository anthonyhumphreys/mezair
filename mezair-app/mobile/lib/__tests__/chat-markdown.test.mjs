import assert from 'node:assert/strict';
import test from 'node:test';
import { parseChatMarkdown } from '../../../src/shared/chat-markdown-parser.ts';
import { parseWebLink } from '../../../src/shared/markdown-link.ts';
import { inlineRuns } from '../chat-inline.ts';
import { parseMarkdownBlocks } from '../chat-markdown.ts';

test('renders comparison rows between rules and multi-paragraph quotes', () => {
  const blocks = parseMarkdownBlocks(
    '---\r\n## Features\r\n| Name | Cost |\n|:---|---:|\n| A \\| B | **Low** |\n| `x|y` | High |\nAfter\n> Today\n>\n> Tomorrow',
  );
  assert.deepEqual(blocks, [
    { kind: 'rule', content: '' },
    { kind: 'heading', content: 'Features' },
    {
      kind: 'table',
      headers: ['Name', 'Cost'],
      rows: [
        ['A | B', '**Low**'],
        ['`x|y`', 'High'],
      ],
    },
    { kind: 'paragraph', content: 'After' },
    { kind: 'quote', content: 'Today\n\nTomorrow' },
  ]);
});

test('keeps literal pipes and unfinished fenced code intact', () => {
  assert.deepEqual(parseMarkdownBlocks('one | two\n---|---|---\n```md\n> quote\n---'), [
    { kind: 'paragraph', content: 'one | two\n---|---|---' },
    { kind: 'code', language: 'md', content: '> quote\n---' },
  ]);
});

test('supports tables without edge pipes and numbered lists', () => {
  const blocks = parseMarkdownBlocks('A | B\n---|---\n1 | 2\n3. Next');
  assert.deepEqual(blocks[0].rows, [['1', '2']]);
  assert.equal(blocks[1].marker, '3.');
});

const spans = (text) => inlineRuns(parseChatMarkdown(text), text);

test('formats links inside bold replies and bullet items alongside inline code', () => {
  const [lead, item] = parseMarkdownBlocks(
    '**Merged and live at [mezair.dev](https://mezair.dev).**\n\n- [PR #145](https://github.com/anthonyhumphreys/mezair/pull/145) merged into `main`.',
  );
  assert.deepEqual(spans(lead.content)[1], {
    bold: true,
    text: 'mezair.dev',
    url: 'https://mezair.dev',
  });
  assert.equal(spans(item.content)[0].text, 'PR #145');
  assert.equal(spans(item.content)[0].url, 'https://github.com/anthonyhumphreys/mezair/pull/145');
  assert.deepEqual(spans(item.content)[2], { code: true, text: 'main' });
});

test('renders tasks, emphasis, strikethrough and links without auto-opening code or unsafe schemes', () => {
  const [done, todo] = parseMarkdownBlocks('- [x] ~~old~~\n- [ ] *next*');
  assert.equal(done.marker, '☑');
  assert.equal(todo.marker, '☐');
  assert.ok(spans(done.content)[0].deleted);
  assert.ok(spans(todo.content)[0].italic);
  assert.equal(spans('https://example.org/a_(b).')[0].url, 'https://example.org/a_(b)');
  assert.deepEqual(spans('`[x](https://example.org)`'), [
    { code: true, text: '[x](https://example.org)' },
  ]);
  for (const url of [
    'javascript:alert(1)',
    'file:///etc',
    'https://user@example.org',
    'mezair://open',
  ]) {
    assert.equal(parseWebLink(spans('[label](' + url + ')')[0].url), null);
  }
  assert.equal(spans('[ref]: https://example.org')[0].text, '[ref]: https://example.org');
});
