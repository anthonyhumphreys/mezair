import type { Root, RootContent } from 'mdast';
import {
  hasFilePathControls,
  isAbsoluteEditorPath,
  parseEditorFileLocation,
} from '../../../shared/editor-file-link';
import { markdownLink, parseWebLink } from '../../../shared/markdown-link';
import { parseChatMarkdown } from './streaming-markdown';

const CITATION = /(?<!:):{1,3}codex-file-citation(?:\[codex-file-citation\])?\{/g;
const BARE_FILE_REFERENCE =
  /(^|[\s([{"'`])((?:(?:\.{1,2}|~)?\/|[A-Za-z]:[\\/]|[A-Za-z0-9_.-]+\/)[^\s<>()\]{}'"`]+?)([),.;:!?]?)(?=$|\s|[\])}"'])/g;
const LITERAL_ATTRIBUTE =
  /[ \t]*([\w-]+)[ \t]*=[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s{}"']+))/y;
const ESCAPED_ATTRIBUTE =
  /[ \t]*([\w-]+)[ \t]*=[ \t]*(?:"((?:[^"\\\r\n]|\\[^\r\n])*)"|'((?:[^'\\\r\n]|\\[^\r\n])*)'|([^\s{}"']+))/y;
const END_ATTRIBUTES = /[ \t]*}/y;

/** Apply replacements to Markdown prose using CommonMark source offsets. */
export function prepareChatMarkdown(source: string, tree?: Root): string {
  if (!/[/\\]|codex-file-citation/.test(source)) return source;

  let end = 0;
  let literalUntil = 0;
  const output: string[] = [];
  const appendReplacement = (start: number, nextEnd: number, replacement: string) => {
    output.push(source.slice(end, start), replacement);
    end = nextEnd;
  };

  const linkify = (start: number, stop: number) => {
    const from = Math.max(start, end, literalUntil);
    for (const match of source.slice(from, stop).matchAll(BARE_FILE_REFERENCE)) {
      const [, prefix, rawPath] = match;
      const offset = from + match.index + prefix.length;
      if (isEscaped(source, offset)) continue;
      if (!parseEditorFileLocation(rawPath)) continue;
      appendReplacement(offset, offset + rawPath.length, markdownLink(rawPath, rawPath));
    }
  };

  // A directive begins in a text node but its attributes may contain Markdown
  // punctuation, so parse its entire source span before linking bare paths.
  for (const [start, stop] of proseRanges(tree ?? parseChatMarkdown(source))) {
    const from = Math.max(start, end, literalUntil);
    if (from >= stop) continue;
    let cursor = from;
    for (const match of source.slice(from, stop).matchAll(CITATION)) {
      const offset = from + match.index;
      if (offset < end || offset < literalUntil) continue;
      const attributeStart = offset + match[0].length;
      // Bound each attempt on malformed or truncated provider output.
      const suffix = source.slice(attributeStart, attributeStart + 8192);
      const parsed =
        parseAttributes(suffix, LITERAL_ATTRIBUTE) ?? parseAttributes(suffix, ESCAPED_ATTRIBUTE);
      linkify(cursor, offset);
      const link = parsed && !isEscaped(source, offset) ? citationLink(parsed.attributes) : null;
      if (parsed && link) {
        appendReplacement(offset, attributeStart + parsed.length, link);
        cursor = end;
      } else {
        const lineEnd = suffix.search(/[\r\n]/);
        literalUntil = attributeStart + (parsed?.length ?? (lineEnd < 0 ? suffix.length : lineEnd));
        cursor = literalUntil;
      }
    }
    linkify(cursor, stop);
  }
  return end ? output.join('') + source.slice(end) : source;
}

function* proseRanges(node: Root | RootContent): Generator<[number, number]> {
  switch (node.type) {
    case 'text': {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) yield [start, end];
      break;
    }
    case 'link':
    case 'linkReference':
      break;
    default:
      if ('children' in node) for (const child of node.children) yield* proseRanges(child);
  }
}

function isEscaped(source: string, offset: number): boolean {
  let start = offset;
  while (source[start - 1] === '\\') start--;
  return (offset - start) % 2 === 1;
}

function parseAttributes(source: string, attribute: RegExp) {
  const attributes = new Map<string, string>();
  let offset = 0;
  while (offset < source.length) {
    END_ATTRIBUTES.lastIndex = offset;
    if (END_ATTRIBUTES.test(source)) return { attributes, length: END_ATTRIBUTES.lastIndex };

    attribute.lastIndex = offset;
    const match = attribute.exec(source);
    if (!match || attributes.has(match[1])) return null;
    const value = match[2] ?? match[3] ?? match[4];
    const delimiter = match[2] !== undefined ? '"' : "'";
    attributes.set(
      match[1],
      attribute === ESCAPED_ATTRIBUTE && match[4] === undefined
        ? value.replace(/\\([\\"'])/g, (escaped, character) =>
            character === delimiter || character === '\\' ? character : escaped,
          )
        : value,
    );
    offset = attribute.lastIndex;
  }
  return null;
}

function citationLink(attributes: Map<string, string>): string | null {
  const path = attributes.get('path');
  if (!path?.trim() || !path.isWellFormed() || hasFilePathControls(path)) return null;

  const web = parseWebLink(path);
  if (web) return markdownLink(web.hostname, web.href);

  const localUri = /^file:\/\//i.test(path);
  if (localUri && !parseEditorFileLocation(path, { requireFileSignal: false })) return null;
  if (
    !localUri &&
    (/^[\\/]{2}/.test(path) || (/^[a-z][a-z\d+.-]*:/i.test(path) && !isAbsoluteEditorPath(path)))
  ) {
    return null;
  }

  const label = path.split(/[\\/]/).pop() || path;
  const line = attributes.get('line_range_start');
  const query = line && /^[1-9]\d*$/.test(line) ? `?line=${line}` : '';
  if (localUri) return markdownLink(label, `${path}${query && !/[?#]/.test(path) ? query : ''}`);

  const windowsAbsolute = !path.startsWith('/') && isAbsoluteEditorPath(path);
  const normalized = windowsAbsolute ? path.replace(/\\/g, '/') : path;
  const encoded = normalized.split('/').map(encodeURIComponent).join('/');
  const destination = normalized.startsWith('/')
    ? `file://${encoded}`
    : windowsAbsolute
      ? `file:///${encoded.replace(/^([a-z])%3A/i, '$1:')}`
      : `./${encoded}`;
  return markdownLink(label, destination + query);
}
