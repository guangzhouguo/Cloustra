import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const protectedTypes = new Set(['code', 'inlineCode', 'link', 'linkReference', 'image', 'imageReference', 'definition', 'html', 'math', 'inlineMath']);
const greek = 'alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|varkappa|lambda|mu|nu|xi|omicron|pi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega|Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega';
const shorthand = new RegExp(`([A-Za-z])([_^])[\\\\/](${greek})(?![A-Za-z0-9_\\\\/])`, 'g');
type PositionedNode = { type: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: PositionedNode[] };

function normalizeShorthand(text: string): string {
  return text.replace(shorthand, (match, letter: string, operator: string, name: string, offset: number) => {
    const before = text.slice(0, offset);
    const after = text.slice(offset + match.length);
    // Only standalone symbols: never rewrite paths, URLs, filenames or identifiers.
    if (/[A-Za-z0-9_\\/.$-]$/.test(before) || /^\.[A-Za-z0-9]/.test(after) || /(?:https?:\/\/|www\.)\S*$/.test(before)) return match;
    return `$${letter}${operator}{\\${name}}$`;
  });
}

function escaped(text: string, offset: number): boolean {
  let count = 0;
  while (offset > 0 && text[--offset] === '\\') count++;
  return count % 2 === 1;
}

function normalizeDisplay(source: string, start: number, end: number): string {
  const lineBefore = source.slice(source.lastIndexOf('\n', start - 1) + 1, start);
  const prefix = lineBefore.match(/^(?:[ \t]*(?:>[ \t]?|(?:[-+*]|\d+[.)])[ \t]+))*[ \t]*/)?.[0] ?? '';
  // Keep quote markers; replace list markers with their continuation indentation.
  const continuation = prefix.replace(/[-+*]|\d+[.)]/g, marker => ' '.repeat(marker.length));
  const lines = source.slice(start + 2, end).split('\n');
  if (continuation && lines.slice(1).some(line => !line.startsWith(continuation))) return source.slice(start, end + 2);
  const body = lines.map((line, index) => index ? line.slice(continuation.length) : line).join('\n').trim();
  const before = lineBefore === prefix ? '' : `\n${continuation}`;
  const after = source[end + 2] && source[end + 2] !== '\n' ? `\n${continuation}` : '';
  return `${before}$$\n${body.split('\n').map(line => continuation + line).join('\n')}\n${continuation}$$${after}`;
}

function normalizeSpan(source: string, spanStart = 0, spanEnd = source.length): string {
  const text = source.slice(spanStart, spanEnd);
  let result = '', cursor = 0;
  const openings = /\\[([]|\$/g;
  for (let opening = openings.exec(text); opening; opening = openings.exec(text)) {
    const start = opening.index;
    const isEscaped = escaped(text, start);
    // Complete dollar math was already protected by the parser. Leave unfinished math alone.
    if (opening[0] === '$') {
      if (isEscaped) continue;
      return result + normalizeShorthand(text.slice(cursor, start)) + text.slice(start);
    }
    const closing = opening[0] === '\\(' ? '\\)' : '\\]';
    let end = text.indexOf(closing, start + 2);
    while (end !== -1 && escaped(text, end) !== isEscaped) end = text.indexOf(closing, end + 2);
    result += normalizeShorthand(text.slice(cursor, start));
    // Streaming and deliberately escaped delimiters stay literal, including their bodies.
    if (end === -1) return result + text.slice(start);
    const body = text.slice(start + 2, end).trim();
    if (isEscaped || !body) result += text.slice(start, end + 2);
    else if (closing === '\\)') result += `$${body}$`;
    else result += normalizeDisplay(source, spanStart + start, spanStart + end);
    cursor = end + 2;
    openings.lastIndex = cursor;
  }
  return result + normalizeShorthand(text.slice(cursor));
}

/** Normalize prose only; source offsets keep protected Markdown byte-for-byte intact. */
export function normalizeMessageMath(text: string): string {
  if (!/\\[([]|[A-Za-z][_^][\\/]/.test(text)) return text;
  const ranges: [number, number][] = [];
  function collect(node: PositionedNode) {
    // Inline HTML may span multiple nodes; conservatively preserve its whole paragraph.
    if (protectedTypes.has(node.type) || node.type === 'paragraph' && node.children?.some(child => child.type === 'html')) {
      const start = node.position?.start.offset, end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) ranges.push([start, end]);
    } else node.children?.forEach(collect);
  }
  collect(parser.parse(text));
  let result = '', cursor = 0;
  for (const [start, end] of ranges) {
    result += normalizeSpan(text, cursor, start) + text.slice(start, end);
    cursor = end;
  }
  return result + normalizeSpan(text, cursor);
}
