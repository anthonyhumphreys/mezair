import type { Root, RootContent } from 'mdast';

type Marks = {
  bold?: boolean;
  italic?: boolean;
  deleted?: boolean;
  code?: boolean;
  url?: string;
};

// Flatten nested emphasis into native text spans so link presses and selection
// work inside headings, lists and table cells as well as ordinary paragraphs.
export function inlineRuns(tree: Root, source: string) {
  const runs: (Marks & { text: string })[] = [];
  // The native block renderer already owns layout. Keep literal fragments such
  // as standalone reference definitions instead of losing their destinations.
  if (tree.children.length !== 1 || tree.children[0].type !== 'paragraph') {
    runs.push({ text: source });
    return runs;
  }
  function visit(node: RootContent, marks: Marks) {
    switch (node.type) {
      case 'strong':
        marks = { ...marks, bold: true };
        break;
      case 'emphasis':
        marks = { ...marks, italic: true };
        break;
      case 'delete':
        marks = { ...marks, deleted: true };
        break;
      case 'link':
        marks = { ...marks, url: node.url };
        break;
      case 'image':
        runs.push({ ...marks, text: node.alt || 'Image', url: node.url });
        return;
      case 'break':
        runs.push({ ...marks, text: '\n' });
        return;
      case 'inlineCode':
        marks = { ...marks, code: true };
        break;
    }
    if ('value' in node) runs.push({ ...marks, text: node.value });
    if ('children' in node) node.children.forEach((child) => visit(child, marks));
  }
  visit(tree.children[0], {});
  return runs;
}
