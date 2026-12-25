import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import {pdfLinkedPage} from './remote-file-links.js';
import {textPreviewKind} from './uw-documents.js';

export type ArtifactKind = 'pdf' | 'docx' | 'pptx' | 'xlsx' | 'image' | 'file';
export interface ArtifactReference { path: string; name: string; kind: ArtifactKind; syntax: 'citation' | 'markdown' | 'bare'; page?: number }
type Span = { start: number; end: number };
type Found = ArtifactReference & Span & {explicitOutput?:boolean};
const editorLocation=/(\.[a-z0-9]{1,16})(?::[1-9]\d*(?::[1-9]\d*)?|#L[1-9]\d*(?:-L[1-9]\d*)?)$/i;
const maximumPathLength = 4096;
const blank = (text: string) => text.replace(/[^\r\n]/g, ' ');
// Encode each path segment so Markdown cannot reinterpret percent signs or entities.
const artifactDestination=(path:string,page?:number)=>path.split('/').map(segment=>encodeURIComponent(segment)).join('/')+(page?'#page='+page:'');

/** Pure shared parsing; resolving relative paths and opening files remains server-only. */
export function localArtifactReference(value: string, syntax: ArtifactReference['syntax'] = 'markdown', includeFiles = false): ArtifactReference | undefined {
  let path = value.trim().replace(/\\([()<> \[\]])/g, '$1');
  if (!path || path.length > maximumPathLength || /[\u0000-\u001f\u007f]/u.test(path)) return;
  const pdfFragment=/\.pdf#([^#]*)$/i.exec(path);
  const page=pdfFragment?pdfLinkedPage(path):undefined;
  if(pdfFragment)path=path.slice(0,pdfFragment.index+4);
  // A raw editor location is not part of the filename. Strip it before decoding
  // so an explicitly encoded colon/hash still names the literal file.
  path = path.replace(editorLocation, '$1');
  try {
    if (/^file:/i.test(path)) {
      const url = new URL(path);
      if (url.hostname || url.search || url.hash) return;
      path = decodeURIComponent(url.pathname);
    } else {
      if (/^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('//')) return;
      path = decodeURIComponent(path);
    }
  } catch { return; }
  if (path.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(path) || /^[?#]/.test(path)
    || path.endsWith('/') || /^(?:\.|\.\.)$/.test(path) || /^\/api(?:\/|$)/.test(path)
    || /[\u0000-\u001f\u007f<>]/u.test(path)) return;
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  const kind = extension === 'pdf' || extension === 'docx' || extension === 'pptx' || extension === 'xlsx' ? extension
    : extension && /^(?:png|jpe?g|webp|gif|hei[cf]|avif|bmp|tiff?)$/.test(extension) ? 'image' : 'file';
  return { path, name: path.split('/').at(-1)!, kind, syntax, ...(page?{page}:{}) };
}

function withoutFences(text: string): string {
  let result = '', offset = 0, fence: { character: string; length: number } | undefined;
  for (const line of text.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!line[0]) break;
    const content = line[0].replace(/\r?\n$/, '').replace(/^(?: {0,3}> ?)+/, '');
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(content);
    const inside = !!fence;
    if (marker) {
      if (!fence) fence = { character: marker[1][0], length: marker[1].length };
      else if (marker[1][0] === fence.character && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
    }
    result += inside || fence || marker || /^(?: {4}|\t)/.test(content) ? blank(line[0]) : line[0];
    offset += line[0].length;
  }
  return result + text.slice(offset);
}

function inlineCode(text: string): Span[] {
  const spans: Span[] = [];
  const ticks = /`+/g;
  for (let match; (match = ticks.exec(text));) {
    const width = match[0].length, start = match.index;
    let end: RegExpExecArray | null;
    while ((end = ticks.exec(text))) {
      if (end[0].length !== width) continue;
      spans.push({ start, end: end.index + width });
      break;
    }
    if (!end) break;
  }
  return spans;
}

function mask(text: string, spans: Span[]): string {
  let result = '', offset = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start < offset) continue;
    result += text.slice(offset, span.start) + blank(text.slice(span.start, span.end)); offset = span.end;
  }
  return result + text.slice(offset);
}

function citations(text: string, includeFiles = false) {
  const output: Array<Span & { reference?: ArtifactReference;explicitOutput:boolean }> = [];
  const token = /:codex-file-citation\{/g;
  for (let match; (match = token.exec(text));) {
    const start = match.index, attrs = new Map<string, string>();
    let cursor = token.lastIndex, valid = true, closed = false;
    while (cursor < text.length && cursor - start < maximumPathLength + 256) {
      const whitespace = /^\s*/.exec(text.slice(cursor))![0].length; cursor += whitespace;
      if (text[cursor] === '}') { cursor++; closed = true; break; }
      const attribute = /^([a-zA-Z]+)\s*=\s*(["'])((?:\\.|(?!\2)[^\\])*)\2/.exec(text.slice(cursor));
      if (!attribute) { valid = false; break; }
      if (attrs.has(attribute[1])) valid = false;
      attrs.set(attribute[1], attribute[3].replace(/\\(["'\\])/g, '$1'));
      cursor += attribute[0].length;
    }
    // Mask even invalid/incomplete directives so a path inside one cannot be
    // mistaken for an independent bare-path output.
    if (!closed) cursor = Math.max(cursor, text.indexOf('\n', start) < 0 ? text.length : text.indexOf('\n', start));
    const reference = valid && closed && (!attrs.has('purpose') || attrs.get('purpose') === 'output')
      ? localArtifactReference(attrs.get('path') ?? '', 'citation', includeFiles) : undefined;
    output.push({ start, end: cursor, reference,explicitOutput:attrs.get('purpose')==='output' });
    token.lastIndex = cursor;
  }
  return output;
}

export function normalizeArtifactCitations(text: string): string {
  const nonFenced = withoutFences(text), protectedText = mask(nonFenced, inlineCode(nonFenced));
  let result = '', offset = 0;
  for (const citation of citations(protectedText)) {
    if (!citation.reference) continue;
    const { name, path, page } = citation.reference;
    result += text.slice(offset, citation.start) + `[${name.replace(/[\\\[\]]/g, '\\$&')}](<${artifactDestination(path,page)}>)`;
    offset = citation.end;
  }
  return result + text.slice(offset);
}

// Bare paths need a known reader. Explicit links also allow opaque downloads.
// Legacy Office and Notability files do not use the OOXML thumbnail worker.
function hasFileReader(reference:ArtifactReference):boolean {
  return reference.kind!=='file'||!!textPreviewKind(reference.name)||/\.(?:doc|ppt|note|ntb)$/i.test(reference.name);
}

function findArtifactReferences(text: string, includeFiles = true, classifyOutputs=false): Found[] {
  let remaining = withoutFences(text);
  const found: Found[] = [], code = inlineCode(remaining);
  for (const span of code) {
    const reference = localArtifactReference(remaining.slice(span.start, span.end).replace(/^`+|`+$/g, ''), 'bare', includeFiles);
    if (reference && /^(?:\/|\.\.?\/)/.test(reference.path)) found.push({ ...reference, ...span });
  }
  remaining = mask(remaining, code);
  const directives = citations(remaining, includeFiles);
  for (const span of directives) if (span.reference) found.push({ ...span.reference, start: span.start, end: span.end, ...(classifyOutputs&&span.explicitOutput?{explicitOutput:true}:{}) });
  remaining = mask(remaining, directives);
  // Existing readers tolerate lone destinations. Delivery requires an actual
  // link or image label, and editor line anchors are source navigation.
  const labels=new Set<number>();
  if(classifyOutputs)for(const match of remaining.matchAll(/(?<!\\)\[(?:\\.|[^\[\]\\\r\n])*\]\(/gu))labels.add(match.index+match[0].length-2);
  const destinations: Span[] = [];
  let cursor = 0;
  while ((cursor = remaining.indexOf('](', cursor)) !== -1) {
    const start = cursor + 2;
    let end = start, destination: string | undefined;
    if (remaining[start] === '<') {
      const close = remaining.indexOf('>', start + 1);
      if (close >= 0 && close - start <= maximumPathLength && remaining[close + 1] === ')') {
        destination = remaining.slice(start + 1, close); end = close + 1;
      }
    } else {
      let depth = 1;
      for (; end < remaining.length && end - start < maximumPathLength; end++) {
        if (remaining[end] === '\\') { end++; continue; }
        if (remaining[end] === '(') depth++;
        if (remaining[end] === ')' && --depth === 0) break;
      }
      if (remaining[end] === ')') destination = remaining.slice(start, end);
    }
    if (destination !== undefined) {
      const reference = localArtifactReference(destination, 'markdown', includeFiles);
      if (reference) found.push({ ...reference, start: cursor, end: end + 1, ...(labels.has(cursor)&&!editorLocation.test(destination.trim())?{explicitOutput:true}:{}) });
      destinations.push({ start: cursor, end: end + 1 });
      cursor = end + 1;
    } else cursor = start;
  }
  remaining = mask(remaining, destinations);
  for (const match of remaining.matchAll(/(?:^|[\s（(：:])((?:file:\/\/\/|\/|\.\.?\/)[^\s<>`"'，。；]+?\.[a-z\d]{1,16})(?=$|[\s)）,，。；:：])/gim)) {
    if(match[0].startsWith(':')&&/[a-z\d.+-]/i.test(remaining[match.index-1]??''))continue;
    const reference = localArtifactReference(match[1], 'bare');
    if (reference&&hasFileReader(reference)) found.push({ ...reference, start: match.index + match[0].length - match[1].length, end: match.index + match[0].length });
  }
  return found.sort((a, b) => a.start - b.start);
}

export function extractArtifactReferences(text:string, includeFiles=true):ArtifactReference[] {
  return findArtifactReferences(text,includeFiles).map(({start:_start,end:_end,...reference})=>reference);
}
export function extractLibraryReferences(text:string):Array<ArtifactReference & {explicitOutput?:boolean}> {
  return findArtifactReferences(text,true,true).map(({start:_start,end:_end,...reference})=>reference);
}
// Both the conversation and its host inspect the same bounded part of a reply.
export function documentPreviewReferences(text:string):ArtifactReference[] {
  const visible=text.slice(0,131072);
  if(!/\.(?:pdf|docx|pptx|xlsx)\b|%[0-9a-f]{2}/i.test(visible))return [];
  return extractArtifactReferences(visible).filter(ref=>ref.kind!=='image'&&ref.kind!=='file');
}
const linkParser=unified().use(remarkParse).use(remarkGfm).use(remarkMath);
/** Never promote prose, code, HTML, or a bare filename into an automatic image read. */
export function markdownImageDestinations(text:string,linksOnly=false){
  const embedded=new Set<string>();
  const links=new Map<string,string>();
  function visit(node:PositionedNode&{url?:string}){
    if(links.size>=16||node.type==='table'||node.type==='paragraph'&&node.children?.some(child=>child.type==='html'))return;
    if((node.type==='link'||node.type==='image')&&node.url){
      if(/^file:/i.test(node.url)&&!/^file:\/\/\//i.test(node.url))return;
      const ref=localArtifactReference(node.url);
      if(ref?.kind==='image'){
        if(linksOnly&&node.type==='image')embedded.add(ref.path);
        else links.set(ref.path,node.url);
      }
      return;
    }
    node.children?.forEach(visit);
  }
  visit(linkParser.parse(text));
  // Images already embedded in the Markdown keep their original position.
  for(const path of embedded)links.delete(path);
  return links;
}
const protectedLinkTypes=new Set(['link','linkReference','image','imageReference','definition','code','html','math','inlineMath']);
type PositionedNode={type:string;position?:{start:{offset?:number};end:{offset?:number}};children?:PositionedNode[]};
/** Protect complete Markdown constructs, including link labels and reference definitions. */
function withoutExistingLinks(text:string):string {
  const spans:Span[]=[];
  function collect(node:PositionedNode){
    if(protectedLinkTypes.has(node.type)||node.type==='paragraph'&&node.children?.some(child=>child.type==='html')){
      const start=node.position?.start.offset,end=node.position?.end.offset;
      if(start!==undefined&&end!==undefined)spans.push({start,end});
    }else node.children?.forEach(collect);
  }
  collect(linkParser.parse(text));
  return mask(text,spans);
}
/** Native output paths use the same in-place link renderer, outside fenced examples. */
export function normalizeArtifactLinks(text:string):string {
  const normalized=normalizeArtifactCitations(text);
  let result='',offset=0;
  for(const reference of findArtifactReferences(withoutExistingLinks(normalized))){
    if(reference.start<offset)continue;
    // CommonMark leaves unescaped spaces in local destinations as plain text.
    // Existing links and examples have already been masked above.
    if(reference.syntax==='markdown'&&hasFileReader(reference)&&/^(?:\/|\.\.?\/)/.test(reference.path)&&/ /.test(reference.path)){
      result+=normalized.slice(offset,reference.start)+'](<'+artifactDestination(reference.path,reference.page)+'>)';
      offset=reference.end;
      continue;
    }
    if(reference.syntax!=='bare')continue;
    // An extensionless code path can describe a directory. Keep its full text;
    // explicit links and output citations still support extensionless files.
    if(!/^.+\.[^./]+$/.test(reference.name))continue;
    result+=normalized.slice(offset,reference.start)+`[${reference.name.replace(/[\\\[\]]/g,'\\$&')}](<${artifactDestination(reference.path,reference.page)}>)`;
    offset=reference.end;
  }
  return result+normalized.slice(offset);
}
