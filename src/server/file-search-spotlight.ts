import {createHmac, randomBytes} from 'node:crypto';
import {constants, type Stats} from 'node:fs';
import {lstat, open, realpath} from 'node:fs/promises';
import {basename, extname, isAbsolute, join, relative, sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {SaxesParser} from 'saxes';
import {createBuiltinIndex} from './file-search-builtin-index.js';
import {defaultSearchFolders,dispatchSearchAction,isContentSearchFolder,supportedSearchHost} from './file-search-host.js';
import {fileSearchFsFlags,safeSearchPathSyntax,sameSearchPath,unsafeSearchFileName,withinSearchRoot} from './file-search-fs-safety.js';
import {scanPortablePdf,type PdfProbe} from './file-search-pdf.js';
import {signatureAppearance} from './file-search-signature-appearance.js';
import {embeddedSignatureByteLimit, inspectEmbeddedSignature} from './file-search-embedded.js';
import {managedFileType} from '../shared/file-manager.js';
import type {EmbeddedSearchDiagnostics, ImageSearchDiagnostics, FileSearchQualifierVerification, FileSearchRound, FileSearchVerification, SearchDetail, SearchHit, SearchSourceState, SignatureLanguage} from '../shared/unified-search.js';
import {fileQualifierPattern, fileSearchQualifier, greekNames, greekLetters, imageSearchPersonMatch, signatureImageEvidence, signatureLabelLanguages, signatureLanguageRetryTerms, signaturePurpose, signaturePersonAliases, matchedSignatureAlias} from './file-search-ranking.js';
export {fileSearchQualifier} from './file-search-ranking.js';

type FileAction = '/usr/bin/stat'|'/usr/bin/open';
type IndexOperation = 'find'|'metadata';
type LegacyCommand = '/usr/bin/mdfind'|'/usr/bin/mdls'|FileAction;
type IndexGap = 'scan'|'content'|'limit';
interface Stream {path(value: string): void; truncated(): void; partial?(reason: IndexGap): void}
type Run<Operation = IndexOperation> = (operation: Operation, args: string[], signal: AbortSignal, stream?: Stream) => Promise<string>;
interface Options {roots?: string[]; platform?: NodeJS.Platform; run?: Run<LegacyCommand>; timeoutMs?: number;
  indexOptions?: Omit<NonNullable<Parameters<typeof createBuiltinIndex>[0]>, 'roots'>}
interface Entry {root: string; path: string; identity: string; ctimeMs: number}
interface Candidate {
  root: string; path: string; content: Map<string, string[]>; quality: number; position: number;
  priorityPhrase?: string;
  file?: {entry: Entry; stat: Stats; openable: boolean; title: string}; examined?: number;
}
export interface SpotlightSearchResult {
  hits: SearchHit[]; state: SearchSourceState; reason?: string;
  diagnostics?: FileSearchRound['spotlight_diagnostics'];
  imageDiagnostics?: ImageSearchDiagnostics;
}
interface SpotlightIntent {
  imageSearch?: {person: string; phase: 'person'|'widen'};
  preferDocuments?: boolean;
  verifyPhrases?: boolean;
  topicTerms?: readonly string[];
  onHits?: (hits: SearchHit[]) => void;
}
interface Query {expression: string; term?: string; indexedWords?: string[]; priorityPhrase?: boolean}
const perQuery = 32;
const shortlist = 36;
const earlySlots = 12;
const documentName = /\.(?:pdf|epub|djvu|docx?|xlsx?|pptx?|od[stp]|rtf|tex|pages|numbers|key|md|markdown)$/iu;
const indexedDocuments = ['com.adobe.pdf', 'public.composite-content', 'public.presentation', 'public.spreadsheet', 'org.idpf.epub-container']
  .map(type => 'kMDItemContentTypeTree == "' + type + '"').join(' || ');
const previewBytes = 24 * 1024;
const pdfBytes = 8 * 1024 * 1024;
const unsafeContentType = /(?:executable|script|application-bundle|internet-location|alias-file|shell-archive)/iu;
const textTypes = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.log', '.yaml', '.yml', '.srt']);
const additionalRasterTypes = new Set(['.avif','.bmp','.heif']);
const indexedRasterNames = ['.png','.jpg','.jpeg','.gif','.heic','.webp','.tif','.tiff', ...additionalRasterTypes]
  .map(ext => 'kMDItemFSName == "*' + ext + '"cd').join(' || ');
const openTypes = new Set([...textTypes, '.pdf', '.rtf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.pages', '.numbers', '.key', '.odt', '.ods', '.odp', '.png', '.jpg', '.jpeg', '.gif', '.heic', '.webp', '.tif', '.tiff', '.mp3', '.wav', '.m4a', '.mov', '.mp4']);
const bundleName = /\.(?:app|bundle|framework|plugin|kext|appex|xpc|workflow|action|pkg|mpkg|prefpane|qlgenerator|saver|photoslibrary|photolibrary|musiclibrary|imovielibrary|fcpbundle|xcassets|xcworkspace|xcodeproj|playground|rtfd|pages|numbers|key)$/iu;
type AccessRejection = keyof NonNullable<ImageSearchDiagnostics['accessRejections']>;
const invalidFile = (accessReason?: AccessRejection) => Object.assign(new Error('文件已移动或不在允许的搜索范围，请重新搜索。'), {status: 404, accessReason});
const changedFile = () => Object.assign(new Error('文件已被替换，请重新搜索。'), {status: 409});
class IncompleteIndexCount extends Error {readonly code = 'EBUTLERPARTIAL';}
class SpotlightMetadataUnavailable extends Error {
  readonly status = 503;
  constructor() {super('Spotlight 暂时无法读取文件元数据。');}
}

type ReadFlags = (paths: string[], signal: AbortSignal, visibleFrom?:string) => Promise<Awaited<ReturnType<typeof fileSearchFsFlags>>[]>;
function rejectBlockedFlags(flags: Awaited<ReturnType<ReadFlags>>) {
  if (flags.some(info => info.hidden || info.bundle)) throw invalidFile('hiddenOrPackage');
  if (flags.some(info => info.alias)) throw invalidFile('unsafeFile');
}
function belowSearchRoot(root: string, path: string) {
  return withinSearchRoot(root,path) && !sameSearchPath(root,path);
}

// Share the process budget across overlapping searches, previews and actions.
function limitProcesses(limit: number) {
  const waiting = new Set<() => void>();
  let active = 0;
  return async <T>(signal: AbortSignal, work: () => Promise<T>) => {
    signal.throwIfAborted();
    if (active < limit) active++;
    else await new Promise<void>((resolve, reject) => {
      const admit = () => {signal.removeEventListener('abort', cancel); resolve();};
      const cancel = () => {waiting.delete(admit); reject(signal.reason);};
      waiting.add(admit);
      signal.addEventListener('abort', cancel, {once: true});
    });
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      const next = waiting.values().next().value;
      if (next) {waiting.delete(next); next();}
      else active--;
    }
  };
}

async function forEachLimited<T>(items: T[], signal: AbortSignal, operation: (item: T) => Promise<void>, limit = 4) {
  let next = 0;
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, async () => {
    while (!signal.aborted && next < items.length) await operation(items[next++]);
  }));
}

// Filesystem metadata can be on a disconnected volume. Stop waiting at the
// stage deadline even for operations that cannot themselves be interrupted.
async function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let cancel!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, {once: true});
  });
  try {return await Promise.race([work, aborted]);}
  finally {signal.removeEventListener('abort', cancel);}
}

function fold(value: string) {
  return value.normalize('NFKD').replace(/(?=\p{M})\p{Diacritic}/gu, '').toLowerCase()
    .replace(/[‐‑‒–—−]/gu, '-').replace(/[‘’ʼ]/gu, "'").replace(/[“”]/gu, '"').replace(/\s+/gu, ' ').trim();
}

const metadataLiteral = (part: string) => part.replace(/['"\\*?]/gu, '\\$&');

function patterns(term: string) {
  // Only the host inserts globs and attributes. The -literal switch selects the
  // metadata grammar; shell isolation alone would not escape that grammar.

  const words = term.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
  const exact = '"' + '*' + metadataLiteral(term) + '*"cd';
  return {exact, words};
}

function nameQuery(terms: string[], fields = ['kMDItemFSName', 'kMDItemTitle', 'kMDItemAuthors']) {
  return terms.flatMap(term => fields
    .map(field => field + ' == ' + patterns(term).exact)).join(' || ');
}

interface SignatureNameProbe {
  term: string;
  query: string;
  language?: SignatureLanguage;
  matches(component: string): boolean;
}

function signatureNameProbe(term: string, person: string, widen: boolean): SignatureNameProbe {
  const fsName = ['kMDItemFSName'], literal = fold(term);
  if (literal === fold(person)) {
    // All parts of a full name must occur in order. The component check only
    // accepts conventional separators and verifies both name boundaries.
    const words = term.split(/\s+/u);
    const query = words.length > 1 ? 'kMDItemFSName == "*' + words.map(metadataLiteral).join('*') + '*"cd' : nameQuery([term],fsName);
    return {term, query, matches: component => imageSearchPersonMatch(component,person)};
  }
  const language = widen && (['zh','en'] as const).find(lang => signatureLanguageRetryTerms([lang]).some(phrase => fold(phrase) === literal));
  if (!language) return {term, query:nameQuery([term],fsName), matches: component => fold(component).includes(literal)};
  // The search term and the filename may name the same language in different
  // scripts. Only an explicit label for this language can qualify the result.
  const labels = [...(language === 'zh' ? ['中文','汉语','漢語','Chinese'] : ['英文','英语','英語','English']), '中英','英中','英汉','英漢'];
  const purposes = ['签名','簽名','签字','簽字','签章','簽章','手签','手簽','署名','signature','autograph'];
  const query = '((' + nameQuery(labels,fsName) + ') && (' + nameQuery(purposes,fsName) + '))';
  return {term, language, query, matches: component => signatureLabelLanguages(component).includes(language) && signaturePurpose(component)};
}

// A common prefix is only a discovery hint. Verify the full adjacent words
// against the filename or imported title before assigning any evidence.
function documentNoun(word: string) {
  const latin = /^([a-z]{3,})(ices|[ie]x(?:es)?)$/u.exec(word);
  if (latin) {
    const singular = latin[2] === 'ices' ? '[ie]x' : latin[2].slice(0, 2);
    return {prefix: latin[1], pattern: latin[1] + '(?:ices|' + singular + '(?:es)?)'};
  }
  const y = /^([a-z]{2,}[bcdfghjklmnpqrstvwxyz])(?:y|ies)$/u.exec(word);
  if (y) return {prefix: y[1], pattern: y[1] + '(?:y|ies)'};
  const sibilant = /^([a-z]{2,}(?:sh|ch|ss|x|z))(?:es)?$/u.exec(word);
  if (sibilant) return {prefix: sibilant[1], pattern: sibilant[1] + '(?:es)?'};
  if (word.length < 4 || /(?:us|is)$/u.test(word)) return {prefix: word, pattern: word};
  const prefix = word.replace(/s$/u, '');
  return {prefix, pattern: prefix + 's?'};
}

type TitleProbe = {prefixes: string[]; phrase: RegExp; prime?: string};

// Mathematical prime and ASCII apostrophe are interchangeable after a Greek
// symbol in a document topic. Keep quotes, filenames and code on the literal path.
function primeTopic(term: string): TitleProbe | undefined {
  if (!/\p{Script=Greek}['′]/u.test(term)) return;
  const pieces = term.match(/\p{Script=Greek}['′]|[\p{Script=Latin}\p{N}]+|\p{Script=Han}|[\p{Zs}‐‑‒–—−-]+/gu) ?? [];
  if (pieces.join('') !== term) return;
  const words = pieces.filter(piece => !/^[\p{Zs}‐‑‒–—−-]/u.test(piece));
  const marks = words.filter(word => /['′]$/u.test(word));
  if (marks.length !== 1 || pieces[0] !== words[0] || pieces.at(-1) !== words.at(-1)) return;
  const prime = marks[0].slice(0, -1);
  const roman = (word: string) => /^[\p{Script=Latin}\p{N}]/u.test(word);
  const optionalGap = '[\\p{Zs}\\t]*(?:[‐‑‒–—−-][\\p{Zs}\\t]*)?';
  const parts = words.map((word, i) => {
    const gap = i === 0 ? '' : roman(words[i-1]) && roman(word) ? '[\\p{Zs}\\t‐‑‒–—−-]+' : optionalGap;
    return gap + (word === marks[0] ? prime + "['′]" : word);
  });
  const start = /^\p{Script=Han}/u.test(words[0]) ? '' : "(?<![\\p{Script=Latin}\\p{Script=Greek}\\p{N}_+#'‘’ʼ])";
  const end = /\p{Script=Han}$/u.test(words.at(-1)!) ? '' : "(?![\\p{Script=Latin}\\p{Script=Greek}\\p{N}_+#'′])";
  const anchors = [...new Set(words.filter(word => word !== marks[0]))].sort((a,b) => b.length-a.length);
  return {prime, prefixes: anchors.slice(0, 2), phrase: new RegExp(start + parts.join('') + end, 'iu')};
}

function documentTitleProbes(terms: string[]) {
  const probes = new Map<string, TitleProbe>();
  for (const term of terms) {
    if (probes.size === 4) break;
    const topic = primeTopic(term);
    if (topic) {probes.set(term, topic);continue;}
    const value = fold(term);
    if (!/^[a-z]{2,}(?: [a-z]{2,}){1,4}$/u.test(value)) continue;
    const words = value.split(' ');
    if (words.filter(w => w.length >= 3 && !/^(?:and|for|from|the|with)$/u.test(w)).length < 2) continue;
    const forms = words.map(documentNoun);
    probes.set(term, {
      prefixes: [...new Set(forms.map(form => form.prefix))].sort((a, b) => b.length - a.length).slice(0, 3),
      phrase: new RegExp('(?<![\\p{L}\\p{M}\\p{N}+#%*?])' +
        forms.map(form => form.pattern).join('[\\s_-]+') + '(?![\\p{L}\\p{M}\\p{N}+#%*?])', 'u'),
    });
  }
  return probes;
}

function observedTitleTerm(value: string, literal: string, phrase?: RegExp) {
  if (phrase) return phrase.exec(value)?.[0];
  if (value.includes(literal)) return literal;
}

function searchQueries(terms: string[], probes: Map<string, TitleProbe>, topics: string[]) {
  // Put weaker single-character clues and punctuation-recovery anchors in a
  // later pass so they cannot fill each directory's first page of exact names.
  const han = /\p{Script=Han}/u;
  const alternatives = terms.slice(1).filter(term => {
    const clue = fold(term);
    return [...clue].length >= 2 && !terms.some(other => other !== term && fold(other).includes(clue));
  });
  const translation = alternatives.find(term => han.test(term) !== han.test(terms[0]));
  const phrases = alternatives.filter(term => han.test(term) || patterns(term).words.length > 1);
  const focused = [translation, ...phrases].filter((term): term is string => !!term);
  // A selected subject can be nested in its translation. It still needs its
  // own body query so that a document can match without the longer qualifier.
  const englishTopic = topics.find(term => /\p{Script=Latin}/u.test(term) && !han.test(term));
  const priority = englishTopic ? [englishTopic, ...topics] : topics;
  const primary = [...new Set([terms[0], ...priority, ...(focused.length ? focused : alternatives.slice(0, 2))])].slice(0, 4);
  const fallbacks = new Set(terms.filter(term => !primary.includes(term)));
  for (const term of primary) {
    const anchor = patterns(term).words.reduce((best, word) => word.length > best.length ? word : best, '');
    if (anchor.length > 2 && !primary.includes(anchor)) fallbacks.add(anchor);
  }
  const firstBody = englishTopic ?? (translation && primary.includes(translation) ? translation : primary[0]);
  const bodyTerms = [...new Set([firstBody, ...primary])];
  // A retry has fresh terms but no first-round topic list. Reserve the same
  // document query for the chosen qualifier before looking for scattered words.
  let protectedTerm = englishTopic && /^[\p{Script=Latin}\p{M}]+(?: +[\p{Script=Latin}\p{M}]+)+$/u.test(englishTopic)
    ? englishTopic : undefined;
  if (!topics.length) protectedTerm = terms.find(standaloneCorrection) ?? terms.find(term => barePrime.test(fold(term)));
  const priorityPhrase = protectedTerm
    ? {term: protectedTerm, expression: 'kMDItemTextContent == ' + patterns(protectedTerm).exact, indexedWords: [], priorityPhrase: true} : undefined;
  return {first: {expression: nameQuery(primary)}, bodies: bodyTerms.map(term => contentQuery(term, probes.get(term))),
    priorityPhrase,
    fallback: fallbacks.size ? {expression: nameQuery([...fallbacks])} : undefined,
    narrowed: terms.some(term => !bodyTerms.includes(term))};
}

function contentQuery(term: string, probe?: TitleProbe) {
  const {exact, words} = patterns(term);
  if (probe?.prime) {
    if (!probe.prefixes.length) {
      // A bare Greek letter without its prime has lost the entire qualifier.
      const expression = ['′', "'"].map(mark => 'kMDItemTextContent == ' + patterns(probe.prime + mark).exact).join(' || ');
      return {term, expression, indexedWords: []};
    }
    // The importer can tokenize on either side of the prime. The constituent
    // search can retrieve candidates, but only local text may confirm the phrase.
    const atoms = [probe.prime, ...probe.prefixes].map(word => 'kMDItemTextContent == ' + patterns(word).exact);
    return {term, expression: 'kMDItemTextContent == ' + exact + ' || (' + atoms.join(' && ') + ')', indexedWords: []};
  }
  // An AND of word predicates proves only those words. Preserve them even
  // when a PDF/Office importer exposes searchable text but no readable snippet.
  if (!words.length) return {term, expression: 'kMDItemTextContent == ' + exact, indexedWords: []};
  const queried = words.slice(0, 6);
  // Ordinary Latin words can use the inverted word index. Leading globs scan
  // dictionary entries and also match unrelated substrings such as interlocking.
  const allWords = queried.map(word => {
    const value = /^[\p{Script=Latin}\p{M}\d]+$/u.test(word) ? '"' + word + '"cdw' : patterns(word).exact;
    return 'kMDItemTextContent == ' + value;
  }).join(' && ');
  if (/^[\p{L}\p{M}\p{N}]+(?:\s+[\p{L}\p{M}\p{N}]+)*$/u.test(term)) {
    return {term, expression: allWords, indexedWords: queried};
  }
  // For a punctuated literal, constituents are recall hints only; an actual
  // excerpt must confirm the punctuation before it can count as body evidence.
  return {term, expression: 'kMDItemTextContent == ' + exact + ' || (' + allWords + ')', indexedWords: []};
}

function identity(stat: Stats) {return [stat.dev, stat.ino, stat.birthtimeMs].join(':');}

function relativeParts(root: string, path: string) {
  if (!safeSearchPathSyntax(path) || !belowSearchRoot(root,path)) throw invalidFile('unsafeFile');
  const rel = relative(root, path);
  const parts = rel.split(sep);
  if (!rel || isAbsolute(rel) || parts.some(p => !p || p === '..') || parts.length > 64) throw invalidFile('unsafeFile');
  if (parts.some(p => p.startsWith('.')) || parts.slice(0, -1).some(p => bundleName.test(p))) throw invalidFile('hiddenOrPackage');
  return parts;
}

async function checked(root: string, path: string, readFlags: ReadFlags, signal: AbortSignal, expected?: string, directory = false) {
  const parts = relativeParts(root, path);
  // Reject symlinks in every component. realpath also detects a root rebound
  // to a different location between a search and a preview/Finder action.
  let current = root;
  const paths = [root];
  for (const part of parts) {current = join(current, part); paths.push(current);}
  // Reject remote drives and blocked reparse/recall ancestors before any Windows
  // filesystem traversal that might follow them. The flag reader checks each ancestor.
  const early = process.platform === 'win32' ? await readFlags([path],signal,root) : undefined;
  if (early) {
    rejectBlockedFlags(early);
    if (early.some(entry => entry.dataless)) throw invalidFile('unsafeFile');
  }
  const canonical = await realpath(path);
  relativeParts(root, canonical);
  if (!sameSearchPath(canonical,current)) throw invalidFile('unsafeFile');
  const dirs = await Promise.all(paths.slice(0, -1).map(dir => lstat(dir)));
  if (dirs.some(dir => !dir.isDirectory())) throw invalidFile('unsafeFile');
  const stat = await lstat(path);
  if (directory ? !stat.isDirectory() : (!stat.isFile() || stat.nlink !== 1)) throw invalidFile('unsafeFile');
  if (expected && identity(stat) !== expected) throw changedFile();
  const flags = early ?? await readFlags(paths,signal);
  rejectBlockedFlags(flags);
  const local = !flags.some(info => info.dataless);
  return {stat, canonical, local};
}

interface Metadata {title: string; authors: string[]; types: string[]; invisible: boolean}
function canOpen(path: string, stat: Stats, meta: Metadata) {
  const ext = extname(path).toLowerCase();
  const supported = openTypes.has(ext) || (additionalRasterTypes.has(ext) && meta.types.includes('public.image'));
  return !unsafeSearchFileName(basename(path)) && (process.platform === 'win32' || !(stat.mode & 0o111)) && supported && meta.types.length > 0 &&
    !meta.types.some(type => unsafeContentType.test(type));
}
function parseMetadata(xml: string): Metadata {
  const values = new Map<string, string[]>();
  let key = '', value = '';
  const parser = new SaxesParser();
  parser.on('opentag', () => {value = '';});
  parser.on('text', text => {value += text;});
  parser.on('closetag', tag => {
    if (tag.name === 'key') key = value;
    if (tag.name === 'string' || tag.name === 'integer' || tag.name === 'true') {
      const items = values.get(key) ?? [];
      if (items.length < 24) items.push(tag.name === 'true' ? '1' : value.trim().slice(0, 400));
      values.set(key, items);
    }
  });
  parser.write(xml).close();
  return {title: values.get('kMDItemTitle')?.[0] ?? '', authors: values.get('kMDItemAuthors') ?? [],
    types: values.get('kMDItemContentTypeTree') ?? [], invisible: values.get('kMDItemFSInvisible')?.[0] === '1'};
}

const metadataKeys = ['kMDItemTitle', 'kMDItemAuthors', 'kMDItemContentTypeTree', 'kMDItemFSInvisible'];
async function metadata(path: string, run: Run, signal: AbortSignal) {
  try {
    return parseMetadata(await run('metadata', ['-plist', '-', ...metadataKeys.flatMap(key => ['-name', key]), path], signal));
  } catch (error) {
    signal.throwIfAborted();
    if (['EACCES','EPERM','ENOENT','ENOTDIR','ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    throw new SpotlightMetadataUnavailable();
  }
}

async function readFileVersion(path: string, stat: Stats, byteLimit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (stat.size > byteLimit) return;
  const same = (actual: Stats) => actual.isFile() && actual.nlink === 1 && identity(actual) === identity(stat) &&
    actual.ctimeMs === stat.ctimeMs && actual.size === stat.size;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(await file.stat())) throw changedFile();
    const data = Buffer.alloc(stat.size);
    for (let offset = 0; offset < data.length;) {
      signal.throwIfAborted();
      const {bytesRead} = await file.read(data, offset, data.length - offset, offset);
      if (!bytesRead) throw changedFile();
      offset += bytesRead;
    }
    if (!same(await file.stat())) throw changedFile();
    return data;
  } finally {await file.close();}
}

async function preview(entry: Entry, stat: Stats) {
  if (!textTypes.has(extname(entry.path).toLowerCase())) return;
  const file = await open(entry.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const actual = await file.stat();
    if (!actual.isFile() || identity(actual) !== entry.identity) throw invalidFile();
    const buffer = Buffer.alloc(Math.min(actual.size, previewBytes));
    const {bytesRead} = await file.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, bytesRead);
    if (bytes.includes(0)) return;
    const limited = bytesRead < stat.size;
    try {return {text: new TextDecoder('utf-8', {fatal: true}).decode(bytes, {stream: limited}), limited};}
    catch {return;}
  } finally {await file.close();}
}

function matchingExcerpt(content: string, terms: string[], probes: Map<string, TitleProbe>, priorityPhrase?: string) {
  // Fold segments separately so offsets still designate original characters
  // after normalization (e.g. decomposed accents and ligatures).
  const normalized: string[] = [], offsets: number[] = [];
  let i = 0;
  for (const char of content) {
    const part = /\s/u.test(char) ? ' ' : fold(char);
    if (part && (part !== ' ' || normalized.at(-1) !== ' ')) {
      normalized.push(part);
      for (let j = 0; j < part.length; j++) offsets.push(i);
    }
    i += char.length;
  }
  const value = normalized.join('');
  for (const term of terms) {
    const probe = probes.get(term);
    const literal = fold(term);
    // Match whole words in local text even if Spotlight returned a substring.
    const phrase = probe?.prime ? probe.phrase : term===priorityPhrase
      ? new RegExp('(?<![\\p{Script=Latin}\\p{M}\\p{N}_])'+literalBodyPattern(literal)+'(?![\\p{Script=Latin}\\p{M}\\p{N}_])','u') : undefined;
    const match = phrase?.exec(value);
    const index = phrase ? match?.index ?? -1 : value.indexOf(literal);
    if (index < 0) continue;
    const start = Math.max(0, offsets[index] - 65), end = Math.min(content.length, offsets[index + (match?.[0].length ?? literal.length) - 1] + 125);
    return {term, text: content.slice(start, end).trim()};
  }
}

function literalBodyPattern(term:string) {
  return term.trim().split(/\s+/u).map(word =>
    word.replace(/[^\p{L}\p{N}\p{M}]/gu, c => '\\u{' + c.codePointAt(0)!.toString(16) + '}')
  ).join('[^\\S\\r\\n]+');
}

async function scanPdf(entry: Entry, expected: Stats, specs: PdfProbe[], signal: AbortSignal, pageLimit:number, startPage=1) {
  if (!Number.isSafeInteger(startPage) || startPage<1 || startPage>Number.MAX_SAFE_INTEGER-pageLimit) return;
  if (expected.size < 5 || process.platform!=='win32' && (expected.mode & 0o111)) return;
  if (identity(expected)!==entry.identity) throw changedFile();
  const data=await readFileVersion(entry.path,expected,pdfBytes,signal);
  if (!data || data.subarray(0,5).toString('latin1')!=='%PDF-') return;
  return scanPortablePdf({data,specs,pageLimit,startPage},signal);
}

async function pdfPhrase(entry: Entry, expected: Stats, terms: string[], probes: Map<string, TitleProbe>, signal: AbortSignal) {
  const specs=terms.map(term=>{
    const probe=probes.get(term);
    return {term, pattern:probe?.prime ? probe.phrase.source : literalBodyPattern(term), prime:!!probe?.prime};
  });
  return (await scanPdf(entry,expected,specs,signal,2))?.match;
}

const barePrime = new RegExp("^(?:[" + greekLetters.join('') + "] *[′']|(?:" + greekNames.join('|') + ")(?:[ -]+prime|[′']))$", 'iu');

function standaloneCorrection(term: string) {
  const text = fold(term);
  const qualifier = fileSearchQualifier(text);
  return !!qualifier && new RegExp('^(?:' + fileQualifierPattern(qualifier) + ')$', 'iu').test(text);
}

// A local PDF may use a mathematical typeface or wrap a short qualification
// onto the next line. Keep the raw offsets for the rendered ink and layout checks.
function leaderCorrectionPattern(term:string) {
  const symbol=term[0], name=greekNames[greekLetters.indexOf(symbol)];
  const math=Array.from({length:5},(_,i)=>String.fromCodePoint(0x1d6c2+58*i+symbol.codePointAt(0)!-0x03b1))
    .filter(char=>char.normalize('NFKC')===symbol).join('');
  const bound=String.raw`[\p{Script=Latin}\p{Script=Greek}\p{M}\p{N}\u{1d400}-\u{1d7ff}_'′ʹ″‴‘’ʼ]`;
  const space=String.raw`[\p{Zs}\t\r\n]`, join=String.raw`[\p{Zs}\t\r\n‐‑‒–—−-]`;
  const mark=String.raw`(?:[${symbol}${math}]${space}*[′'ʹ]|${name}(?:${join}+prime|[′'ʹ]))`;
  const order=String.raw`O${space}*\(${space}*${mark}${space}*\)`;
  const correction=String.raw`(?:correct(?:ions?|ed)(?![\p{Script=Latin}\p{M}\p{N}_])|修正)`;
  const reverse=String.raw`(?:corrections?(?:${space}+(?:in|of${space}+order))?|修正)`;
  return String.raw`(?<!${bound})(?:(?:${order}|${mark})${join}*${correction}|${reverse}${join}+(?:${order}|${mark})(?!${bound}))`;
}

export function createSpotlightSearch(options: Options = {}) {
  const schedule = limitProcesses(4);
  const platform = options.platform ?? process.platform;
  const available = supportedSearchHost(platform);
  const folders = options.roots ? [] : defaultSearchFolders({platform});
  const roots = options.roots ?? folders.map(folder => folder.path);
  const builtin = available && !options.run ? createBuiltinIndex({...options.indexOptions, roots}) : undefined;
  const injected = options.run;
  const readFlags: ReadFlags = async (paths,signal,visibleFrom) => {
    if (!injected) return Promise.all(paths.map(path => fileSearchFsFlags(path,signal,visibleFrom)));
    const result = await schedule(signal,() => injected('/usr/bin/stat',['-f','%f',...paths],signal));
    const rows = result.trimEnd().split('\n');
    if (rows.length !== paths.length || rows.some(flag => !/^\d+$/u.test(flag))) throw invalidFile('metadataFailure');
    return rows.map(flag => ({hidden:!!(Number(flag) & 0x8000), dataless:!!(Number(flag) & 0x40000000), alias:false, bundle:false}));
  };
  const run: Run = (cmd,args,signal,stream) => {
    if (injected) return schedule(signal, () => injected(cmd === 'find' ? '/usr/bin/mdfind' : '/usr/bin/mdls',args,signal,stream));
    if (!builtin) return Promise.reject(new Error('这台设备不支持本地文件索引。'));
    return builtin.run(cmd,args,signal,stream);
  };
  const entries = new Map<string, Entry>(), secret = randomBytes(32);

  async function blockedDirectory(directory: string, signal: AbortSignal, cache: Map<string, Promise<boolean>>) {
    // Finder packages may have a custom extension or only an Info.plist.
    let check = cache.get(directory);
    if (!check) {
      check = (async () => {
        // The built-in index checks bundle markers without traversing linked directories.
        if (injected) {
          const contents = join(directory,'Contents');
          try {
            if ((await lstat(contents)).isDirectory() && (await lstat(join(contents,'Info.plist'))).isFile()) return true;
          } catch (error) {if (!['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;}
        }
        const meta = await metadata(directory, run, signal);
        if (!meta.types.length && !meta.invisible) throw new SpotlightMetadataUnavailable();
        return meta.invisible || meta.types.includes('com.apple.package') || meta.types.includes('com.apple.bundle');
      })();
      cache.set(directory, check);
      void check.catch(() => {if (cache.get(directory) === check) cache.delete(directory);});
    }
    return check;
  }

  async function safeMetadata(root: string, path: string, signal: AbortSignal, cache: Map<string, Promise<boolean>>) {
    signal.throwIfAborted();
    let parent = root;
    if (await blockedDirectory(root, signal, cache)) throw invalidFile('hiddenOrPackage');
    for (const part of relativeParts(root, path).slice(0, -1)) {
      parent = join(parent, part);
      if (await blockedDirectory(parent, signal, cache)) throw invalidFile('hiddenOrPackage');
    }
    const meta = await metadata(path, run, signal);
    if (meta.invisible) throw invalidFile('hiddenOrPackage');
    if (meta.types.includes('com.apple.alias-file')) throw invalidFile('unsafeFile');
    return meta;
  }

  function fileHit(entry: Entry, stat: Stats, reasons: string[], snippet: string, label: string): SearchHit {
    const id = 'spot-' + createHmac('sha256', secret).update(entry.path).update('\0').update(entry.identity)
      .update('\0').update(String(entry.ctimeMs)).digest('hex').slice(0, 32);
    return {id, name: basename(entry.path), path: entry.path, source: 'Spotlight', kind: 'file', mtime: stat.mtimeMs / 1000,
      status: 'ready', snippet, label, reasons};
  }

  async function inspect(candidate: Candidate, terms: string[], titleProbes: ReturnType<typeof documentTitleProbes>, signal: AbortSignal, packageCache: Map<string, Promise<boolean>>, keepPdfTitle: boolean, priorityPhrase?: string) {
    const {root} = candidate, previous = candidate.file;
    // A later content query attests to a path. Check it still denotes the
    // same visible file before attaching new evidence to a previous hit.
    const {stat, canonical: path, local} = await checked(root, candidate.path, readFlags, signal, previous?.entry.identity);
    if (previous && (stat.ctimeMs !== previous.stat.ctimeMs || stat.size !== previous.stat.size)) throw changedFile();
    const meta = await safeMetadata(root, path, signal, packageCache);
    const entry = {root, path, identity: identity(stat), ctimeMs:stat.ctimeMs};
    signal.throwIfAborted();
    candidate.file = {entry, stat, openable: local && canOpen(path, stat, meta), title: meta.title};
    const name = basename(path);
    const matched = (value: string) => terms.filter(term => fold(value).includes(fold(term)));
    const reasons: string[] = [];
    const filename = fold(name), title = fold(meta.title);
    let titleMatch = false;
    for (const term of terms) {
      const probe = titleProbes.get(term), literal = fold(term);
      const observed = observedTitleTerm(filename, literal, probe?.phrase);
      if (observed) reasons.push(observed === literal ? '文件名命中：' + term : '文件名词形匹配：' + term + ' → ' + observed);
      titleMatch ||= !!observedTitleTerm(title, literal, probe?.phrase);
    }
    if (title && title !== filename && titleMatch) reasons.push('标题：' + meta.title);
    for (const author of meta.authors.filter(a => matched(a).length)) reasons.push('作者：' + author);
    const body = local && candidate.content.size ? await preview(entry, stat) : undefined;
    const excerpt = body ? matchingExcerpt(body.text, [...candidate.content.keys()], titleProbes, priorityPhrase) : undefined;
    if (excerpt) reasons.push('正文片段命中：' + excerpt.term);
    const indexedWords = new Set([...candidate.content.values()].flat());
    for (const word of indexedWords) reasons.push('Spotlight 正文索引命中：' + word);
    if (!reasons.length) return;
    if (keepPdfTitle && /\.pdf$/iu.test(name) && meta.title && fold(meta.title) !== fold(name) && !reasons.includes('标题：' + meta.title))
      reasons.push('标题：' + meta.title);
    const current = await lstat(path);
    if (!current.isFile() || current.nlink !== 1 || identity(current) !== entry.identity || current.ctimeMs !== stat.ctimeMs) throw changedFile();
    const snippet = excerpt?.text ?? reasons.filter(s => /^(标题|作者)：/u.test(s)).join(' · ');
    return {entry, hit: fileHit(entry, stat, reasons, snippet, excerpt ? '正文片段' : 'Spotlight 索引')};
  }

  function rootDiagnostics() {
    const byRoot = roots.map(path => ({
      root: folders.find(folder => sameSearchPath(path,folder.path,platform))?.key ?? 'custom', state: 'unchecked',
    })) as NonNullable<ImageSearchDiagnostics['roots']['byRoot']>;
    return {configured: roots.length, accepted: 0, missing: 0, rejected: 0, metadataUnavailable: 0, byRoot};
  }

  async function runSearch(input: string[], signal: AbortSignal | undefined, intent: SpotlightIntent | undefined, namesOnly: boolean,
    embedded?: {person: string; diagnostics: EmbeddedSearchDiagnostics}): Promise<SpotlightSearchResult> {
    signal?.throwIfAborted();
    const imageSearch = intent?.imageSearch;
    const scopeReport = embedded?.diagnostics.roots ?? rootDiagnostics();
    const scopeRows = scopeReport.byRoot!;
    const canonicalRoots = new Map<string, number>();
    const inspectedImages = new Set<string>();
    const imageDiagnostics: ImageSearchDiagnostics | undefined = imageSearch ? {roots: scopeReport, filenameHits: 0, folderHits: 0,
      foldersScanned: 0, subtreeHits: 0, rejectedPath: 0, rejectedType: 0, rejectedName: 0, rejectedAccess: 0,
      verified: 0, errors: 0, capped: false, timedOut: false} : undefined;
    const extra = imageDiagnostics ? {imageDiagnostics} : {};
    const inputTerms = imageSearch?.phase === 'person' ? [imageSearch.person] : input;
    const terms = [...new Set(inputTerms.map(t => t.trim().normalize('NFKC')).filter(t => t.length <= 120 && /[\p{L}\p{N}\p{P}\p{S}]/u.test(t) && !/[\x00-\x1f\x7f]/u.test(t)))].slice(0, 8);
    if (imageDiagnostics) {
      imageDiagnostics.perTerm = terms.map(term => ({term}));
      imageDiagnostics.accessRejections = {hiddenOrPackage:0,unsafeFile:0,notOpenable:0,metadataFailure:0,unknown:0};
    }
    if (!available) return {hits: [], state: 'unavailable', reason: '这台设备无法使用 Spotlight 搜索。', ...extra};
    if (imageSearch && !imageSearchPersonMatch(imageSearch.person.trim(), imageSearch.person))
      return {hits: [], state: 'complete', ...extra};
    if (!terms.length) return {hits: [], state: 'complete', ...extra};
    const budget = namesOnly ? Math.min(options.timeoutMs ?? 2500, 2500) : options.timeoutMs ?? 10_000;
    const end = Date.now() + budget, deadline = AbortSignal.timeout(budget);
    const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const candidates = new Map<string, Candidate>(), hits = new Map<string, SearchHit>();
    const packageCache = new Map<string, Promise<boolean>>(), examined = new Set<Candidate>();
    const earlyHits = new Map<string, SearchHit>();
    const earlyPaths = new Set<string>();
    const needles = terms.map(fold);
    const topics = [...new Set(intent?.topicTerms?.map(term => term.trim().normalize('NFKC')))].filter(term => terms.includes(term));
    const probeOrder = [...new Set([...topics, ...terms])];
    const titleProbes = documentTitleProbes(intent?.preferDocuments ? probeOrder : []);
    const plan = searchQueries(terms, titleProbes, topics);
    const priorityPhrase = intent?.preferDocuments ? plan.priorityPhrase : undefined;
    const phrases = intent?.preferDocuments && intent.verifyPhrases
      ? probeOrder.filter(term => titleProbes.get(term)?.prime || patterns(term).words.length >= 2 || /\p{Script=Han}{2}/u.test(term)).slice(0, 6) : [];
    const needsLiteralProof = (c: Candidate) => /\.pdf$/iu.test(c.path) && phrases.some(term => c.content.get(term)?.length === 0);
    let timedOut = false, capped = false, narrowed = false, failed = false, completedQueries = 0, failedQueries = 0;
    const scopes: string[] = [];
    const diagnostics = {rootMetadataRetries: 0, filenameFallback: false};
    const indexGaps = new Set<IndexGap>();
    async function queryIndex(args: string[], stop: AbortSignal, stream?: Stream) {
      if (!builtin) return run('find', args, stop, stream);
      let incomplete = false;
      const output = await run('find', args, stop, {
        path: path => stream?.path(path),
        truncated: () => stream?.truncated(),
        partial: reason => {incomplete = true; indexGaps.add(reason); stream?.partial?.(reason);},
      });
      if (incomplete && args[0] === '-count') throw new IncompleteIndexCount();
      return output;
    }
    let insufficientIndex = false;
    const recovery = () => {
      for (const state of ['accepted','missing','rejected','metadataUnavailable'] as const)
        scopeReport[state] = scopeRows.filter(row => row.state === state).length;
      if (imageDiagnostics) {
        Object.assign(imageDiagnostics, {capped: capped || indexGaps.has('limit'), timedOut, verified: hits.size});
        if (imageDiagnostics.aliasSearch) imageDiagnostics.aliasSearch.verified = [...hits.values()].filter(hit => hit.signature_image?.alias).length;
      }
      if (embedded) Object.assign(embedded.diagnostics, {capped: capped || indexGaps.has('limit'), timedOut});
      const coverage = indexGaps.size ? {builtinIncomplete: [...indexGaps].sort()} : {};
      return {...extra, ...(diagnostics.rootMetadataRetries || diagnostics.filenameFallback || indexGaps.size ? {diagnostics:{...diagnostics,...coverage}} : {})};
    };
    const wordCount = (c: Candidate) => Math.max(0, ...[...c.content.values()].map(matches => matches.length));
    const strongDocument = (c: Candidate) => !!intent?.preferDocuments && documentName.test(c.path) && wordCount(c) >= 2;
    const ranked = () => [...candidates.values()].sort((a, b) => Number(strongDocument(b)) - Number(strongDocument(a)) || b.quality - a.quality ||
      b.content.size - a.content.size || (intent?.preferDocuments ? Number(documentName.test(b.path)) - Number(documentName.test(a.path)) : 0) || a.position - b.position || a.path.localeCompare(b.path));

    async function stage(ms: number, work: (stop: AbortSignal) => Promise<void>) {
      active.throwIfAborted();
      const stop = AbortSignal.any([active, AbortSignal.timeout(Math.max(1, Math.floor(ms)))]);
      try {await untilAbort(work(stop), stop);}
      catch (error) {if (!stop.aborted) throw error; timedOut = true;}
      active.throwIfAborted();
    }

    async function discover(predicates: Query[], stop: AbortSignal, firstPass = false) {
      async function query(predicate: Query, directories: string[]) {
        const seen = new Set<string>(), represented = new Set<string>();
        // One metadata query can deliver paths well before Spotlight finishes
        // enumerating the scope. Verify a bounded prefix alongside that query.
        const inspections: Promise<void>[] = [];
        const earlyInspect = limitProcesses(2);
        let truncated = false;
        const collect = (path: string) => {
          if (stop.aborted || seen.size >= perQuery || seen.has(path)) return;
          const position = seen.size;
          seen.add(path);
          if (seen.size === perQuery) truncated = true;
          const root = directories.find(dir => belowSearchRoot(dir,path));
          if (!root) return;
          try {relativeParts(root, path);} catch {return;}
          represented.add(root);
          let candidate = candidates.get(path);
          if (!candidate) {
            const name = fold(basename(path)), stem = fold(basename(path, extname(path)));
            const observed = terms.map((term, i) => observedTitleTerm(name, needles[i], titleProbes.get(term)?.phrase));
            const quality = observed.includes(stem) || observed.includes(name) ? 3 : observed.some(Boolean) ? 2 : 0;
            candidate = {root, path, quality, position, content: new Map()};
            candidates.set(path, candidate);
          }
          candidate.examined = undefined;
          candidate.position = Math.min(candidate.position, position);
          if (predicate.term) {
            candidate.content.set(predicate.term, predicate.indexedWords ?? []);
            // The scoped phrase query only schedules verification. A broad
            // subsequent word match must not displace the PDF from that queue.
            if (predicate.priorityPhrase) candidate.priorityPhrase=predicate.term;
          }
          else candidate.quality = Math.max(candidate.quality, 1);
          if (!openTypes.has(extname(path).toLowerCase())) return;
          const item = candidate;
          if (namesOnly && inspections.length < earlySlots) {
            inspections.push(earlyInspect(stop, () => verify([item], stop)).catch(() => {}));
          } else if (firstPass && intent?.onHits && !earlyPaths.has(path) &&
              (earlyPaths.size < 3 || earlyPaths.size === 3 && item.quality === 3) &&
              needles.some(needle => (/\S\s+\S|\p{Script=Han}{3}/u.test(needle) || terms.length === 1) && fold(basename(path)).includes(needle))) {
            // Check a promising name while other Spotlight predicates are still
            // gathering. Its provisional evidence must not affect the regular
            // shortlist or count a body match that arrived during verification.
            earlyPaths.add(path);
            const draft: Candidate = {...item, content: new Map()};
            inspections.push(earlyInspect(stop, async () => {
              const result = await inspect(draft, terms, titleProbes, stop, packageCache, !!intent.preferDocuments);
              stop.throwIfAborted();
              if (!result || !draft.file?.openable) return;
              item.file = draft.file;
              register(result.entry, result.hit);
              earlyHits.set(path, result.hit);
              publish();
            }).catch(() => {}));
          }
        };
        try {
          const args = ['-0', ...directories.flatMap(root => ['-onlyin', root]), '-literal', '(' + predicate.expression + ')'];
          const output = await untilAbort(queryIndex(args, stop,
            {path: collect, truncated: () => {truncated = true;}}), stop);
          for (const path of output.split('\0').slice(0, -1).slice(0, perQuery)) collect(path);
          completedQueries++;
        } catch {
          if (stop.aborted) timedOut = true;
          else {failed = true; failedQueries++;}
        }
        if (inspections.length) await Promise.all(inspections);
        if (truncated) capped = true;
        return truncated ? directories.filter(root => !represented.has(root)) : [];
      }
      // A repeated -onlyin includes all approved roots in the same Spotlight
      // query. Recover a missed scope separately if another filled the first page.
      await forEachLimited(predicates, stop, async predicate => {
        const missing = await query(predicate, scopes);
        if (!namesOnly && scopes.length > 1) await forEachLimited(missing, stop, async root => {await query(predicate, [root]);});
      });
    }

    let previousBatch: SearchHit[] = [];
    function publish() {
      if (!intent?.onHits || active.aborted) return;
      const visible = ranked().flatMap(c => c.file?.openable ? hits.get(c.path) ?? earlyHits.get(c.path) ?? [] : []);
      if (visible.length === previousBatch.length && visible.every((hit, i) => hit === previousBatch[i])) return;
      previousBatch = visible;
      intent.onHits(visible);
    }
    function forget(path: string) {
      const old = hits.get(path) ?? earlyHits.get(path);
      earlyHits.delete(path);
      if (old) {hits.delete(path); entries.delete(old.id); publish();}
    }

    function register(entry: Entry, hit: SearchHit) {
      entries.delete(hit.id);
      entries.set(hit.id, entry);
      if (entries.size > 512) entries.delete(entries.keys().next().value!);
    }

    function remember(candidate: Candidate, entry: Entry, hit: SearchHit) {
      register(entry, hit);
      earlyHits.delete(candidate.path);
      hits.set(candidate.path, hit);
      publish();
    }

    async function verify(list: Candidate[], stop: AbortSignal) {
      await forEachLimited(list, stop, async candidate => {
        if (candidate.examined === candidate.content.size) return;
        if (!examined.has(candidate) && examined.size >= shortlist) {capped = true; return;}
        examined.add(candidate);
        try {
          const result = await inspect(candidate, terms, titleProbes, stop, packageCache, !!(intent?.preferDocuments && intent.verifyPhrases), priorityPhrase?.term);
          stop.throwIfAborted();
          candidate.examined = candidate.content.size;
          if (!result) {forget(candidate.path); return;}
          remember(candidate, result.entry, result.hit);
        } catch (error) {
          if (stop.aborted) return;
          forget(candidate.path);
          const failure = error as NodeJS.ErrnoException & {status?: number};
          if (failure.status !== 404 && failure.status !== 409 && failure.code !== 'ENOENT') failed = true;
        }
      });
    }

    async function indexCount(roots: string|string[], expression: string, stop = active) {
      const scope = typeof roots === 'string' ? [roots] : roots;
      const args = ['-count', ...scope.flatMap(root => ['-onlyin', root]), '-literal', expression];
      const out = await untilAbort(queryIndex(args, stop), stop);
      const value = out.trim();
      if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('无效的 Spotlight 索引计数。');
      return Number(value);
    }

    async function checkIndexVisibility(root: string) {
      const row = scopeRows[canonicalRoots.get(root)!];
      try {
        row.scopedIndexedItems = await indexCount(root, 'kMDItemContentTypeTree == "public.item"');
        if (!builtin && !row.scopedIndexedItems) insufficientIndex = true;
      } catch (error) {
        if (error instanceof IncompleteIndexCount) return;
        active.throwIfAborted();
        failed = true;
        if (imageDiagnostics) imageDiagnostics.errors++;
        if (embedded) embedded.diagnostics.errors++;
      }
    }

    // Run one bounded predicate per approved root. A busy root must not use
    // another root's result allowance or mask its query failure.
    async function findScoped(expression: string, dir: string, root: string, receive: (path: string, root: string) => void,
      raw?: (path: string) => void, rejected?: (path: string) => void, stop = active, alias?: NonNullable<ImageSearchDiagnostics['aliasSearch']>) {
      const limit = alias ? 12 : perQuery;
      const truncate = () => {if (alias) alias.capped = true; else capped = true;};
      const seen = new Set<string>();
      const collect = (path: string) => {
        if (stop.aborted || seen.size >= limit) return;
        const inside = belowSearchRoot(dir,path);
        // Keep only an opaque deduplication key for an out-of-scope stale index row.
        const key = inside ? path : createHmac('sha256', secret).update(path).digest('hex');
        if (seen.has(key)) return;
        seen.add(key);
        if (seen.size === limit) truncate();
        if (!inside) {rejected?.(key); return;}
        raw?.(path);
        try {relativeParts(root, path);} catch {rejected?.(path); return;}
        receive(path, root);
      };
      try {
        const args = ['-0','-onlyin',dir,'-literal','(' + expression + ')'];
        const out = await untilAbort(queryIndex(args, stop, {path: collect, truncated: truncate,
          partial: reason => {if (alias && reason === 'limit') alias.capped = true;},
        }), stop);
        for (const path of out.split('\0').slice(0, -1).slice(0, limit)) collect(path);
        if (!alias) completedQueries++;
      } catch {
        stop.throwIfAborted();
        if (alias) {alias.errors++; return;}
        failed = true;
        failedQueries++;
        if (imageDiagnostics) imageDiagnostics.errors++;
        if (embedded) embedded.diagnostics.errors++;
      }
    }

    async function searchImages(request: NonNullable<SpotlightIntent['imageSearch']>) {
      const imageType = 'kMDItemContentTypeTree == "public.image"';
      const probes = terms.map(term => signatureNameProbe(term,request.person,request.phase === 'widen'));
      const queries = (list: SignatureNameProbe[]) => '(' + [...new Set(list.map(probe => probe.query))].join(' || ') + ')';
      const byName = queries(probes);
      const languages = [...new Set(probes.flatMap(probe => probe.language ?? []))];
      const groups = [...new Set(probes.map(probe => probe.language))].map(lang => queries(probes.filter(p => p.language === lang)));
      const languageByTerm = new Map(probes.map(probe => [probe.term,probe.language]));
      const candidateLanguages = new Map<Candidate, Set<SignatureLanguage>>();
      const maxFolders = 8;
      // System account and volume names do not attest to image ownership.
      const contentFolder = isContentSearchFolder;
      const namedRoots = scopes.filter(root => contentFolder(root) && matching(basename(root)).length);
      const folders = new Set(namedRoots.slice(0, maxFolders));
      if (namedRoots.length > maxFolders) capped = true;
      const early = limitProcesses(2), aliasEarly = limitProcesses(1);
      let earlyPrimary = 0, earlyAliases = 0;
      const pending: Promise<void>[] = [];
      const stats = imageDiagnostics!;
      const aliases = request.phase === 'person' ? signaturePersonAliases(request.person).slice(0, 10) : [];
      const aliasCandidates = new Set<Candidate>();
      const aliasStats: ImageSearchDiagnostics['aliasSearch'] = aliases.length ? stats.aliasSearch = {terms: aliases, filenameHits: 0, folderHits: 0,
        verified: 0, capped: false, timedOut: false, errors: 0} : undefined;
      stats.appearance = {attempted: 0, inkLike: 0, other: 0, unavailable: 0};
      const appearance = stats.appearance;
      const appearanceWork = new Map<Candidate, Promise<void>>();
      const appearanceSlots = limitProcesses(2);
      const promisingAliases = new Set<Candidate>();
      let earlyAppearance = 0;
      function scheduleAppearance(candidate: Candidate) {
        if (appearanceWork.has(candidate) || appearanceWork.size >= 6) return;
        appearanceWork.set(candidate, appearanceSlots(active, () => examineAppearance(candidate)).catch(error => {
          if (!active.aborted) recordFailure(error);
        }));
      }
      async function examineAppearance(candidate: Candidate) {
        const hit = hits.get(candidate.path);
        if (!hit || !candidate.file) return;
        const expected = candidate.file!.entry;
        appearance.attempted++;
        let shape: NonNullable<SearchHit['signature_image']>['appearance'] = 'unavailable';
        try {
          const original = await selected(hit.id, hit.mtime, active);
          if (!original.local || !original.meta.types.includes('public.image') || !canOpen(candidate.path, original.stat, original.meta)) throw invalidFile('notOpenable');
          const data = await readFileVersion(candidate.path, original.stat, 8 * 1024 * 1024, active);
          if (data?.length) {
            try {shape = await signatureAppearance(data,active);} catch {active.throwIfAborted();}
            active.throwIfAborted();
          }
          const current = await selected(hit.id, hit.mtime, active);
          if (!current.local || !current.meta.types.includes('public.image') || !canOpen(candidate.path, current.stat, current.meta)) throw invalidFile('notOpenable');
          if (hits.get(candidate.path)?.id !== hit.id) {shape = 'unavailable'; return;}
          if (shape !== 'unavailable') {
            if (shape === 'ink_like') candidate.quality++;
            const reasons = shape === 'ink_like' ? [...hit.reasons, '本机外观检查：检测到稀疏的笔画状线条，签名人需人工辨认。'] : hit.reasons;
            remember(candidate, expected, {...hit, reasons, signature_image:{alias:aliasCandidates.has(candidate),appearance:shape}});
          }
        } catch (error) {
          shape = 'unavailable';
          if (active.aborted) return;
          forget(candidate.path);
          rejectAccess(candidate.path,accessReason(error));
          recordFailure(error);
        } finally {
          if (!active.aborted) inspectedImages.add(candidate.path);
          if (shape === 'ink_like') appearance.inkLike++;
          else if (shape === 'other') appearance.other++;
          else appearance.unavailable++;
        }
      }
      const rejects = {rejectedType: new Set<string>(), rejectedName: new Set<string>(), rejectedAccess: new Set<string>(),
        rejectedPath: new Set<string>()};
      const reject = (reason: keyof typeof rejects, path: string) => {
        rejects[reason].add(path);
        stats[reason] = rejects[reason].size;
      };
      const subtrees = new Set<string>();
      const rawSubtree = (path: string) => {subtrees.add(path); stats.subtreeHits = subtrees.size;};
      const rejectedPath = (path: string) => reject('rejectedPath', path);


      function matching(component: string) {
        return probes.filter(probe => probe.matches(component)).map(probe => probe.term);
      }

      const accessReasons = new Map<string, AccessRejection>();
      const breakdown = stats.accessRejections!;
      function rejectAccess(path: string, reason: AccessRejection) {
        const previous = accessReasons.get(path);
        if (previous && previous !== 'unknown') return;
        if (previous) breakdown[previous]--;
        accessReasons.set(path, reason);
        breakdown[reason]++;
        reject('rejectedAccess', path);
      }
      function accessReason(error: unknown): AccessRejection {
        const e = error as NodeJS.ErrnoException & {accessReason?: AccessRejection; status?: number};
        if (e.accessReason) return e.accessReason;
        if (error instanceof SpotlightMetadataUnavailable) return 'metadataFailure';
        if (e.status === 409 || ['ENOENT','ENOTDIR','ELOOP'].includes(e.code ?? '')) return 'unsafeFile';
        if (e.code === 'EACCES' || e.code === 'EPERM') return 'notOpenable';
        return 'unknown';
      }
      function recordFailure(error: unknown) {
        const e = error as NodeJS.ErrnoException & {status?: number};
        if (e.status !== 404 && e.status !== 409 && !['ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code ?? '')) {failed = true; stats.errors++;}
      }

      async function verifyImage(candidate: Candidate, reasons: string[], directories: Map<string, Promise<boolean>>) {
        const {path, root} = candidate, previous = candidate.file;
        try {
          const {stat, local} = await checked(root, path, readFlags, active, previous?.entry.identity);
          if (!local || (previous && previous.stat.ctimeMs !== stat.ctimeMs)) throw invalidFile('unsafeFile');
          const meta = await safeMetadata(root, path, active, directories);
          if (!meta.types.length) throw new SpotlightMetadataUnavailable();
          if (!meta.types.includes('public.image')) {reject('rejectedType', path); forget(path); return;}
          if (!canOpen(path, stat, meta))
            throw invalidFile((stat.mode & 0o111) || meta.types.some(type => unsafeContentType.test(type)) ? 'unsafeFile' : 'notOpenable');
          const current = await lstat(path);
          if (identity(current) !== identity(stat) || current.ctimeMs !== stat.ctimeMs || !current.isFile() || current.nlink !== 1)
            throw changedFile();
          active.throwIfAborted();
          if (previous) return;
          const entry = {root, path, identity: identity(stat), ctimeMs: stat.ctimeMs};
          candidate.file = {entry, stat, openable: true, title: meta.title};
          const hit = fileHit(entry, stat, reasons, '', 'Spotlight 图片');
          hit.signature_image = {alias: aliasCandidates.has(candidate), appearance: 'unavailable'};
          remember(candidate, entry, hit);
          if (request.phase === 'person' && promisingAliases.has(candidate) && earlyAppearance < 2) {
            earlyAppearance++;
            scheduleAppearance(candidate);
          }
        } catch (error) {
          if (active.aborted) return;
          forget(path);
          rejectAccess(path, accessReason(error));
          recordFailure(error);
        }
      }

      const labels = new Map<Candidate, string[]>();
      function collectImage(path: string, root: string, fromAlias = false) {
        if (candidates.has(path)) return;
        if (managedFileType(path) !== 'image') {reject('rejectedType', path); return;}
        let dir = root;
        const name = basename(path), dirs = contentFolder(dir) ? [basename(dir)] : [];
        for (const component of relativeParts(root, path).slice(0, -1)) {
          dir = join(dir, component);
          if (contentFolder(dir)) dirs.push(component);
        }
        const inName = matching(name), dirTerms = new Set(dirs.flatMap(matching));
        const filenameAlias = matchedSignatureAlias(name, request.person);
        const folderAlias = dirs.map(dir => matchedSignatureAlias(dir, request.person)).find(Boolean);
        if (fromAlias ? !filenameAlias && !folderAlias : !inName.length && !dirTerms.size) {
          if (!fromAlias) reject('rejectedName', path);
          return;
        }
        const clues = signatureImageEvidence({name, path: join(...dirs, name)}, request.person);
        const owner = clues.filenamePerson || clues.directoryPerson;
        const aliasOnly = !owner && !!(filenameAlias || folderAlias);
        // Retain full-name evidence ahead of any surname/title combination.
        const quality = (owner ? 12 : aliasOnly ? 4 : 0) + (clues.signatureHint ? 2 : 0) +
          Number(clues.filenamePerson || !!filenameAlias) + Number(!!filenameAlias && fold(basename(name, extname(name))) === fold(filenameAlias));
        const candidate: Candidate = {path, root, content: new Map(), quality, position: candidates.size};
        const marks = [...new Set([...inName,...dirTerms].flatMap(term => languageByTerm.get(term) ?? []))];
        if (marks.length) candidateLanguages.set(candidate,new Set(marks));
        const reason = (source:string,term:string) => {
          const lang = languageByTerm.get(term);
          return lang ? source + '含签名标记，语种标签：' + (lang === 'zh' ? '中文' : '英文') : source + '命中：' + term;
        };
        const reasons = [...new Set([...inName.map(term => reason('文件名',term)), ...[...dirTerms].map(term => reason('所在目录',term))])];
        if (aliasOnly) {
          aliasCandidates.add(candidate);
          if (clues.signatureHint || (filenameAlias && fold(basename(name, extname(name))) === fold(filenameAlias))) promisingAliases.add(candidate);
          if (filenameAlias) reasons.push('文件名称呼命中：' + filenameAlias + '（身份待核实）');
          if (folderAlias) reasons.push('所在目录称呼命中：' + folderAlias + '（身份待核实）');
        }
        labels.set(candidate, reasons);
        candidates.set(path, candidate);
        if (fromAlias ? earlyAliases < 3 : earlyPrimary < 8) {
          if (fromAlias) earlyAliases++; else earlyPrimary++;
          const schedule = fromAlias ? aliasEarly : early;
          pending.push(schedule(active, () => verifyImage(candidate, reasons, packageCache)).catch(error => {if (!active.aborted) recordFailure(error);}));
        }
      }

      const folderPaths = new Map<string, string>();
      const folderRows = new Set<string>(), reservedRoots = new Set<string>(), packageResources = new Set<string>();
      const reservedName = (path: string) => basename(path).toLowerCase() === '_codesignature';
      stats.omittedSystemSignatureFolders = 0;
      function folderIndexRow(path: string, root: string) {
        if (folderRows.has(path)) return;
        folderRows.add(path);
        stats.folderHits++;
        const row = scopeRows[canonicalRoots.get(root)!];
        row.folderHits = (row.folderHits ?? 0) + 1;
        if (reservedName(path)) {
          reservedRoots.add(root);
          // The package boundary already excludes this index row, without opening it.
          if (relative(root,path).split(sep).slice(0,-1).some(part => bundleName.test(part))) {
            packageResources.add(path);
            stats.omittedSystemSignatureFolders = packageResources.size;
          }
        }
      }
      function collectFolder(path: string, root: string) {
        if (contentFolder(path) && matching(basename(path)).length && !bundleName.test(basename(path))) folderPaths.set(path, root);
        else reject('rejectedName', path);
      }
      const folderQuery = 'kMDItemContentTypeTree == "public.folder" && ' + byName;
      const rawNames = new Set<string>();
      function fileIndexRow(path:string,root:string) {
        if (rawNames.has(path)) return;
        rawNames.add(path);
        stats.filenameHits++;
        const row = scopeRows[canonicalRoots.get(root)!];
        row.filenameHits = (row.filenameHits ?? 0) + 1;
      }
      // Give each requested language an index result window independently.
      // A full page of one spelling must not exhaust the other language's allowance.
      const directoryGroups = scopes.flatMap(root => groups.map(group => ({root,group})));
      async function validateFolder(path: string, root: string, stop: AbortSignal) {
        const {local} = await checked(root, path, readFlags, stop, undefined, true);
        const meta = await safeMetadata(root, path, stop, packageCache);
        if (!local) throw invalidFile('unsafeFile');
        if (await blockedDirectory(path, stop, packageCache)) throw invalidFile('hiddenOrPackage');
        if (!meta.types.length) throw new SpotlightMetadataUnavailable();
        if (!meta.types.includes('public.folder')) throw invalidFile('notOpenable');
      }
      for (const root of scopes) Object.assign(scopeRows[canonicalRoots.get(root)!], {filenameHits: 0, folderHits: 0});
      // Reserve the final part of the deadline for already-discovered files.
      const discoveryStop = AbortSignal.any([active, AbortSignal.timeout(Math.max(1, Math.floor(Math.min(budget * .6, end - Date.now() - 100))))]);
      const primary = Promise.all([
        forEachLimited(directoryGroups, discoveryStop, ({root,group}) => findScoped(imageType + ' && ' + group, root, root, collectImage,
          path => fileIndexRow(path,root), rejectedPath, discoveryStop), 2),
        forEachLimited(scopes, discoveryStop, async root => {
          await forEachLimited(groups,discoveryStop,group => findScoped('kMDItemContentTypeTree == "public.folder" && ' + group,root,root,collectFolder,
            path => folderIndexRow(path,root),rejectedPath,discoveryStop),2);
          const row = scopeRows[canonicalRoots.get(root)!];
          // Recover ordinary folders crowded out by SDK/app signing resources.
          // Keep the original rows and raw counts, including ordinary homonyms.
          if (reservedRoots.has(root) && (row.folderHits ?? 0) >= perQuery)
            await findScoped(folderQuery + ' && kMDItemFSName != "_CodeSignature"cd', root, root, collectFolder,
              path => folderIndexRow(path, root), rejectedPath, discoveryStop);
        }, 1).then(async () => {
          const exactName = (path: string) => terms.some(term => fold(basename(path)) === fold(term));
          const orderedFolders = [...folderPaths].sort(([a], [b]) => Number(exactName(b)) - Number(exactName(a)) ||
            Number(reservedName(a)) - Number(reservedName(b)) || a.localeCompare(b));
          const firstByLanguage = languages.flatMap(lang => orderedFolders.filter(([path]) =>
            matching(basename(path)).some(term => languageByTerm.get(term) === lang)).slice(0,1));
          const selectedFolders = [...new Set([...firstByLanguage,...orderedFolders])];
          // Check exact directory names before other name matches can fill the scope budget.
          for (let start = 0; start < selectedFolders.length;) {
            const remaining = maxFolders - folders.size;
            if (!remaining) {capped = true; break;}
            const batch = selectedFolders.slice(start, start + Math.min(remaining, 4));
            start += batch.length;
            await forEachLimited(batch, discoveryStop, async ([path, root]) => {
              try {
                await validateFolder(path, root, discoveryStop);
                folders.add(path);
              } catch (error) {
                discoveryStop.throwIfAborted();
                rejectAccess(path, accessReason(error));
                recordFailure(error);
              }
            });
            discoveryStop.throwIfAborted();
          }
          // A person's folder may contain hundreds of unrelated pictures.
          // Reserve an indexed filename probe there as well as bounded general discovery.
          const namedSignature = nameQuery(['签名','签字','簽名','簽字','signature'], ['kMDItemFSName']);
          await forEachLimited([...folders], discoveryStop, async dir => {
            const root = scopes.find(path => withinSearchRoot(path,dir))!;
            stats.foldersScanned++;
            await Promise.all([findScoped(imageType + ' && (' + namedSignature + ')', dir, root, collectImage, rawSubtree, rejectedPath, discoveryStop),
              findScoped(imageType, dir, root, collectImage, rawSubtree, rejectedPath, discoveryStop)]);
          }, 2);
        }),
      ]).then(() => {if (discoveryStop.aborted) timedOut = true;}).catch(error => {
        active.throwIfAborted();
        if (!discoveryStop.aborted) throw error;
        timedOut = true;
      });
      async function discoverAliases() {
        if (!aliasStats) return;
        // Queue the full-name predicates first. An alias query can use at most
        // two native slots and owns separate limits for files and directories.
        await Promise.race([primary, delay(100, undefined, {signal: active})]);
        const remaining = Math.min(2400, Math.floor(budget * .4), end - Date.now() - 120);
        if (remaining < 100) {aliasStats.timedOut = true; return;}
        const stop = AbortSignal.any([active, AbortSignal.timeout(remaining)]);
        const aliasNames = '(' + nameQuery(aliases, ['kMDItemFSName']) + ')';
        const aliasStems = '(' + aliases.map(term => 'kMDItemFSName == "' + metadataLiteral(term) + '.*"cd').join(' || ') + ')';
        const aliasFiles = new Set<string>();
        const rawAliasImage = (path: string) => {aliasFiles.add(path); aliasStats.filenameHits = aliasFiles.size;};
        const dirs = new Map<string, string>();
        const aliasImage = (path: string, root: string) => collectImage(path, root, true);
        const directFolders = scopes.filter(root => contentFolder(root) && matchedSignatureAlias(basename(root), request.person));
        try {
          // A short standalone title can be crowded out by an album of similarly
          // named pictures. Reserve a basename predicate in each root.
          await forEachLimited(scopes, stop, root => findScoped(imageType + ' && ' + aliasStems, root, root,
            aliasImage, rawAliasImage, undefined, stop, aliasStats), 2);
          await forEachLimited(scopes, stop, async root => {
            await Promise.all([
              findScoped(imageType + ' && ' + aliasNames, root, root, aliasImage, rawAliasImage, undefined, stop, aliasStats),
              findScoped('kMDItemContentTypeTree == "public.folder" && ' + aliasNames, root, root, path => {
                if (contentFolder(path) && !bundleName.test(basename(path)) && matchedSignatureAlias(basename(path),request.person)) dirs.set(path,root);
              }, () => {aliasStats.folderHits++;}, undefined, stop, aliasStats),
            ]);
          }, 1);
          const eligible = new Map(directFolders.map(root => [root,root]));
          const ordered = [...dirs].sort(([a],[b]) => Number(aliases.includes(basename(b))) - Number(aliases.includes(basename(a))) || a.localeCompare(b));
          for (const [path,root] of ordered) {
            stop.throwIfAborted();
            if (eligible.size >= 4) {aliasStats.capped = true; break;}
            try {await validateFolder(path,root,stop); eligible.set(path,root);}
            catch (error) {
              stop.throwIfAborted();
              const cause = accessReason(error);
              if (cause === 'metadataFailure' || cause === 'unknown') aliasStats.errors++;
            }
          }
          if (eligible.size > 4) aliasStats.capped = true;
          await forEachLimited([...eligible].slice(0,4), stop, ([dir,root]) =>
            findScoped(imageType, dir, root, aliasImage, undefined, undefined, stop, aliasStats), 2);
          stop.throwIfAborted();
        } catch (error) {
          if (stop.aborted) aliasStats.timedOut = true;
          active.throwIfAborted();
          if (!stop.aborted) throw error;
        }
      }
      await Promise.all([primary, discoverAliases()]);
      await Promise.all(pending);
      const ordered = ranked();
      const acrossScopes = (list: Candidate[]) => [...new Set([...scopes.flatMap(root => list.filter(item => item.root === root).slice(0,1)), ...list])];
      const aliasesToVerify = acrossScopes(ordered.filter(candidate => aliasCandidates.has(candidate)));
      if (aliasesToVerify.length > 8) {
        if (aliasStats) aliasStats.capped = true; else capped = true;
      }
      const reserveLanguages = (list:Candidate[]) => {
        if (languages.length < 2) return list;
        const first = languages.flatMap(lang => list.filter(candidate => candidateLanguages.get(candidate)?.has(lang)).slice(0,1));
        return [...new Set([...first,...list])];
      };
      const mainCandidates = reserveLanguages(ordered.filter(candidate => !aliasCandidates.has(candidate)));
      if (mainCandidates.length > shortlist) capped = true;
      // The alias verification allowance is additional to the full-name shortlist.
      const included = new Set([...mainCandidates.slice(0,shortlist), ...aliasesToVerify.slice(0,8)]);
      for (const extra of ordered) if (!included.has(extra)) forget(extra.path);
      const currentDirectories = new Map<string, Promise<boolean>>();
      await forEachLimited(ordered.filter(candidate => included.has(candidate)), active, candidate =>
        verifyImage(candidate, labels.get(candidate)!, currentDirectories));

      // Publish usable paths first. Local inspection can refine a small number
      // of current hits without transmitting pixels, OCR text, or document bytes.
      const currentHits = ordered.filter(candidate => hits.has(candidate.path));
      const primaryHits = reserveLanguages(currentHits.filter(candidate => !aliasCandidates.has(candidate)));
      const aliasHits = acrossScopes(currentHits.filter(candidate => aliasCandidates.has(candidate)));
      const selectedImages = [...new Set([...primaryHits.slice(0,3), ...aliasHits.slice(0,3), ...currentHits])].slice(0,6);
      for (const candidate of [...selectedImages, ...currentHits]) {
        if (appearanceWork.size === 6) break;
        scheduleAppearance(candidate);
      }
      await Promise.all(appearanceWork.values());
      if (!primaryHits.some(candidate => hits.has(candidate.path))) {
        // -count returns a decimal only; it never returns names of unrelated files.
        type CountKey = 'scopedIndexedImages'|'scopedOtherNameHits'|'scopedIndexedItems'|'scopedUntypedImageNames';
        async function count(root: string, key: CountKey, expression: string) {
          const value = await indexCount(root, expression);
          scopeRows[canonicalRoots.get(root)!][key] = value;
          return value;
        }
        const other = '(' + byName + ' && kMDItemContentTypeTree != "public.image" && kMDItemContentTypeTree != "public.folder")';
        await forEachLimited(scopes, active, async root => {
          try {
            const [images, others] = await Promise.all([count(root, 'scopedIndexedImages', imageType), count(root, 'scopedOtherNameHits', other)]);
            if (others) await count(root, 'scopedUntypedImageNames', other + ' && (' + indexedRasterNames + ')');
            else scopeRows[canonicalRoots.get(root)!].scopedUntypedImageNames = 0;
            if (!images && !others) {
              const items = await count(root, 'scopedIndexedItems', 'kMDItemContentTypeTree == "public.item"');
              if (!builtin && !items) insufficientIndex = true;
            }
          } catch (error) {
            if (error instanceof IncompleteIndexCount) return;
            active.throwIfAborted();
            failed = true; stats.errors++;
          }
        }, 2);
        const accepted = scopeRows.filter(row => row.state === 'accepted');
        for (const key of ['scopedIndexedImages','scopedOtherNameHits','scopedIndexedItems','scopedUntypedImageNames'] as const) {
          if (accepted.length && accepted.every(row => row[key] !== undefined))
            stats[key] = accepted.reduce((sum, row) => sum + row[key]!, 0);
        }
      } else {
        // A result in one directory cannot establish index coverage in a silent sibling.
        const silent = scopes.filter(root => {
          const row = scopeRows[canonicalRoots.get(root)!];
          return !row.filenameHits && !row.folderHits && ![...hits.values()].some(hit => belowSearchRoot(root,hit.path));
        });
        await forEachLimited(silent, active, checkIndexVisibility, 2);
      }
      // A single uncapped, completed predicate already provides its exact count.
      // Multiple terms share an OR predicate, so only the individual index counts
      // can attribute results. Keep unavailable fields absent on timeout/error.
      const perTerm = stats.perTerm!;
      if (perTerm.length === 1 && !capped && !failedQueries && !timedOut && !indexGaps.size) {
        Object.assign(perTerm[0], {filenameHits: stats.filenameHits, folderHits: stats.folderHits});
      } else {
        const remaining = Math.min(1600, end - Date.now() - 150);
        if (remaining < 100) return;
        const stop = AbortSignal.any([active, AbortSignal.timeout(remaining)]);
        const byQuery = new Map<string,typeof perTerm>();
        for (const [i,row] of perTerm.entries()) {
          const expression = probes[i].query;
          const rows = byQuery.get(expression) ?? [];
          rows.push(row);
          byQuery.set(expression,rows);
        }
        const counters = [...byQuery].flatMap(([query,rows]) => (['filenameHits','folderHits'] as const).map(key => ({query,rows,key})));
        await forEachLimited(counters, stop, async ({rows,key,query}) => {
          const type = key === 'filenameHits' ? imageType : 'kMDItemContentTypeTree == "public.folder"';
          try {
            const count = await indexCount(scopes, type + ' && (' + query + ')', stop);
            for (const row of rows) row[key] = count;
          } catch { /* The optional count must not change the retrieval status. */ }
        }, 2);
      }
    }

    async function searchEmbedded(person: string, stats: EmbeddedSearchDiagnostics) {
      const types = {pdf: 'com.adobe.pdf', docx: 'org.openxmlformats.wordprocessingml.document', doc: 'com.microsoft.word.doc'};
      const containers = '(' + Object.values(types).map(type => 'kMDItemContentTypeTree == "' + type + '"').join(' || ') + ')';
      const fields = ['kMDItemFSName','kMDItemTitle','kMDItemTextContent'];
      const owner = '(' + nameQuery([person], fields) + ')';
      const signature = '(' + nameQuery(['签名','签字','簽名','簽字','signature','signed by'], fields) + ')';
      const found = new Map<string, {root: string; priority: number; format: keyof typeof types}>();
      const maxDocuments = 12;
      const rejected = new Set<string>();
      const reject = (path: string) => {rejected.add(path); stats.rejected = rejected.size;};
      await stage(Math.min(3500, budget * .35), stop => forEachLimited(scopes, stop, async root => {
        await Promise.all([true, false].map(strict => findScoped(containers + ' && ' + owner + (strict ? ' && ' + signature : ''), root, root, path => {
          const format = extname(path).slice(1).toLowerCase();
          if (format !== 'pdf' && format !== 'docx' && format !== 'doc') {reject(path); return;}
          const priority = Number(strict) * 4 + Number(imageSearchPersonMatch(basename(path), person)) * 2 + Number(format !== 'doc');
          if ((found.get(path)?.priority ?? -1) < priority) found.set(path, {root, format, priority});
          stats.documentsFound = found.size;
        }, undefined, reject, stop)));
      }, 2));

      const represented = new Set([...found.values()].map(candidate => candidate.root));
      await forEachLimited(scopes.filter(root => !represented.has(root)), active, checkIndexVisibility, 2);
      const ordered = [...found].sort((a,b) => b[1].priority - a[1].priority || a[0].localeCompare(b[0]));
      if (ordered.length > maxDocuments) capped = true;
      const firstInScope = scopes.flatMap(root => ordered.filter(([, candidate]) => candidate.root === root).slice(0, 1));
      const shortlist = [...new Set([...firstInScope, ...ordered])].slice(0, maxDocuments);
      await forEachLimited(shortlist, active, async ([path, {root, format}]) => {
        try {
          const {stat, local} = await checked(root, path, readFlags, active);
          const meta = await safeMetadata(root, path, active, packageCache);
          if (!local || !canOpen(path, stat, meta) || !meta.types.includes(types[format])) {reject(path); return;}
          if (stat.size > embeddedSignatureByteLimit) {stats.unsupported++; stats.limited++; return;}
          const key = identity(stat);
          const sameFile = (actual: Stats) => actual.isFile() && actual.nlink === 1 && identity(actual) === key &&
            actual.ctimeMs === stat.ctimeMs && actual.size === stat.size;
          const data = await readFileVersion(path, stat, embeddedSignatureByteLimit, active);
          if (!data) {stats.unsupported++; stats.limited++; return;}
          active.throwIfAborted();
          stats.inspected++;
          const evidence = await inspectEmbeddedSignature({data, format, person, signal: active});
          active.throwIfAborted();
          if (evidence.limited) stats.limited++;
          if (evidence.status === 'unsupported') {stats.unsupported++; return;}
          if (evidence.level === 'none') return;
          // Source IDs and clues refer only to the same accessible file version.
          const currentMeta = await safeMetadata(root, path, active, new Map());
          const current = await checked(root, path, readFlags, active, key);
          if (!sameFile(current.stat) || !current.local || !currentMeta.types.includes(types[format]) || !canOpen(path, current.stat, currentMeta))
            throw changedFile();
          active.throwIfAborted();
          const localized = evidence.level === 'signature_image_clue';
          if (localized) stats.matched++; else stats.unconfirmed++;
          const location = evidence.location && evidence.unit ? '第 ' + evidence.location + (evidence.unit === 'page' ? ' 页' : ' 段') : '';
          const reason = localized ? '目标姓名与签署图像线索出现在同一处，需人工辨认。' :
            evidence.level === 'person_and_signature' ? '文档内有目标姓名与签署线索，尚未定位签名图像。' : '文档内出现目标姓名，尚未定位签名图像。';
          const entry = {path, root, identity: key, ctimeMs: stat.ctimeMs};
          const hit = fileHit(entry, stat, [location ? location + '：' + reason : reason], '', '文档内签名线索');
          hit.embedded_signature = {level: evidence.level, limited: evidence.limited,
            ...(evidence.location && evidence.unit && {location: evidence.location, unit: evidence.unit})};
          const quality = localized ? 3 : evidence.level === 'person_and_signature' ? 2 : 1;
          const candidate = {root, path, quality, position: candidates.size, content: new Map<string,string[]>(),
            file: {entry, stat, openable: true, title: ''}};
          candidates.set(path, candidate);
          remember(candidate, entry, hit);
        } catch (error) {
          active.throwIfAborted();
          reject(path);
          const e = error as NodeJS.ErrnoException & {status?: number};
          if (e.status !== 404 && e.status !== 409 && !['ENOENT','ENOTDIR','ELOOP'].includes(e.code ?? '')) {stats.errors++; failed = true;}
        }
      }, 2);
    }

    const subjectPhrases = topics.filter(term => phrases.includes(term));
    function inTitle(path: string, title: string, term: string) {
      const literal = fold(term), phrase = titleProbes.get(term)?.phrase;
      return !!(observedTitleTerm(fold(basename(path)), literal, phrase) || observedTitleTerm(fold(title), literal, phrase));
    }
    // A punctuated index match can still be awaiting its first visible excerpt.
    const eligiblePdf = (c: Candidate) => c.file?.openable && c.file.stat.size <= pdfBytes && /\.pdf$/iu.test(c.path) &&
      (hits.has(c.path) || c.examined === c.content.size && needsLiteralProof(c));
    const subjectPdf = (files: Candidate[]) => files.find(c => eligiblePdf(c) &&
      subjectPhrases.some(term => inTitle(c.path, c.file!.title, term)));
    function selectedPdfs() {
      const files = ranked().filter(eligiblePdf);
      const pending = files.filter(needsLiteralProof).slice(0, 2);
      const representatives = scopes.flatMap(root => files.find(c => c.root === root) ?? []);
      const priority = [files.find(c => c.priorityPhrase), subjectPdf(files)].filter((c): c is Candidate => !!c);
      return [...new Set([...priority, ...pending, ...files.slice(0, 3), ...representatives, ...files])];
    }

    const scannedPdfs = new Set<Candidate>();
    let pdfMs = 3000;
    let publishProtected: ((signal: AbortSignal) => Promise<void>) | undefined;
    async function pdfStage(work: (signal: AbortSignal) => Promise<void>) {
      if (pdfMs < 1) return;
      const started = performance.now();
      try { await stage(Math.min(pdfMs, end - Date.now()), work); }
      finally { pdfMs -= performance.now() - started; }
    }
    async function verifyPdfPhrases(files: Candidate[], prepare = false) {
      const chosen = files.filter(c => !scannedPdfs.has(c)).slice(0, 6 - scannedPdfs.size);
      if (chosen.length) await pdfStage(stop => scan(chosen, stop, prepare));
    }

    async function scan(chosen: Candidate[], stop: AbortSignal, prepare: boolean) {
      const folders = new Map<string, Promise<boolean>>();
      await forEachLimited(chosen, stop, async candidate => {
        scannedPdfs.add(candidate);
        const {entry, stat: original} = candidate.file!;
        const recheck = async (cache: Map<string, Promise<boolean>>, checkSignal: AbortSignal) => {
          const {stat, local} = await checked(entry.root, entry.path, readFlags, checkSignal, entry.identity);
          if (stat.ctimeMs !== original.ctimeMs || stat.size !== original.size) throw changedFile();
          const meta = await safeMetadata(entry.root, entry.path, checkSignal, cache);
          if (local && canOpen(entry.path, stat, meta) && meta.types.includes('com.adobe.pdf')) return meta;
          forget(candidate.path);
        };
        try {
          const checkedMeta = await recheck(folders, stop);
          if (!checkedMeta) return;
          const probes = [...new Set([...(candidate.priorityPhrase && phrases.includes(candidate.priorityPhrase) ? [candidate.priorityPhrase] : []),
            ...phrases.filter(term => candidate.content.get(term)?.length === 0), ...phrases])];
          // The PDF reader returns one visible excerpt. Once the subject is in this
          // title, look for complementary evidence before repeating it on page one.
          const titleTerms = new Set(probes.filter(term => inTitle(entry.path, checkedMeta.title, term)));
          if (subjectPhrases.some(term => titleTerms.has(term))) {
            const detail = (term: string) => !titleTerms.has(term) && (titleProbes.get(term)?.prime ||
              patterns(term).words.length >= 2 || /\p{Script=Han}{4}/u.test(term));
            probes.sort((a, b) => Number(!!detail(b)) - Number(!!detail(a)));
          }
          const match = await schedule(stop, () => pdfPhrase(entry, original, probes, titleProbes, stop));
          stop.throwIfAborted();
          if (!match) return;
          const publishMatch = async (checkSignal: AbortSignal) => {
            const meta = await recheck(new Map(), checkSignal);
            checkSignal.throwIfAborted();
            if (!meta) return;
            const reasons = (hits.get(candidate.path)?.reasons ?? []).filter(reason => !reason.startsWith('标题：'));
            const title = '标题：' + meta.title;
            if (meta.title && fold(meta.title) !== fold(basename(entry.path))) reasons.push(title);
            reasons.unshift('PDF 第 ' + match.page + ' 页正文短语：' + match.term);
            remember(candidate, entry, fileHit(entry, original, reasons, match.snippet, 'PDF 正文片段'));
          };
          if (prepare) publishProtected = publishMatch;
          else await publishMatch(stop);
        } catch (error) {
          if (stop.aborted) return;
          const fail = error as NodeJS.ErrnoException & {status?: number};
          if (fail.status === 404 || fail.status === 409 || ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(fail.code ?? '')) forget(candidate.path);
        }
      }, 1);
    }

    try {
      const paths = await untilAbort(Promise.all(roots.map(async (root, i) => {
        const row = scopeRows[i];
        try {
          if (!safeSearchPathSyntax(root)) {row.state = 'rejected'; return;}
          if (process.platform === 'win32') {
            const flags = await readFlags([root],active);
            if (flags.some(f => f.hidden || f.alias || f.bundle || f.dataless)) {row.state = 'rejected'; return;}
          }
          if (!(await lstat(root)).isDirectory()) {row.state = 'rejected'; return;}
          const path = await realpath(root);
          if (!safeSearchPathSyntax(path) || path.split(sep).some(p => p.startsWith('.') || bundleName.test(p)) || [...canonicalRoots.keys()].some(dir => sameSearchPath(dir,path))) {row.state = 'rejected'; return;}
          canonicalRoots.set(path, i);
          return path;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') row.state = 'missing';
          else {row.state = 'rejected'; failed = true;}
        }
      })), active);
      const unique = [...new Set(paths.filter((p): p is string => !!p))];
      // Never pick a nested root as a shorter route around its outer scope's
      // hidden/package checks. Exclude it even if the outer root is rejected.
      const outer = unique.filter(path => !unique.some(other => belowSearchRoot(other,path)));
      for (const path of unique) if (!outer.includes(path)) scopeRows[canonicalRoots.get(path)!].state = 'rejected';
      const accepted = new Set<string>(), pendingMetadata = new Set<string>();
      async function checkScope(path: string, stop: AbortSignal) {
        const row = scopeRows[canonicalRoots.get(path)!];
        try {
          const flags = await readFlags([path],stop);
          if (flags.some(f => f.hidden || f.alias || f.bundle || f.dataless)) {row.state = 'rejected'; return;}
          if (!(await lstat(path)).isDirectory() || !sameSearchPath(await realpath(path),path)) {row.state = 'rejected'; return;}
          if (await blockedDirectory(path, stop, packageCache)) {
            row.state = 'rejected'; return;
          }
          if (!stop.aborted) {accepted.add(path); row.state = 'accepted';}
        } catch (error) {
          if (stop.aborted) return;
          if (error instanceof SpotlightMetadataUnavailable) {pendingMetadata.add(path); row.state = 'metadataUnavailable';}
          else {row.state = 'rejected'; failed = true;}
        }
      }
      await stage(budget * .2, async stop => {
        await forEachLimited(outer, stop, path => checkScope(path, stop));
        // mds can restart between retrieval rounds. Revalidate only roots whose
        // metadata read failed. Never remember an old package or visibility decision.
        for (const waitMs of [200, 600, 900]) {
          if (!pendingMetadata.size) break;
          await delay(waitMs, undefined, {signal: stop});
          const retry = [...pendingMetadata];
          pendingMetadata.clear();
          diagnostics.rootMetadataRetries++;
          await forEachLimited(retry, stop, path => checkScope(path, stop));
        }
      });
      scopes.push(...outer.filter(path => accepted.has(path)));
      if (!scopes.length && pendingMetadata.size) return {hits: [], state: 'unavailable', ...recovery(),
        reason: 'Spotlight 暂时无法读取搜索目录的元数据，本轮没有进入文件发现。'};
      if (pendingMetadata.size || ((imageSearch || embedded || builtin) && scopes.length < roots.length)) failed = true;
      if (!scopes.length && !timedOut) return {hits: [], state: 'unavailable', ...recovery(), reason: 'Spotlight 没有可访问的搜索目录。'};
      if (!scopes.length) return {hits: [], state: 'partial', ...recovery(), reason: '未能在时限内检查 Spotlight 搜索目录。'};
      if (embedded) {
        await untilAbort(searchEmbedded(embedded.person, embedded.diagnostics), active);
        return finished();
      }
      if (imageSearch) {
        await untilAbort(searchImages(imageSearch),active);
        return finished();
      }
      if (namesOnly) {
        // Keep distinctive undecomposed clues ahead of generic single words.
        const phrases = terms.filter(term => /\S\s+\S|\p{Script=Han}{3}/u.test(term));
        const preferred = (phrases.length ? phrases : terms).slice(0, 4);
        await untilAbort(discover([{expression: nameQuery(preferred, ['kMDItemFSName', 'kMDItemTitle'])}], active), active);
        return {hits: [], state: 'complete'}; // The caller consumed the verified batches.
      }
      narrowed = plan.narrowed;
      const documentOnly = (query: Query): Query => ({...query, expression: '(' + query.expression + ') && (' + indexedDocuments + ')'});
      const [strongestBody, ...moreBodies] = plan.bodies;
      // Share the existing first-pass document query. Author and body predicates
      // keep their literal spelling, and the unrestricted name query stays narrow.
      // FSName does not reliably interpret interior globs spanning filename
      // separators. Require the prefixes in the same field, then check adjacency locally.
      const documentNames = [plan.first.expression, ...[...titleProbes.values()].flatMap(probe =>
        ['kMDItemFSName', 'kMDItemTitle'].map(field => {
          const anchors = probe.prefixes.map(prefix => field + ' == ' + patterns(prefix).exact);
          if (probe.prime) anchors.unshift('(' + ["'",'′'].map(mark =>
            field + ' == ' + patterns(probe.prime + mark).exact).join(' || ') + ')');
          return '(' + anchors.join(' && ') + ')';
        }))].join(' || ');
      const first = intent?.preferDocuments
        ? [documentOnly(priorityPhrase ?? strongestBody), documentOnly({expression: documentNames}), plan.first]
        : [plan.first, strongestBody];
      await stage(budget * .4, stop => discover(first, stop, true));
      // Verify the most promising indexed document immediately, even if an
      // unrelated name search timed out or filled its page with code files.
      const orderedEarly = ranked();
      const earlyDocs = intent?.preferDocuments
        ? orderedEarly.filter(c => c.content.size && documentName.test(c.path)).slice(0, 4) : [];
      const protectedEarly = phrases.length ? orderedEarly.find(c => c.priorityPhrase && /\.pdf$/iu.test(c.path)) : undefined;
      const early = [...new Set([...(protectedEarly ? [protectedEarly] : []), ...earlyDocs, ...orderedEarly])].slice(0, earlySlots);
      await stage(budget * .2, stop => verify(early, stop));
      // Start the literal predicate's best eligible PDF before broad discovery can
      // consume the clock. Its result is published only after fresh final checks.
      const protectedPdf = phrases.length ? early.find(c => c.priorityPhrase && eligiblePdf(c)) : undefined;
      const preparation = protectedPdf ? verifyPdfPhrases([protectedPdf], true) : undefined;
      void preparation?.catch(() => {}); // A caller/deadline can abort during the concurrent discovery.
      const plentyOfNames = hits.size >= earlySlots;
      const later: Query[] = intent?.preferDocuments ? [strongestBody, ...moreBodies] : moreBodies;
      if (plan.fallback && !plentyOfNames) later.push(plan.fallback);
      else if (plan.fallback) narrowed = true;
      if (failedQueries && !completedQueries && !candidates.size) {
        // A disconnected index may reject every first-pass query. Give it a
        // chance to reconnect and retry only names in freshly checked scopes.
        await stage((end - Date.now()) * .5, async stop => {
          await delay(200, undefined, {signal: stop});
          accepted.clear();
          packageCache.clear();
          await forEachLimited(scopes, stop, path => checkScope(path, stop));
          const allowed = scopes.filter(path => accepted.has(path));
          scopes.splice(0, scopes.length, ...allowed);
          if (!scopes.length) return;
          diagnostics.filenameFallback = true;
          await discover([{expression: nameQuery(terms.slice(0, 4), ['kMDItemFSName'])}], stop);
        });
      } else await stage((end - Date.now()) * .5, stop => discover(later, stop));
      const ordered = ranked(), body = ordered.filter(c => c.content.size);
      body.sort((a, b) => wordCount(b) - wordCount(a) || b.content.size - a.content.size);
      // Reserve verification slots across scopes and for the specifically
      // requested document types. General file searches keep their own order.
      const firstInScope = scopes.flatMap(root => body.find(c => c.root === root) ?? []);
      const documents = intent?.preferDocuments ? body.filter(c => documentName.test(c.path)).slice(0, 4) : [];
      const priority = [...body.filter(needsLiteralProof).slice(0, 2), ...documents, ...firstInScope, ...body.slice(0, 4)];
      const enough = plentyOfNames || earlyDocs.some(c => hits.has(c.path) && strongDocument(c));
      const remaining = enough ? ordered.filter((c, index) => index < earlySlots || c.content.size || c.quality === 3 ||
        intent?.preferDocuments && documentName.test(c.path)) : ordered;
      if (remaining.length < ordered.length) capped = true;
      // A directory can become a package between discovery passes.
      packageCache.clear();
      const finalList = [...new Set([...priority, ...remaining])];
      const canCheckPdfs = phrases.length > 0;
      const subject = canCheckPdfs ? protectedPdf ?? finalList.find(c => c.priorityPhrase && eligiblePdf(c)) ?? subjectPdf(finalList) : undefined;
      // Check a known subject alongside the remaining files. Its own identity
      // and permissions must pass this round's inspection before it can publish.
      async function verifySubject(candidate: Candidate) {
        await verify([candidate], active);
        if (candidate === protectedPdf) {
          await preparation;
          if (publishProtected) {
            try { await pdfStage(publishProtected); }
            catch (error) {
              active.throwIfAborted();
              const fail = error as NodeJS.ErrnoException & {status?: number};
              if (fail.status === 404 || fail.status === 409 || ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(fail.code ?? '')) forget(candidate.path);
              else failed = true;
            }
          }
        } else if (eligiblePdf(candidate)) await verifyPdfPhrases([candidate]);
      }
      await untilAbort(Promise.all([subject && verifySubject(subject), verify(finalList.filter(c => c !== subject), active)]), active);
      if (canCheckPdfs) await verifyPdfPhrases(selectedPdfs());
    } catch (error) {
      signal?.throwIfAborted();
      if (!deadline.aborted) throw error;
      timedOut = true;
    }
    signal?.throwIfAborted();
    return finished();

    function finished(): SpotlightSearchResult {
      const ordered = ranked().flatMap(candidate => hits.get(candidate.path) ?? []);
      if (imageDiagnostics?.appearance) {
        const appearance = imageDiagnostics.appearance;
        appearance.notInspected = ordered.filter(hit => !inspectedImages.has(hit.path)).length;
        appearance.unavailable = Math.max(0, appearance.attempted - appearance.inkLike - appearance.other);
      }
      if (failed && !completedQueries && !ordered.length && !timedOut) return {hits: [], state: 'unavailable', ...recovery(), reason: diagnostics.filenameFallback
        ? 'Spotlight 未能完成常规查询和文件名回退查询。' : 'Spotlight 未能完成文件查询。'};
      const reasons = [
        indexGaps.has('scan') && '内置索引尚未覆盖全部可访问目录。',
        indexGaps.has('content') && '部分文件的正文或文档元数据尚未纳入内置索引。',
        indexGaps.has('limit') && '内置索引达到本次扫描或提取上限。',
        timedOut && '部分 Spotlight 查询或文件验证未在时限内完成。',
        !!imageDiagnostics?.appearance?.notInspected && '部分已返回图片尚未进行外观分析。',
        ordered.some(hit => hit.signature_image?.alias && inspectedImages.has(hit.path) && hit.signature_image.appearance === 'unavailable')
          && '部分称呼图片的外观无法判读。',
        imageDiagnostics?.aliasSearch?.timedOut && '称呼查询未在时限内完成。',
        imageDiagnostics?.aliasSearch?.capped && '称呼查询仅核验了优先候选。',
        !!imageDiagnostics?.aliasSearch?.errors && '部分称呼查询或元数据核验失败。',
        insufficientIndex && '部分搜索目录在 Spotlight 中没有可见索引条目，无法确认覆盖。',
        !!embedded?.diagnostics.limited && '部分文档受格式、大小或核验范围限制。',
        capped && '本轮仅验证了优先候选，其他索引结果未全部检查。',
        narrowed && '部分扩展线索仅用于文件名或元数据检索。',
        failed && '部分 Spotlight 查询或文件信息读取失败。',
        diagnostics.filenameFallback && '已另行尝试文件名查询，未补足正文覆盖。',
      ].filter(Boolean);
      const state = reasons.length ? 'partial' : 'complete';
      if (diagnostics.rootMetadataRetries) reasons.push('已重试读取搜索目录元数据。');
      if (reasons.length) return {hits: ordered, state, reason: reasons.join(''), ...recovery()};
      return {hits: ordered, state: 'complete', ...recovery()};
    }
  }

  async function searchEmbeddedSignatures(person: string, signal?: AbortSignal) {
    const diagnostics: EmbeddedSearchDiagnostics = {roots: rootDiagnostics(), documentsFound: 0, inspected: 0, matched: 0,
      unconfirmed: 0, unsupported: 0, limited: 0, rejected: 0, errors: 0, capped: false, timedOut: false};
    signal?.throwIfAborted();
    if (!imageSearchPersonMatch(person.trim(), person)) return {state: 'complete' as const, hits: [], diagnostics};
    const {state,hits,reason} = await runSearch([person], signal, undefined, false, {person: person.trim(), diagnostics});
    return {state, hits, ...(reason && {reason}), diagnostics};
  }

  function searchWithStatus(input: string[], signal?: AbortSignal, intent?: SpotlightIntent) {
    return runSearch(input, signal, intent, false);
  }

  async function searchNames(terms: string[], signal: AbortSignal, onHits: (hits: SearchHit[]) => void) {
    await runSearch(terms, signal, {onHits}, true);
  }

  async function search(input: string[], signal?: AbortSignal) {
    const result = await searchWithStatus(input, signal);
    if (result.state === 'unavailable') throw new Error(result.reason);
    return result.hits;
  }

  async function resolveId(id: string, signal: AbortSignal) {
    const entry = entries.get(id);
    if (!available || !entry) throw invalidFile();
    try {
      await checked(entry.root, entry.path, readFlags, signal, entry.identity);
      const meta = await safeMetadata(entry.root, entry.path, signal, new Map()).catch(async error => {
        if (error instanceof SpotlightMetadataUnavailable) {
          // mdls can fail both on a service restart and when a file disappears
          // mid-read. A fresh identity check preserves real removal/replacement.
          const {stat} = await checked(entry.root, entry.path, readFlags, signal, entry.identity);
          if (stat.ctimeMs !== entry.ctimeMs) throw changedFile();
        }
        throw error;
      });
      const {stat,local} = await checked(entry.root, entry.path, readFlags, signal, entry.identity);
      return {entry, stat, meta, local};
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SpotlightMetadataUnavailable || (error as {status?: number}).status === 409) throw error;
      throw invalidFile();
    }
  }

  async function selected(id:string,mtime:number,signal:AbortSignal) {
    const file=await resolveId(id,signal);
    if(file.stat.mtimeMs/1000!==mtime || file.stat.ctimeMs!==file.entry.ctimeMs) throw changedFile();
    return file;
  }

  async function verifyQualifier(id:string,query:string,mtime:number,signal:AbortSignal,startPage=1,probe?:string):Promise<FileSearchQualifierVerification> {
    signal.throwIfAborted();
    const term=fileSearchQualifier(query);
    if(!term) return {status:'unconfirmed',evidence:'没有可在本机核验的显式限定词。'};
    if(probe!==undefined && (!standaloneCorrection(probe) || fileSearchQualifier(probe)!==term))
      return {status:'unconfirmed',evidence:'定向核验词与原查询的独立限定词不一致。'};
    const deadline=AbortSignal.timeout(4500),stop=AbortSignal.any([signal,deadline]);
    try {
      const {entry,stat,meta,local}=await selected(id,mtime,stop);
      if(!local || !canOpen(entry.path,stat,meta) || extname(entry.path).toLowerCase()!=='.pdf' ||
        !meta.types.includes('com.adobe.pdf') || stat.size>pdfBytes)
        return {status:'unconfirmed',evidence:'仅支持核验当前可打开、不超过 8 MiB 的本机 PDF。'};
      const spec={term:probe??term,pattern:probe ? leaderCorrectionPattern(term) : fileQualifierPattern(term),prime:true,focused:!!probe};
      const scan=await schedule(stop,()=>scanPdf(entry,stat,[spec],stop,8,startPage));
      if(!scan) return {status:'unconfirmed',evidence:'本机 PDF 阅读器未能完成本次有界正文核验。'};
      const current=await selected(id,mtime,stop);
      if(!current.local || !canOpen(entry.path,current.stat,current.meta) || !current.meta.types.includes('com.adobe.pdf')) throw changedFile();
      const range={checkedFrom:startPage,checkedThrough:scan.checkedThrough,...(scan.textCoverage && {textCoverage:scan.textCoverage})};
      const hit=scan.match;
      if(hit) return {status:'matched',...range,page:hit.page,phrase:hit.phrase,snippet:hit.snippet,evidence:'PDF 第 '+hit.page+' 页：'+hit.snippet};
      const where=startPage===1?'前 '+scan.checkedThrough+' 页':'第 '+startPage+' 至 '+scan.checkedThrough+' 页';
      return {status:'unconfirmed',...range,...(!scan.referenceSection && scan.checkedThrough<scan.totalPages && {nextPage:scan.checkedThrough+1}),
        evidence:'已检查 PDF '+where+'，每页最多 8192 个字符，未核实所述限定词。'+
          (scan.textCoverage==='no_text'?'这些页没有可检索文字。':scan.textCoverage==='limited_text'?'部分页面文字缺失或超过字符上限。':'')+
          (scan.referenceSection?'核验到参考文献处截止。':'')};
    } catch(error) {
      signal.throwIfAborted();
      if(deadline.aborted) return {status:'unconfirmed',evidence:'未能在时限内完成 PDF 限定词核验。'};
      throw error;
    }
  }

  function verifyLeaderQualifier(id:string,query:string,mtime:number,signal:AbortSignal,startPage:number,probe:string) {
    // An absent term must not select the legacy automatic phrase check.
    return verifyQualifier(id,query,mtime,signal,startPage,typeof probe==='string'?probe:'');
  }

  async function verify(id:string, phrase:string, mtime:number):Promise<FileSearchVerification> {
    const signal=AbortSignal.timeout(5000);
    const {entry,stat,meta,local}=await selected(id,mtime,signal);
    if(!local || !canOpen(entry.path,stat,meta)) return {status:'unconfirmed',evidence:'此文件当前不能在本机直接读取正文。'};
    const ext=extname(entry.path).toLowerCase(), probe=primeTopic(phrase);
    let result:FileSearchVerification;
    if(ext==='.pdf' && meta.types.includes('com.adobe.pdf')){
      if(stat.size>pdfBytes) return {status:'unconfirmed',evidence:'当前仅支持核对不超过 8 MiB 的本机 PDF。'};
      const probes=new Map<string,TitleProbe>();
      if(probe) probes.set(phrase,probe);
      const hit=await schedule(signal,()=>pdfPhrase(entry,stat,[phrase],probes,signal));
      result=hit ? {status:'matched',page:hit.page,evidence:'PDF 第 '+hit.page+' 页：'+hit.snippet}
        : {status:'unconfirmed',evidence:'未能在 PDF 前两页的可见文字中核实这段短语。'};
    }else if(textTypes.has(ext)){
      const body=await preview(entry,stat);
      const word='[\\p{Script=Latin}\\p{Script=Greek}\\p{M}\\p{N}_]';
      const starts=/^[\p{Script=Latin}\p{Script=Greek}\p{N}_]/u.test(phrase)?'(?<!'+word+')':'';
      const ends=/[\p{Script=Latin}\p{Script=Greek}\p{N}_]$/u.test(phrase)?'(?!'+word+')':'';
      const pattern=probe?.phrase??new RegExp(starts+literalBodyPattern(phrase.normalize('NFC'))+ends,'iu');
      const text=body?.text.normalize('NFC'), hit=text?pattern.exec(text):undefined;
      result=hit && text ? {status:'matched',evidence:'本机文本片段：'+text.slice(Math.max(0,hit.index-48),hit.index+hit[0].length+64).replace(/\s+/gu,' ').trim().slice(0,240)}
        : {status:'unconfirmed',evidence:'未能在 UTF-8 文本前 24 KiB 内核实这段短语。'};
    }else return {status:'unconfirmed',evidence:'当前支持核对本机文本和 PDF 的正文，此格式尚不支持。'};
    const current=await selected(id,mtime,signal);
    if(!current.local || !canOpen(entry.path,current.stat,current.meta) ||
       (ext==='.pdf' && !current.meta.types.includes('com.adobe.pdf'))) throw changedFile();
    return result;
  }

  async function detail(id: string): Promise<SearchDetail> {
    const {entry, stat, meta} = await resolveId(id, AbortSignal.timeout(4000));
    const chunks: SearchDetail['chunks'] = [];
    if (meta.title) chunks.push({label: '标题', text: meta.title});
    if (meta.authors.length) chunks.push({label: '作者', text: meta.authors.join('、')});
    const content = await preview(entry, stat);
    if (content?.text) chunks.push({label: '文件正文', text: content.text});
    if (!content) chunks.push({label: '原文', text: platform === 'darwin' ? '可在 Finder 中查看此文件。' : '可在系统文件管理器中查看此文件。'});
    return {name: basename(entry.path), path: entry.path, chunks, limited: content?.limited ?? false};
  }

  async function action(id: string, action: 'open' | 'reveal'): Promise<void> {
    const signal = AbortSignal.timeout(5000);
    const {entry, stat, meta, local} = await resolveId(id, signal);
    if (action !== 'open' && action !== 'reveal') throw invalidFile();
    if (stat.ctimeMs !== entry.ctimeMs) throw changedFile();
    if ((!local && platform === 'win32') || !safeSearchPathSyntax(entry.path) || (action === 'open' && !canOpen(entry.path,stat,meta)) ||
        (process.platform === 'win32' && unsafeSearchFileName(basename(entry.path)))) {
      const message = platform === 'darwin' ? '此文件当前无法执行该 Finder 操作。' : '此文件当前无法执行该文件管理器操作。';
      throw Object.assign(new Error(message), {status:403});
    }
    if (injected) await schedule(signal,() => injected('/usr/bin/open',action === 'reveal' ? ['-R',entry.path] : [entry.path],signal));
    else await dispatchSearchAction(action,entry.path,signal);
  }
  return {available, ...(injected ? {} : {backend:'butler-index' as const}), ...(builtin && {close: builtin.close}), search, searchNames, searchWithStatus,
    searchEmbeddedSignatures, detail, action, verify, verifyQualifier, verifyLeaderQualifier};
}
