import assert from 'node:assert/strict';
import test from 'node:test';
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
