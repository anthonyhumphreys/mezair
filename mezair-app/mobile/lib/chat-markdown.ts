type MarkdownBlock =
  | { kind: 'paragraph' | 'heading' | 'quote' | 'rule'; content: string }
  | { kind: 'list'; marker: string; content: string }
  | { kind: 'code'; language: string; content: string }
  | { kind: 'table'; headers: string[]; rows: string[][] };

function tableCells(line: string) {
  if (!line.includes('|')) return [];
  const cells = line.trim().split(/(\\\||`[^`]*`|\|)/);
  const result = [''];
  for (const part of cells) {
    if (part === '|') result.push('');
    else result[result.length - 1] += part === '\\|' ? '|' : part;
  }
  if (result.length === 1) return [];
  if (!result[0]) result.shift();
  if (!result.at(-1)) result.pop();
  return result.map((cell) => cell.trim());
}

export function parseMarkdownBlocks(content: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = content.split(/\r?\n/);
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', content: paragraph.join('\n') });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      flush();
      const start = ++i;
      while (i < lines.length && !lines[i].startsWith('```')) i++;
      blocks.push({
        kind: 'code',
        language: line.slice(3).trim(),
        content: lines.slice(start, i).join('\n'),
      });
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote = [line];
      while (/^\s*>/.test(lines[i + 1] ?? '')) quote.push(lines[++i]);
      blocks.push({
        kind: 'quote',
        content: quote.map((part) => part.replace(/^\s*> ?/, '')).join('\n'),
      });
      continue;
    }
    const headers = tableCells(line);
    const divider = headers.length ? tableCells(lines[i + 1] ?? '') : [];
    if (
      headers.length &&
      headers.length === divider.length &&
      divider.every((cell) => /^:?-{3,}:?$/.test(cell))
    ) {
      flush();
      i++;
      const rows: string[][] = [];
      while (i + 1 < lines.length) {
        const row = tableCells(lines[i + 1]);
        if (!row.length || row.length > headers.length) break;
        rows.push(headers.map((_, column) => row[column] ?? ''));
        i++;
      }
      blocks.push({ kind: 'table', headers, rows });
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.+)/);
    const list = line.match(/^\s*([-*+]|\d+[.)])\s+(.+)/);
    const rule = /^(-{3,}|\*{3,}|_{3,})$/.test(line.trim());
    if (heading || list || rule || !line.trim()) {
      flush();
      if (heading) blocks.push({ kind: 'heading', content: heading[1] });
      if (list) {
        const task = list[2].match(/^\[([ xX])\]\s+(.+)/);
        blocks.push({
          kind: 'list',
          marker: task ? (task[1] === ' ' ? '☐' : '☑') : list[1].length === 1 ? '•' : list[1],
          content: task ? task[2] : list[2],
        });
      }
      if (rule) blocks.push({ kind: 'rule', content: '' });
    } else paragraph.push(line);
  }
  flush();
  return blocks;
}
