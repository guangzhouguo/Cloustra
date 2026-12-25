import {basename, extname, isAbsolute} from 'node:path';
import {managedFileType} from '../shared/file-manager.js';
import type {FileSearchReviewInput, SearchHit, SignatureLanguage} from '../shared/unified-search.js';

const segmenter = new Intl.Segmenter('zh', {granularity: 'word'});
const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// Keep punctuation inside Latin identifiers and bracketed literals while segmenting adjacent CJK separately.
const tokenPattern = /\[[\p{L}\p{M}\p{N}_.+#%*?-]+\]|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+|[*?]*\.?[\p{L}\p{N}_](?:&(?=[\p{Script=Latin}\p{N}])|(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{M}\p{N}_.'′+#%*?\[\]-])*/gu;
const stopWords = new Set(`a an the and or of to for from on with by in at as is was are were that those this which i me my we you it can could would please help find search look looking locate show get open about called named written saved downloaded remember some something related containing contains author titled up somewhere had have do does did previously recently think maybe perhaps possibly probably apparently seems seemed quite recall vaguely published publication might can't cannot don't really name came come one somewhere roughly
 请 请问 麻烦 帮 帮忙 我 我想 给 替 找 找出 找到 找找 查 查找 搜 搜出 搜索 检索 下 一下 看 看看 记得 记不清 名字 名为 名叫 叫 做 写 写的 写过 作者 教授 老师 里 下载 保存 之前 以前 本机 电脑 里面 我在 台 上 中 一些 少许 怎么 介绍 讨论 谈 读 过的 存 想 不 起来 完整 标题 名 记 不清 说 可能是 大概是 好像是 似乎 似乎是 貌似 貌似是 好象 有没有 记不住 记不起 不记得 清楚 来自 记不太清 不太清 太清 不太 清 印象 印象里 记忆中 说是 补充 线索 带有 包含 讲 讲的 关于 有关 相关 有点 像 可能 应该 好像 大概 是 有 了 在 过 的 和 或 与 及 跟 这 那 这个 那个 这份 那份 这篇 那篇 一份 一篇 一个 一 本 篇 份 个 吗 呢 吧 帮我 の を に で と`.trim().split(/\s+/u));
// File categories help when requested on their own, but identify very little within a topical query.
const categories = new Set(`file files document documents paper papers article articles report reports note notes pdf pdfs doc docx txt 文件 文档 文献 资料 材料 论文 文章 报告 笔记`.split(' '));

const documentRequest = /\b(?:papers?|articles?|thes(?:is|es)|journals?|reports?|documents?|pdfs?)\b|论文|文献|文章|报告|文档|期刊/iu;
export function wantsSearchDocument(query: string): boolean {
  return documentRequest.test(normalized(query));
}

const signatureWord = /[签簽][名字章]|手[签簽]|[亲親][笔筆]署名|\b(?:(?:e-?)?signatures?|autographs?)\b/iu;
const signatureImageCue = /(?:一|两|兩|几|幾|数|數|这|這|那|找|\d+)\s*[张張]|[图圖][片像檔档]|[签簽][名章字][图圖照]|照片|\b(?:images?|pictures?|photos?|bitmaps?|scans?|png|jpe?g|svg|webp|heic|tiff?)\b/iu;
const documentOrCertificate = /文件[签簽]名|文[档檔]|[证證][书書]|合同|[协協][议議]|[论論]文|表格|表[单單]|申[请請]表|代[码碼]|[软軟]件包|公[钥鑰]|私[钥鑰]|密[钥鑰]|算法|加密|[验驗][签簽]|函数|函數|方法[签簽]名|数字[签簽]名|數位簽章|\b(?:pdfs?|docx?|documents?|certificates?|contracts?|agreements?|cryptographic|cryptography|code[- ]signing|algorithms?|checksum|hash|keys?|gpg|pgp|api|functions?|methods?|openssl|docusign)\b/iu;
const signatureOperation = /(?:生成|制作|製作|绘制|繪製|设计|設計|添加|插入|删除|刪除|伪造|偽造|模仿|粘贴|貼上|贴上|[签簽]署(?!人)|[验驗][证證]|如何|怎么|怎麼|教程|平台|有效[性吗嗎]|[签簽]名(?:流[程]|服[务務]|接口))|\b(?:create|make|draw|add|insert|delete|forge|generate|design|apply|sign|verify|validate|tutorial|how to|set up)\b/iu;

export function wantsSignatureImage(query: string) {
  const text = normalized(query).replace(/(?:不要|排除|不含)\s*(?:PDF|文[档檔]|合同)|(?:excluding |except |not (?:a |an )?)(?:pdfs?|documents?)\b/giu, '');
  if (!signatureWord.test(text) || documentOrCertificate.test(text) || signatureOperation.test(text)) return false;
  if (signatureImageCue.test(text)) return true;
  if (/法律|法[规規]|政策|格式|技[术術]|原理|[标標][准準]|方案|[认認][证證]|教程|指[南引]|[规規][则則]|[规規][范範]|效力|[样樣]例|模板|[说說]明|合法|[费費]用|公司|[组組][织織]|\b(?:polic(?:y|ies)|laws?|standards?|formats?|tutorials?|templates?|guides?|documentation|service|company|validity|legal)\b/iu.test(text)) return false;
  // DSH identifies the actual owner. An ordinary search for signature formats or
  // policy must not get routed to an image-only workflow that requires a person.
  const lookup = /^(?:(?:[请請](?:帮我|幫我)?|帮我|幫我|帮忙|幫忙|我想|我要|[为為]我|麻[烦煩]|[查搜]找|[查搜][询詢索]|[检檢]索|[寻尋]找|找到|找出|找找|[找查搜]|看看|查看|一下|\s)+|(?:(?:please|help me|find|locate|show me|look for|look up|the|an?|some)\s+)+)/iu;
  const target = text.replace(lookup,'').replace(languageLabels,' ').trim();
  const descriptor = /(?:(?:[电電]子|手[写寫]|[亲親][笔筆])?[签簽][名字章]|手[签簽]|(?:electronic |digital |handwritten |e-?)?signatures?|autographs?)/iu.exec(target);
  if (!descriptor) return false;
  const owner = target.slice(0,descriptor.index).replace(/(?:的|['’]s|版本?|[双雙][语語]|[两兩]版|和|及|与|與|\b(?:and|versions?|of|both)\b|[\s、,&/])+$/iu,'').trim();
  if (owner && owner.length <= 80 && /\p{L}/u.test(owner)) return true;
  return /^\s+of\s+[\p{L}][\p{L}\p{M}' -]{1,60}[?.!]?$/iu.test(target.slice(descriptor.index+descriptor[0].length));
}

// These are explicit language names. A filename's script, file extension, locale
// suffix (such as "_en") or an unqualified "bilingual" supplies no language.
const bilingualLabel = /中英文|英中文|(?:中英|英中)(?:[双雙][语語]|[对對]照|[两兩](?:版|种文字|種文字))|英[汉漢](?:[双雙][语語]|[对對]照)?|(?:中英|英中)(?=[版的电電子手签簽])/iu;
const languageLabels = /中英文|英中文|(?:中英|英中)(?:[双雙][语語]|[对對]照|[两兩](?:版|种文字|種文字))|英[汉漢](?:[双雙][语語]|[对對]照)?|(?:中英|英中)(?=[版的电電子手签簽])|(?:[简簡繁][体體])?中文|[汉漢][语語]|英文|英[语語]|\b(?:chinese|english)\b/giu;
const signatureLanguageOrder: readonly SignatureLanguage[] = ['zh', 'en'];
const isNegatedLanguage = /(?:不要|排除|不含|不需要|不用|[无無]需|非|\bnot|\bno|\bwithout|\bexcept(?:ing)?|\bexcluding)\s*$/iu;
const unrelatedLanguage = /^\s*(?:[老教][师師授]|[课課]|[项項]目|[资資]料|教材|作[业業]|[论論]文|合同|文件[夹夾]|[专專][业業]|翻[译譯]|[系班]|(?:teacher|class|course|department|project|material|assignment|contract|folder|lessons?|translation)s?\b)/iu;
function languagesInText(text: string, start: number, end: number): SignatureLanguage[] {
  const languages = new Set<SignatureLanguage>();
  for (const match of text.matchAll(languageLabels)) {
    if (match.index < start || match.index >= end || isNegatedLanguage.test(text.slice(0,match.index)) || unrelatedLanguage.test(text.slice(match.index+match[0].length))) continue;
    if (bilingualLabel.test(match[0])) { languages.add('zh'); languages.add('en'); }
    else languages.add(/中文|[汉漢][语語]|chinese/iu.test(match[0]) ? 'zh' : 'en');
  }
  return signatureLanguageOrder.filter(language => languages.has(language));
}

export function signatureLabelLanguages(component: string): SignatureLanguage[] {
  const text = normalized(component).replaceAll('_',' ');
  return languagesInText(text,0,text.length);
}

function withoutLanguageOwner(text: string, person: string) {
  const name = folded(person).trim();
  if (!name) return text;
  const pattern = name.split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('[ ._-]*');
  // A short name such as Li must not erase the middle of the “English” label.
  const left = /^\p{Script=Latin}/u.test(name) ? '(?<![\\p{Script=Latin}\\p{M}\\p{N}])' : '';
  const right = /\p{Script=Latin}$/u.test(name) ? '(?![\\p{Script=Latin}\\p{M}\\p{N}])' : '';
  return folded(text).replace(new RegExp(left+pattern+right,'gu'),' ');
}

export function requestedSignatureLanguages(query: string, person?: string) {
  if (person) return signatureLabelLanguages(withoutLanguageOwner(query,person));
  const text = query.replace(/\b(?:English|Chinese)(?=['’]s\b)/giu,' ')
    .replace(/([\p{Script=Han}])(?:中文|英文)(?=的(?:[电電]子)?[签簽]名)/gu,(original,first:string) =>
      signaturePersonAliases(first+'一').length ? first : original);
  return signatureLabelLanguages(text);
}

const languageProbes: Record<SignatureLanguage, readonly string[]> = {
  zh: ['中文签名','Chinese signature'], en: ['英文签名','English signature'],
};
export function signatureLanguageRetryTerms(missing: readonly SignatureLanguage[]) {
  const languages = [...new Set(missing)];
  return [0,1].flatMap(spelling => languages.map(language => languageProbes[language][spelling]));
}

const affiliation = /\b(?:university|institute|laboratory|college|academy|department)\b|大学|学院|研究所|实验室/iu;
const generic = new Set('research study studies science scientific topic topics methods method approach approaches publication publications journal journals team source sources university institute department laboratory college 研究 科研 学术 主题 团队 机构 单位 学校 大学 学院 研究所 实验室'.split(' '));

function normalized(text: string, scientificPrimes = true) {
  const base = text.normalize('NFKC').replace(/[‐‑‒–—−]/gu, '-').replace(/[‘’ʼ]/gu, "'").replace(/[“”]/gu, '"');
  // A prime belongs to a standalone Greek symbol. Quotation, identifiers and
  // names such as O′Brien retain their distinct punctuation.
  return scientificPrimes ? base.replace(/(?<![\p{Script=Latin}\p{Script=Greek}\p{N}_.+#'′])(\p{Script=Greek})′(?![\p{Script=Latin}\p{Script=Greek}\p{N}_'′])/gu, "$1'") : base;
}

function folded(text: string, scientificPrimes = true) {
  return normalized(text, scientificPrimes).normalize('NFD').toLowerCase().replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC');
}

function distinct(values: readonly string[]) {
  const seen = new Set<string>();
  return values.filter(value => {
    const key = folded(value);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function standaloneLiteral(query: string) {
  if (/^\.[a-z0-9]+$/iu.test(query) && managedFileType(query) !== 'other') return 'extension';
  if (/^[A-Z]{2,}$/u.test(query) && stopWords.has(query.toLowerCase())) return 'acronym';
  const symbols = query.replace(/[0-9#*]\uFE0F?\u20E3/gu, '#');
  if (/^[\p{S}\p{P}\p{M}\u200D\s]+$/u.test(symbols) && /[\p{S}\p{P}]/u.test(symbols)) return 'symbols';
}

function queryParts(input: string) {
  const phrases: string[] = [], words: string[] = [], kinds: string[] = [];
  const wholeQuote = /^(?:"([^"\n]+)"|'([^'\n]+)'|「([^」\n]+)」|『([^』\n]+)』)$/u.exec(normalized(input, false).trim());
  if (wholeQuote) return {phrases: [wholeQuote.slice(1).find(Boolean)!.trim()], words, kinds, literal: 'quoted' as const};
  // Quoted markers or acronyms are literal names even inside a conversational request.
  const query = normalized(input).trim().replace(/"([^"\n]+)"|'([^'\n]+)'|「([^」\n]+)」|『([^』\n]+)』/gu,
    (whole, double, single, corner, nested) => {
      const value = (double ?? single ?? corner ?? nested).trim();
      if (!standaloneLiteral(value)) return whole;
      phrases.push(value);
      return ' ';
    });
  const literal = standaloneLiteral(query);
  // In an uninterrupted marked identifier, erasing the operator changes the subject.
  const mixed = /^([\p{Script=Latin}\p{Script=Greek}\p{N}]+['+#%*]+)([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+)$/u.exec(query);
  if (mixed && [...segmenter.segment(mixed[2])].every(({segment}) => !stopWords.has(segment) && !categories.has(segment)))
    return {phrases: [query], words, kinds, literal};
  if (literal) return {phrases: [...phrases, query], words, kinds, literal};
  let run: string[] = [], joiner = '', end = -1;
  function flush() {
    const phrase = run.join(joiner);
    if (categories.has(folded(phrase))) kinds.push(phrase);
    else if (phrase) {
      phrases.push(phrase);
      if (run.length > 1) {
        words.push(...run.filter(word => word.length > 1));
        if (!joiner) {
          // ICU sometimes segments a compound or personal name into individual characters.
          const singles = run.map(word => Array.from(word).length === 1 ? word : ' ').join('');
          for (const part of singles.split(' ')) {
            const chars = Array.from(part);
            if (part !== phrase && chars.length >= 2) words.push(part);
            if (chars.length >= 4) words.push(chars.slice(0, 3).join(''), chars.slice(-3).join(''));
          }
        }
      }
    }
    run = [];
  }
  function append(word: string) {
    const key = folded(word);
    if (categories.has(key)) kinds.push(word);
    if (stopWords.has(key) || categories.has(key)) flush();
    else run.push(word);
  }
  for (const match of query.matchAll(tokenPattern)) {
    // A sentence-final question mark is also legal in a filename. Keep it in a glob-like
    // literal such as foo*bar?, a quoted name, or when followed by more filename text.
    const quoted = /['"“‘]/u.test(query[match.index - 1] ?? '');
    const text = !quoted && /^[^*?]+\?$/u.test(match[0]) ? match[0].slice(0, -1) : match[0];
    const trailingPrime = /^\p{Script=Greek}'+$/u.test(text) && query[match.index - 1] !== "'";
    const raw = text.replace(trailingPrime ? /[.-]+$/u : /[.'-]+$/u, '');
    const cjk = eastAsian.test(raw) && !raw.startsWith('[');
    const gap = query.slice(end, match.index);
    if (cjk || joiner === '' || !/^\s*$/u.test(gap)) flush();
    joiner = cjk ? '' : ' ';
    if (cjk) {
      for (const part of segmenter.segment(raw)) if (part.isWordLike) append(part.segment);
      flush();
    } else if (raw) append(raw);
    end = match.index + match[0].length;
  }
  flush();
  return {phrases, words, kinds, literal};
}

function originalClues(query: string) {
  const {phrases, words, kinds} = queryParts(query);
  return distinct(phrases.length ? [...phrases, ...words] : kinds);
}

export function fileSearchTerms(query: string): string[] {
  return originalClues(query).slice(0, 6);
}

// Supporting clues can corroborate a topic. On their own (for example an institution
// and “papers”), they are still valid search inputs.
function supportingClues(query: string, variants: readonly string[]) {
  const document = wantsSearchDocument(query);
  const weak = new Set(document ? [...categories, ...generic] : categories);
  if (!document) return weak;
  const input = normalized(query);
  const provenance = new Set<string>(), subject = new Set<string>();
  for (const match of input.matchAll(/\b[A-Z]{2,8}\b/gu)) {
    const before = input.slice(0, match.index);
    const sourceCue = /(?:\b(?:from|at|by|perhaps|maybe|possibly|apparently|probably)(?:\s+(?:it|was|is|by|from|at|the))*|(?:来自|出自|所属|作者单位|好像|似乎|可能|大概|貌似)(?:是|来自|由)?)\s*$/iu.test(before);
    (sourceCue ? provenance : subject).add(folded(match[0]));
  }
  for (const name of provenance) if (!subject.has(name)) weak.add(name);
  for (const term of [...originalClues(query), ...variants]) {
    const value = normalized(term).trim();
    if (affiliation.test(value)) {
      const parts = queryParts(value);
      for (const part of [value, ...parts.phrases, ...parts.words]) weak.add(folded(part));
    }
  }
  return weak;
}

function isSupporting(value: string, weak: Set<string>) {
  const text = folded(value);
  if (weak.has(text) || standaloneLiteral(text) === 'extension') return true;
  const words = text.split(/\s+/u);
  return words.length > 1 && words.every(word => weak.has(word) || stopWords.has(word));
}

function literalCluesOnly(terms: string[]) {
  return terms.length > 0 && terms.every(term => standaloneLiteral(term) || /[+#%*?'′\[\]]|^\.|[\p{Script=Latin}\p{N}]&[\p{Script=Latin}\p{N}]/u.test(term));
}

// A conservative English inflection key. Older titles, translated descriptions
// and indexing services often use different singular/plural spellings.
function wordFamily(word: string) {
  if (word.length < 4) return word;
  if (/(?:ices|[ie]x)$/u.test(word)) return word.replace(/(?:ices|[ie]x)$/u, '~x');
  if (/ies$/u.test(word)) return word.slice(0, -3) + 'y';
  if (/(?:sh|ch|ss|x|z)es$/u.test(word)) return word.slice(0, -2);
  if (/s$/u.test(word) && !/(?:ss|us|is)$/u.test(word)) return word.slice(0, -1);
  return word;
}

function familyKey(value: string) {
  return folded(value).replace(/[a-z]+/gu, wordFamily);
}

function removableModifier(word: string) {
  return /^[\p{L}\p{M}]+$/u.test(word) && !/^(?:no|not|non|without|except|excluding|非|无|無|未)$/u.test(folded(word));
}

function shorterDocumentPhrases(variants: readonly string[], weak: Set<string>) {
  const phrases = variants.flatMap(value => {
    if (!/^\p{Script=Latin}[\p{Script=Latin}\p{M}]*(?:\s+\p{Script=Latin}[\p{Script=Latin}\p{M}]*)+$/u.test(value)) return [];
    const words = value.split(/\s+/u);
    const size = retryFeatures(value, weak).size;
    return size >= 2 ? [{full: value, words, keys: words.map(familyKey), size}] : [];
  });
  const offered = new Set(variants.map(familyKey));
  const edgeBranches = new Map<string, Set<string>>();
  for (const {keys} of phrases) {
    const family = [...new Set(keys.filter(word => !stopWords.has(word)))].sort().join('\0');
    for (const edge of ['end:' + keys.at(-1), 'start:' + keys[0]]) {
      const branches = edgeBranches.get(edge) ?? new Set<string>();
      branches.add(family);
      edgeBranches.set(edge, branches);
    }
  }
  type Shortening = {full: string; text: string; roots: Set<string>};
  const candidates = new Map<string, Shortening>();
  for (const {full, words, keys, size} of phrases) {
    // A shorter alternative can corroborate a repeated modifier without
    // being long enough to generate another shortening of its own.
    if (size < 4) continue;
    // Prefer a repeated or independently proposed boundary. When both edges
    // repeat equally, keep the original noun phrase before the final modifier.
    let best: (Shortening & {support: number}) | undefined;
    // Native inflected-title queries support up to five contiguous words.
    const trims = [{core: words.slice(-6, -1), edge: 'end:' + keys.at(-1), removed: words.at(-1)!},
      {core: words.slice(1, 6), edge: 'start:' + keys[0], removed: words[0]}];
    for (const {core, edge, removed} of trims) {
      if (!removableModifier(removed)) continue;
      const text = core.join(' '), roots = retryFeatures(text, weak);
      if (roots.size < 3 || stopWords.has(folded(core[0])) || stopWords.has(folded(core.at(-1)!))) continue;
      const support = (offered.has(familyKey(text)) ? phrases.length + 1 : 0) + edgeBranches.get(edge)!.size - 1;
      if (support > 0 && (!best || support > best.support)) best = {full, text, roots, support};
    }
    if (best) {
      const key = [...best.roots].sort().join('\0');
      if (!candidates.has(key)) candidates.set(key, best);
    }
  }
  // Keep the first plausible shortening, then spend the remaining native
  // title-probe slots on interpretations with the least vocabulary overlap.
  const selected: Shortening[] = [];
  const remaining = [...candidates.values()];
  while (remaining.length && selected.length < 3) {
    const overlap = ({roots}: typeof remaining[number]) => Math.max(0, ...selected.map(previous => {
      const shared = [...roots].filter(word => previous.roots.has(word)).length;
      return shared / (roots.size + previous.roots.size - shared);
    }));
    let next = 0;
    for (let i = 1; i < remaining.length; i++) if (overlap(remaining[i]) < overlap(remaining[next])) next = i;
    selected.push(...remaining.splice(next, 1));
  }
  return selected;
}

// These can describe how an object was studied in any field. Keep the original
// offered phrase, but do not promote its unqualified method as the missing object.
const methodNouns = new Set('correction adjustment expansion calibration approximation modification perturbation estimation calculation procedure'.split(' '));
export const greekNames = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega'.split(' ');
export const greekLetters = Array.from('αβγδεζηθικλμνξοπρστυφχψω');
const separator = String.raw`[\p{Zs}\t‐‑‒–—−-]`;
const markBoundary = String.raw`[\p{Script=Latin}\p{Script=Greek}\p{M}\p{N}_'′″‴‘’ʼ]`;
const primeGlyph = String.raw`[\p{Zs}\t]*[′']`;
const namedPrime = '(?:' + separator + '+prime(?!' + markBoundary + ')|[′\'])';
const correction = String.raw`(?:correct(?:ions?|ed)(?![\p{Script=Latin}\p{M}\p{N}_])|修正)`;
const reverseCorrection = String.raw`(?:corrections?(?:[ \t]+(?:in|of[ \t]+order))?|修正)`;
const markInQuery = new RegExp('(?<!' + markBoundary + ')(?:(\\p{Script=Greek})' + primeGlyph + '|([a-z]+)' + namedPrime + ')(?!' + markBoundary + ')', 'giu');
const nextCorrection = new RegExp('^' + separator + '*' + correction, 'iu');
const precedingCorrection = new RegExp('(?<!' + markBoundary + ')' + reverseCorrection + separator + '*$', 'iu');

/** Only verify a correction explicitly attached to one named, single-prime symbol. */
export function fileSearchQualifier(query: string) {
  const text = query.normalize('NFKC');
  const symbols = new Set<string>();
  for (const match of text.matchAll(markInQuery)) {
    const symbol = match[1] ?? greekLetters[greekNames.indexOf(match[2]?.toLowerCase())];
    if (symbol && greekLetters.includes(symbol) && (nextCorrection.test(text.slice(match.index + match[0].length)) ||
        precedingCorrection.test(text.slice(0, match.index)))) symbols.add(symbol);
  }
  return symbols.size === 1 ? [...symbols][0] + '′ 修正' : undefined;
}

/** PDF phrase verification and retry selection use the same definition of a complete qualifier. */
export function fileQualifierPattern(term: string) {
  const symbol = term[0], name = greekNames[greekLetters.indexOf(symbol)];
  const mark = '(?:' + symbol + primeGlyph + '|' + name + namedPrime + ')';
  return '(?<!' + markBoundary + ')(?:' + mark + separator + '*' + correction + '|' + reverseCorrection + separator + '+' + mark + '(?!' + markBoundary + '))';
}

// Keep this equivalence local to topic interpretation. Literal filenames and
// code keep their original punctuation in the matcher.
function normalizedSubjectNotation(text: string) {
  const input = normalized(text).toLowerCase().replace(/[′’]/gu, "'");
  return input.replace(/(?<![\p{Script=Latin}\p{Script=Greek}\p{N}_'])([a-z]+)(?:('{1,3})|[\s-]+(?:(double|triple)[\s-]+)?prime)(?![\p{Script=Latin}\p{Script=Greek}\p{N}_'])/gu,
    (original, name: string, marks: string | undefined, multiple: string | undefined) => {
      const letter = greekLetters[greekNames.indexOf(name)];
      return letter ? letter + (marks ?? "'".repeat(multiple === 'triple' ? 3 : multiple === 'double' ? 2 : 1)) : original;
    });
}
function subjectMarks(text: string) {
  return [...normalizedSubjectNotation(text).matchAll(/(?<![\p{Script=Latin}\p{Script=Greek}\p{N}_'])(\p{Script=Greek}'{0,3})(?![\p{Script=Latin}\p{Script=Greek}\p{N}_'])/gu)].map(match => match[1]);
}

// Two phrases may both end with the object while attaching the notation in
// different ways, e.g. “δ′ adjustments to X” and “delta-prime-adjusted X”.
function markedSubjectPrefix(prefix: string) {
  const match = /^(\p{Script=Greek}'{0,3})[\s-]+(?:([a-z]+)\s+(?:in|of|for|to)|[a-z]+ed)$/u.exec(normalizedSubjectNotation(prefix).trim());
  if (!match || match[2] && !methodNouns.has(wordFamily(match[2]))) return;
  return {mark: match[1], nominal: !!match[2]};
}

/** Evidence changes on a distinctive phrase or on a symbol the user actually specified merit another review. */
export function informativeFileEvidenceClues(query: string, clues: ReadonlyArray<{term: string}>) {
  const requestedMarks = new Set(subjectMarks(topicOutsideQuotes(query)));
  return clues.map(({term}) => /\S\s+\S|\p{Script=Han}{3}|[+#%*?\[\]]|[a-z]\d/iu.test(term) ||
    requestedMarks.size > 0 && subjectMarks(term).some(mark => requestedMarks.has(mark)));
}

function topicOutsideQuotes(query: string) {
  return query.replace(/"[^"\n]*"|“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』|`[^`\n]*`|(?<![\p{L}\p{N}])'[^'\n]+'/gu, ' ');
}

/** Recover a contiguous object from model-proposed wording. Different placements
 * corroborate an object. A lone symbol may also directly qualify a named object.
 * Never combine words from separate variants or return an inferred translation. */
export function supportedFileSearchSubject(variants: readonly string[], query?: string): {subject: string; donor: string} | undefined {
  const prose = query === undefined ? undefined : topicOutsideQuotes(query);
  const expected = prose === undefined ? [] : subjectMarks(prose);
  if (query !== undefined && (!expected.length || queryParts(query).literal || /源代码|源码|代码|标识符|\b(?:code|identifier)\b/iu.test(query))) return;
  const donors = distinct(variants.slice(0, 32).map(value => value.trim()).filter(value =>
    value.length <= 120 && /^[\p{Script=Latin}\p{Script=Greek}\p{M}'’′″‴ ‐‑‒–—−-]+$/u.test(value))).map(value => ({value, marks: subjectMarks(value)}))
    .filter(({marks}) => !expected.length || marks.every(mark => expected.includes(mark)));
  const candidates = new Map<string, {subject: string; donor: string; marked: boolean}>();
  for (const {value} of donors) {
    const marked = /^\p{Script=Greek}['′″‴]{0,3}[\s‐‑‒–—−-]+(.+)$/u.exec(value);
    const head = /^(.+?)\s+(?:with|under|using|via)\s+\S/iu.exec(value);
    const tail = /\S\s+(?:in|of|for|to)\s+(.+)$/iu.exec(value);
    for (const match of [marked, head, tail]) {
      const subject = match?.[1];
      if (!subject || !/^[a-z]+(?:\s+[a-z]+){1,4}$/iu.test(subject)) continue;
      const words = folded(subject).split(/\s+/u);
      if (methodNouns.has(wordFamily(words.at(-1)!)) || new Set(words).size < 2 || words.some(word => stopWords.has(word) || generic.has(word) || retryGeneric.has(word) || categories.has(word))) continue;
      const key = words.join(' ');
      if (match === marked || !candidates.has(key)) candidates.set(key, {subject, donor: value, marked: match === marked});
    }
  }
  let best: {subject: string; donor: string; score: number} | undefined;
  for (const [key, {subject, donor, marked}] of candidates) {
    const pattern = literalPattern(key, false);
    const evidence = donors.flatMap(record => {
      const text = folded(record.value), match = pattern.exec(text);
      if (!match) return [];
      const ends = match.index + match[0].length === text.length;
      return [{...record, starts: match.index === 0, ends, prefix: ends ? markedSubjectPrefix(text.slice(0, match.index)) : undefined}];
    });
    if (!evidence.some(item => item.marks.length)) continue;
    // Merely repeating a tail modifier in two paraphrases adds no support.
    const positions = evidence.length > 1 && evidence.some(item => item.starts) && evidence.some(item => item.ends);
    const adjectivalMarks = new Set(evidence.flatMap(({prefix}) => prefix && !prefix.nominal ? [prefix.mark] : []));
    const nominal = evidence.find(({prefix}) => prefix?.nominal && adjectivalMarks.has(prefix.mark));
    // Lowercase two-word descriptions by themselves are ambiguous. A named
    // object following the symbol (e.g. a surname plus a common noun) is more specific.
    const named = marked && /^[A-Z][a-z]+(?:\s+[a-z]+){1,4}$/u.test(subject);
    const score = positions || nominal ? 4 + Number(marked) : named ? 2 : 0;
    if (score && (!best || score > best.score)) {
      const full = nominal ?? evidence.find(item => folded(item.value) !== key);
      best = {subject, donor: full?.value ?? donor, score};
    }
  }
  if (best) return {subject: best.subject, donor: best.donor};
}

/** Use the supplied mixed-script formulation and the shorter subject attested in
 * a longer translation. Neither the spelling of the notation nor its translation is guessed here. */
export function preferredFileSearchTopics(query: string, offered: readonly string[]): string[] {
  if (!eastAsian.test(query) || !/[\p{Script=Latin}\p{Script=Greek}]/u.test(query)) return [];
  const parts = queryParts(query);
  if (parts.literal || /源代码|源码|代码|变量名|函数名|标识符|\b(?:source code|identifier)\b/iu.test(query) ||
      parts.phrases.some(term => managedFileType(term) === 'code')) return [];
  const sourceSubjects = parts.phrases.flatMap(phrase => folded(phrase).match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}/gu) ?? []);
  const explicitMarks = subjectMarks(topicOutsideQuotes(query));
  if (!explicitMarks.length && subjectMarks(query).length) return [];
  const mixed = offered.find(value => explicitMarks.every(mark => subjectMarks(value).includes(mark)) && /[\p{Script=Greek}]|[\p{L}\p{N}]['+#%*]/u.test(normalized(value)) &&
    sourceSubjects.some(part => folded(value).includes(part)));
  if (!mixed) return [];
  const supported = supportedFileSearchSubject(offered, query);
  if (supported) return [mixed, supported.subject, supported.donor];
  const phrases = distinct(offered.map(value => value.trim()).filter(Boolean)).map(value => ({value, text: folded(value)}));
  const sourcePhrases = new Set(parts.phrases.filter(phrase => !eastAsian.test(phrase)).map(value => folded(value)));
  const connectors = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'at', 'by', 'from', 'to', 'for', 'with']);
  const subjects = phrases.flatMap(({value, text}) => {
    if (sourcePhrases.has(text) || !/^[a-z]+(?: [a-z]+){1,4}$/u.test(text)) return [];
    const words = text.split(' ');
    if (stopWords.has(words[0]) || stopWords.has(words.at(-1)!) || words.some(word => generic.has(word) || stopWords.has(word) && !connectors.has(word))) return [];
    const anchors = words.filter(word => !connectors.has(word));
    if (anchors.length < 2) return [];
    // Internal articles/prepositions may vary in the longer supplied wording.
    // Preserve content-word order and dispatch only the original proposed text.
    const sequence = anchors.map(wordFamily);
    const containing = phrases.filter(other => {
      if (other.text === text || eastAsian.test(other.text)) return false;
      const tokens = (other.text.match(/[a-z]+|[^\s]/gu) ?? []).filter(word => !connectors.has(word)).map(wordFamily);
      return tokens.filter(token => /^[a-z]/u.test(token)).length > anchors.length && tokens.some((_, i) => sequence.every((word, j) => tokens[i + j] === word));
    });
    return containing.length ? [{value, containing}] : [];
  }).sort((a, b) => b.containing.length - a.containing.length);
  const best = subjects[0];
  if (best) return [mixed, best.value, best.containing[0].value];
  const source = new Set((folded(query).match(/[a-z]+|\p{Script=Greek}/gu) ?? []).filter(word => !stopWords.has(word)));
  const full = phrases.find(({text}) => {
    if (eastAsian.test(text) || retryFeatures(text, categories).size < 3) return false;
    return (text.match(/[a-z]+|\p{Script=Greek}/gu) ?? []).some(word => source.has(word));
  });
  return full ? [mixed, full.value] : [mixed];
}

// Keep the original-script subject when the marked bilingual formulation
// also contains it. A short contextual fragment alone cannot establish it.
function originalSubjectProbes(original: readonly string[], mixed: string) {
  return original.filter(term => /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}$/u.test(term) &&
    folded(mixed).includes(folded(term))).sort((a, b) => b.length - a.length).slice(0, 1);
}

/** Select bounded native/index probes. Keep original spelling, distinct translations,
 * and a few individual anchors so that a mistaken whole-phrase translation can still find a title. */
export function selectFileSearchClues(query: string, variants: readonly string[] = [], limit = 8, options?: {documentFeedback?: boolean}): string[] {
  const original = originalClues(query), bound = Math.min(8, Math.max(0, Math.floor(limit)));
  if (!bound || !original.length) return [];
  const literalOnly = literalCluesOnly(original);
  if (queryParts(query).literal === 'quoted' || literalOnly && !eastAsian.test(query)) return original.slice(0, bound);
  const weak = supportingClues(query, variants);
  const useful = (value: string) => {
    const parts = queryParts(value);
    return [...parts.phrases, ...parts.words].some(term => !isSupporting(term, weak)) && !isSupporting(value, weak);
  };
  const originals = original.filter(useful);
  const planned = distinct(variants.map(value => value.trim()).filter(value => value && value.length <= 120 && useful(value)));
  if (!originals.length && !planned.length) return original.slice(0, bound);
  const mixed = preferredFileSearchTopics(query, planned);
  if (literalOnly && !mixed.length) return original.slice(0, bound);
  const preferred = originals[0] ?? original[0];
  const differentLanguage = (value: string) => eastAsian.test(query) !== eastAsian.test(value);
  const priority = (value: string) => (differentLanguage(value) ? 2 : 0) + (queryParts(value).words.length ? 1 : 0);
  const sorted = planned.map(value => ({value, priority: priority(value)}))
    .sort((a, b) => b.priority - a.priority).map(item => item.value);
  const chosen: string[] = [preferred];
  const families = new Set([familyKey(preferred)]);
  const selectedWords: Set<string>[] = [];
  const deferred: string[] = [];
  for (const value of sorted) {
    const key = familyKey(value);
    if (families.has(key)) continue;
    families.add(key);
    // Reordered or lightly extended paraphrases should not use all three worker
    // requests before a different interpretation has had a chance.
    const words = new Set((folded(value).match(/[a-z]+/gu) ?? []).filter(word => !stopWords.has(word)).map(wordFamily));
    const redundant = words.size >= 2 && selectedWords.some(previous => {
      const shared = [...words].filter(word => previous.has(word)).length;
      return shared / (words.size + previous.size - shared) >= 0.7;
    });
    if (redundant) deferred.push(value);
    else {chosen.push(value); selectedWords.push(words);}
    if (chosen.length >= 4) break;
  }
  chosen.push(...deferred.slice(0, 4 - chosen.length));
  const counts = new Map<string, number>();
  const components = chosen.slice(1).flatMap(value => {
    const words = distinct(queryParts(value).words).filter(useful);
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return words;
  });
  const pieces = distinct(components).sort((a, b) => counts.get(b)! - counts.get(a)! || b.length - a.length);
  const shortened = options?.documentFeedback && wantsSearchDocument(query) ? shorterDocumentPhrases(sorted, weak) : [];
  // A Latin original may itself consume one of the four native title probes.
  const leading = shortened.length && !eastAsian.test(preferred) ? 1 : 2;
  const sourceSubjects = mixed.length ? originalSubjectProbes(originals, mixed[0]) : [];
  const ordered = [...mixed, ...sourceSubjects, ...chosen.slice(0, leading), ...shortened.map(s => s.text), ...shortened.map(s => s.full), ...chosen.slice(leading)];
  return distinct([...ordered, ...pieces.slice(0, 2), ...originals.slice(1), ...pieces, ...sorted])
    .filter((value, i, values) => !values.slice(0, i).some(prior => familyKey(prior) === familyKey(value))).slice(0, bound);
}

// Use order-independent lexical features for diversity only. The native/index
// probe always receives the reviewer's original phrase, including its punctuation.
const retryGeneric = new Set('academic scholarly literature overview reviews term terms general relevant recent latest other related 综述 概述 概览 术语 概念 方法 相关 其他 更多'.split(' '));
function retryFeatures(value: string, weak: Set<string>) {
  const features = new Set<string>();
  function add(token: string) {
    if (!stopWords.has(token) && !generic.has(token) && !retryGeneric.has(token) && !isSupporting(token, weak)) features.add(wordFamily(token));
  }
  const text = folded(value);
  if (standaloneLiteral(value)) return new Set([text]);
  for (const match of text.matchAll(tokenPattern)) {
    const token = match[0];
    if (eastAsian.test(token) && !token.startsWith('[')) {
      for (const part of segmenter.segment(token)) if (part.isWordLike) add(part.segment);
    } else if (/^[a-z]+(?:-[a-z]+)+$/u.test(token)) token.split('-').forEach(add);
    else add(token);
  }
  for (const emoji of text.matchAll(/\p{Extended_Pictographic}[\p{Extended_Pictographic}\p{M}\p{Emoji_Modifier}\u200D]*/gu)) features.add(emoji[0]);
  return features;
}

type RetryRejection = 'invalid' | 'generic' | 'literal_mismatch' | 'already_tried' | 'equivalent' | 'qualifier_mismatch' | 'limit';

function qualifierNotation(value: string) {
  return normalizedSubjectNotation(value.replace(/(\p{Script=Greek})[\p{Zs}\t]+([′'])/gu, '$1$2'));
}

function qualifierFeatures(value: string, weak: Set<string>) {
  // Compare longer topics independently of Greek vs spelled notation and adjectival vs nominal correction.
  const text = qualifierNotation(value).replace(/(\p{Script=Greek}'+)/gu, ' $1 ')
    .replace(/\b(?:corrections?|corrected)\b|修正/gu, ' correction ');
  return retryFeatures(text, weak);
}

function planRetryClues(query: string, offered: readonly string[], tried: readonly string[], qualifier: string | undefined, limit: number, discoveryBasis?: 'other_files'|'unused_clue') {
  const bound = Math.min(3, Math.max(0, Math.floor(limit)));
  const original = originalClues(query), weak = supportingClues(query, offered);
  const required = literalCluesOnly(original) ? original.map(term => literalPattern(folded(term), standaloneLiteral(term) === 'symbols')) : [];
  const gap = qualifier && fileSearchQualifier(topicOutsideQuotes(query)) === qualifier
    ? {mark: qualifier[0] + "'", complete: new RegExp('^(?:' + fileQualifierPattern(qualifier) + ')$', 'iu')} : undefined;
  const featuresOf = (value: string) => gap ? qualifierFeatures(value, weak) : retryFeatures(value, weak);
  const previous = [...tried, query];
  const attempts = previous.map(value => ({value, features: featuresOf(value)}));
  const history = attempts.map(attempt => attempt.features).filter(set => set.size);
  const exactKey = (value: string) => folded(value).trim().replace(/\s+/gu, ' ');
  const attempted = new Set(previous.map(exactKey));
  const known = new Set(history.flatMap(set => [...set]));
  const searchedFeatures = discoveryBasis ? new Set(attempts.filter(({value}) => exactKey(value) !== exactKey(query))
    .flatMap(({features}) => [...features])) : undefined;
  if (searchedFeatures && gap && qualifier) {
    // Fragments of a spoken symbol are not additional user clues even if only
    // the corresponding Greek glyph was used in earlier Spotlight queries.
    for (const part of [qualifier[0], greekNames[greekLetters.indexOf(qualifier[0])], 'prime', gap.mark, 'correction'])
      searchedFeatures.add(part);
  }
  function probe(value: string, features: Set<string>) {
    const notation = gap && qualifierNotation(value).trim();
    if (gap && notation) {
      const complete = gap.complete.test(value.normalize('NFKC'));
      if (complete || notation === gap.mark) {
        // A compact name/body predicate can use a different script or relationship order.
        // Formatting alone does not justify another pass through the same documents.
        const spelling = /\p{Script=Greek}/u.test(value) ? 'glyph' : 'name';
        const phrase = notation.replace(/\bcorrections\b/gu, 'correction').replace(/[\s-]+/gu, '');
        return {key: spelling + ':' + phrase, priority: complete ? 0 : 2};
      }
    }
    return {key: JSON.stringify([...features].sort()), priority: 1};
  }
  const seen = new Set(attempts.map(({value, features}) => probe(value, features).key));
  const candidates: {term: string; features: Set<string>; priority: number}[] = [];
  const rejected: {term: string; reason: RetryRejection}[] = [];
  for (const term of offered.map(value => value.trim())) {
    if (!term || term.length > 120 || /\p{Cc}/u.test(term)) {
      rejected.push({term: term.slice(0, 120).replace(/\p{Cc}/gu, ' '), reason: 'invalid'});
      continue;
    }
    const features = featuresOf(term);
    const {key, priority} = probe(term, features);
    let reason: RetryRejection | undefined;
    if (attempted.has(exactKey(term))) reason = 'already_tried';
    else if (!features.size || isSupporting(term, weak)) reason = 'generic';
    else if (required.length && !required.some(pattern => pattern.test(folded(term))) &&
        !(gap && priority !== 1)) reason = 'literal_mismatch';
    else if (seen.has(key)) reason = 'equivalent';
    else if (discoveryBasis === 'unused_clue' && priority === 0) reason = 'qualifier_mismatch';
    else if (searchedFeatures && (!gap || priority !== 0)) {
      // Dropping part of an already found subject cannot add evidence about this PDF.
      // Look elsewhere only for the complete condition or a separate user clue that
      // adds a discriminator beyond the subject probes already dispatched.
      const addsClue = [...features].some(word => !searchedFeatures.has(word));
      if (!gap || priority === 2 || !addsClue || !original.some(clue => exactKey(clue) === exactKey(term)))
        reason = gap && priority === 1 && !addsClue ? 'equivalent' : 'qualifier_mismatch';
    } else if (gap && priority === 1 && (!features.has(gap.mark) || [...features].some(word => !known.has(word)))) reason = 'qualifier_mismatch';
    if (reason) rejected.push({term, reason});
    else {
      candidates.push({term, features, priority});
      seen.add(key);
    }
  }
  const selected: string[] = [];
  while (selected.length < bound && candidates.length) {
    const priority = Math.min(...candidates.map(candidate => candidate.priority));
    let best = candidates.findIndex(candidate => candidate.priority === priority), bestScore = -1;
    // Preserve the first viable recommendation. Later slots test different
    // hypotheses rather than running several near-identical phrases.
    if (selected.length) {
      const used = new Set(history.flatMap(set => [...set]));
      for (const [i, candidate] of candidates.entries()) {
        if (candidate.priority !== priority) continue;
        const {features} = candidate;
        const words = [...features];
        const novelty = words.filter(word => !used.has(word)).length / words.length;
        let overlap = 0;
        for (const previous of history) {
          const shared = words.filter(word => previous.has(word)).length;
          overlap = Math.max(overlap, shared / (words.length + previous.size - shared));
        }
        const score = 0.65 * novelty + 0.35 * (1 - overlap) + (words.length > 1 ? 0.15 : 0);
        if (score > bestScore) {bestScore = score; best = i;}
      }
    }
    const [candidate] = candidates.splice(best, 1);
    selected.push(candidate.term);
    history.push(candidate.features);
  }
  rejected.push(...candidates.map(({term}) => ({term, reason: 'limit' as const})));
  return {terms: selected, rejected};
}

export function planFileRetryClues(query: string, offered: readonly string[], tried: readonly string[], qualifier?: string, limit = 3) {
  return planRetryClues(query, offered, tried, qualifier, limit);
}

/** Only used when DSH explicitly requests another file search after inspecting the leader. */
export function planFileDiscoveryAfterLeaderCheck(query: string, offered: readonly string[], tried: readonly string[], qualifier: string, basis: 'other_files'|'unused_clue' = 'other_files') {
  return planRetryClues(query, offered, tried, qualifier, 3, basis);
}

export function selectFileRetryClues(query: string, offered: readonly string[], tried: readonly string[], limit = 3): string[] {
  return planFileRetryClues(query, offered, tried, undefined, limit).terms;
}

/** This is a different search scope: prior Spotlight queries have not checked this local PDF. */
export function fileLeaderQualifierProbes(query: string, qualifier: string): string[] {
  if (fileSearchQualifier(topicOutsideQuotes(query)) !== qualifier) return [];
  const symbol = qualifier[0], mark = symbol + '′', name = greekNames[greekLetters.indexOf(symbol)];
  return [mark + ' corrections', mark + ' 修正', name + ' prime corrections'];
}

/** Give DSH short, still-actionable spellings of the user's condition to consider during review. */
export function fileQualifierRetryProbes(query: string, tried: readonly string[], qualifier: string): string[] {
  const independent = fileLeaderQualifierProbes(query, qualifier);
  if (!independent.length) return [];
  const mark = qualifier[0] + '′';
  return planFileRetryClues(query, [...independent, 'corrections in ' + mark, mark], tried, qualifier).terms;
}

function literalPattern(term: string, symbols: boolean) {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const literal = escape(term).replace(/\s+/gu, '\\s+');
  if (symbols) {
    // Adjacent text is common in filenames like Summer🏮2026 or C++. Keep ASCII operator runs literal.
    return /^[\x21-\x7e]+$/u.test(term)
      ? new RegExp(`(?<!${escape(term[0])})${literal}(?!${escape(term.at(-1)!)})`, 'u')
      : new RegExp(literal, 'u');
  }
  const wordChar = `[\\p{Script=Latin}\\p{Script=Cyrillic}\\p{Script=Greek}\\p{N}\\p{M}+#%*?${term.includes('&') ? '&' : ''}${/['′]$/u.test(term) ? "'′" : ''}]`;
  const primeStart = /^\p{Script=Greek}['′]/u.test(term) ? "(?<!['′])" : '';
  const left = eastAsian.test(term[0]) || term.startsWith('[') ? '' : primeStart + `(?<!${wordChar})`;
  const right = eastAsian.test(term.at(-1)!) || term.endsWith(']') ? '' : `(?!${wordChar})`;
  return new RegExp(`${left}${literal}${right}`, 'u');
}

function compileClue(value: string, quoted = false) {
  const term = folded(value, !quoted), literal = standaloneLiteral(value);
  const words = /^[a-z]+(?: [a-z]+){0,7}$/u.test(term) ? term.split(' ') : [];
  // A letter-to-letter hyphen joins lexical components, but is still required
  // by the match pattern. Do not split identifiers such as numeric ticket IDs.
  const components = term.split(/\s+|(?<=\p{L})-(?=\p{L})/u);
  const compound = components.filter(word => /[\p{L}\p{N}]/u.test(word) && !stopWords.has(word) && !generic.has(word) && !categories.has(word)).length >= 2
    || (eastAsian.test(term) && Array.from(term).length >= 4);
  return {value, term, literal, quoted, words, compound, key: words.length ? familyKey(term) : term,
    pattern: literalPattern(term, literal === 'symbols'), exact: literalPattern(normalized(value, !quoted), literal === 'symbols')};
}

function searchEvidence(query: string, alternateTerms: string[]) {
  const original = queryParts(query);
  const originalTerms = [...original.phrases, ...original.words];
  if (!originalTerms.length && !original.kinds.length) return [];
  const alreadyExtracted = new Set(originalTerms.map(value => folded(value)));
  const kindWords = [...original.kinds];
  const exactOnly = !!original.literal || literalCluesOnly(originalTerms) && !preferredFileSearchTopics(query, alternateTerms).length;
  const alternates = exactOnly ? [] : alternateTerms.flatMap(term => {
    if (alreadyExtracted.has(folded(term))) return [];
    const parts = queryParts(term);
    kindWords.push(...parts.kinds);
    return parts.phrases.length ? [term.trim(), ...parts.phrases, ...parts.words] : [];
  });
  const weak = supportingClues(query, alternateTerms);
  const probes = new Set(alternateTerms.map(value => folded(value)));
  const phrases = new Set(original.phrases.map(value => folded(value)));
  const specific = [...originalTerms, ...alternates];
  const hasTopic = specific.some(value => !isSupporting(value, weak));
  // Generic nouns printed in a filename or passage are evidence of the requested
  // category only. Do not mistake a filename extension for topical evidence.
  const descriptiveKinds = wantsSearchDocument(query) ? kindWords.filter(word => !/^(?:pdfs?|docx?|txt)$/iu.test(word)) : [];
  return distinct(specific.length ? [...specific, ...descriptiveKinds] : original.kinds).map(value => {
    const clue = compileClue(value, original.literal === 'quoted'), term = clue.term;
    // A whole multiword phrase or identifier is stronger evidence than a single component.
    const weight = phrases.has(term) ? 1.5 : 1;
    const fragment = original.literal !== 'quoted' && /^\p{Script=Latin}{6,}$/u.test(term) && !clue.literal;
    const roots = probes.has(term) && clue.compound && !isSupporting(value, weak) ? [...retryFeatures(value, weak)] : [];
    return {...clue, literal: clue.literal ?? (original.literal === 'quoted' ? 'quoted' as const : undefined), supporting: hasTopic && isSupporting(value, weak), contextual: isSupporting(value, weak),
      expanded: !alreadyExtracted.has(term), fragment, weight, roots};
  });
}

// Only long plain words tolerate one keyboard edit. Keep punctuation-bearing
// identifiers and short words on the literal path.
function spellingNeighbor(a: string, b: string) {
  if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1 || a[0] !== b[0]) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length) return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1)
    || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function sameInflection(a: string, b: string) {
  if (wordFamily(a) === wordFamily(b) || a + 's' === b || b + 's' === a) return true;
  // Recognize regular verb inflections but never strip endings on a short identifier.
  const verb = (word: string) => {
    const stem = word.length >= 6 ? word.replace(/(?:ing|ed)$/u, '') : word;
    return stem.length >= 3 ? stem.replace(/([bdgmnprt])\1$/u, '$1').replace(/e$/u, '') : word;
  };
  return (/(?:ing|ed)$/u.test(a) || /(?:ing|ed)$/u.test(b)) && verb(a) === verb(b);
}

function nearPhrase(words: string[], tokens: string[], title = false) {
  if (!words.length || (words.length === 1 && words[0].length < 3)) return undefined;
  for (let start = 0; start <= tokens.length - words.length; start++) {
    let edits = 0, forms = 0, count = 0;
    for (const word of words) {
      const candidate = tokens[start + count];
      if (word[0] !== candidate[0]) break;
      if (word !== candidate) {
        if (sameInflection(word, candidate)) forms++;
        else if (edits === 0 && spellingNeighbor(word, candidate)) edits++;
        else break;
      }
      count++;
    }
    if (count === words.length && (edits || forms || count > 1)) return {observed: tokens.slice(start, start + count).join(' '),
      label: edits ? '拼写相近' : forms ? '词形相近' : '组合命中', factor: edits ? 0.53 : 0.83};
  }
  // Titles often put a modifier after its noun. Require all words in a short
  // window within one title; snippets and index hits cannot use this relaxation.
  if (title && words.length >= 2) {
    const wanted = words.map(wordFamily);
    for (let start = 0; start < tokens.length; start++) {
      if (!wanted.includes(wordFamily(tokens[start]))) continue;
      const remaining = [...wanted];
      const limit = Math.min(tokens.length, start + wanted.length + (wanted.length > 2 ? 2 : 1));
      for (let pos = start; pos < limit && /^[a-z0-9]+$/u.test(tokens[pos]); pos++) {
        const index = remaining.indexOf(wordFamily(tokens[pos]));
        if (index >= 0) remaining.splice(index, 1);
        if (!remaining.length) return {observed: tokens.slice(start, pos + 1).join(' '), label: '词组邻近', factor: 0.74};
      }
    }
  }
}

function observedFile(hit: SearchHit) {
  const names = [hit.name, basename(hit.path)];
  const stems = names.map(name => folded(basename(name, extname(name))));
  const metadata = [hit.label, ...hit.reasons];
  const values = (prefix: RegExp) => metadata.flatMap(value => prefix.exec(value)?.[1] ?? []).join('\0');
  // Native metadata-only hits repeat the title/author in the preview for display.
  // Those are title/author evidence, never an independently observed body phrase.
  const snippet = hit.label === 'Spotlight 索引' || (hit.label === '文件名' && names.includes(hit.snippet)) ? '' : hit.snippet;
  const fields = [
    {text: names.join('\0'), weight: 5, label: '文件名', role: 'name'},
    {text: values(/^(?:标题|title)\s*[:：]\s*(.+)$/iu), weight: 4, label: '元数据', role: 'title'},
    {text: values(/^(?:作者|authors?)\s*[:：]\s*(.+)$/iu), weight: 4, label: '元数据', role: 'author'},
    {text: snippet, weight: 3, label: '片段', role: 'body'},
  ].map(field => {
    const value = folded(field.text);
    return {...field, original: field.text, text: normalized(field.text), folded: value, tokens: value.split('\0').map(part =>
      (part.match(/[\p{L}\p{M}\p{N}]+|[.!?;…。，！？；]/gu) ?? []).slice(0, 384))};
  });
  const indexed = new Set(hit.reasons.flatMap(reason => {
    const value = /^Spotlight 正文索引命中[:：]\s*(.+)$/u.exec(reason)?.[1];
    return value ? [folded(value)] : [];
  }));
  return {names, stems, fields, indexed};
}

type Clue = ReturnType<typeof compileClue>;
type ObservedFile = ReturnType<typeof observedFile>;
type Field = ObservedFile['fields'][number];
function literalIn(clue: Clue, field: Field, file: ObservedFile) {
  const {term, literal, pattern, exact} = clue;
  if (literal === 'extension') return field.role === 'name' && file.names.some(name => folded(name) === term || folded(extname(name)) === term);
  if (literal === 'acronym') return exact.test(field.text) || (field.role === 'name' && file.stems.includes(term));
  if (term === '.' && field.role === 'name') return file.stems.some(stem => pattern.test(stem));
  return pattern.test(clue.quoted ? folded(field.original, false) : field.folded);
}

function nearby(clue: Clue, field: Field) {
  if (clue.literal) return undefined;
  return field.tokens.map(tokens => nearPhrase(clue.words, tokens, field.role === 'name' || field.role === 'title')).find(Boolean);
}

function refinementWords(value: string) {
  const text = folded(value).trim();
  return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u.test(text)
    ? [...segmenter.segment(text)].filter(part => part.isWordLike).map(part => part.segment) : text.split(/\s+/u);
}

function sameOrderedWords(a: string[], b: string[]) {
  return a.length === b.length && a.every((word, i) => word === b[i] ||
    /^[a-z]+$/u.test(word) && /^[a-z]+$/u.test(b[i]) && sameInflection(word, b[i]));
}

/** A later probe may recover an original title by dropping one edge word.
 * Require distinct content words in order; keep identifiers and operators literal. */
export function isGroundedFileRefinement(term: string, primary: readonly string[]): boolean {
  if (term.length > 120 || affiliation.test(term) || retryFeatures(term, categories).size < 3) return false;
  const words = refinementWords(term);
  if (words.length < 3) return false;
  return primary.slice(0, 8).some(value => {
    if (value.length > 120 || affiliation.test(value)) return false;
    const parent = refinementWords(value);
    if (parent.length !== words.length + 1) return false;
    return removableModifier(parent[0]) && sameOrderedWords(words, parent.slice(1)) ||
      removableModifier(parent.at(-1)!) && sameOrderedWords(words, parent.slice(0, -1));
  });
}

function primaryTopics(primary: readonly string[] | undefined, tried: readonly string[]) {
  if (!primary?.length) return [];
  const dispatched = new Set(tried.map(value => folded(value)));
  const initial = distinct(primary.slice(0, 8)).filter(value => dispatched.has(folded(value)) && !affiliation.test(value));
  const initialKeys = new Set(initial.map(value => folded(value)));
  const refinements = tried.filter(term => !initialKeys.has(folded(term)) && isGroundedFileRefinement(term, initial));
  const topics = distinct([...initial, ...refinements])
    .map(value => ({clue: compileClue(value), roots: [...retryFeatures(value, categories)], refinement: !initialKeys.has(folded(value))}))
    .filter(({clue, roots}) => roots.length && clue.literal !== 'extension' && clue.literal !== 'acronym' &&
      (clue.compound && (roots.length > 1 || eastAsian.test(clue.term)) || literalCluesOnly([clue.value])));
  // A dispatched three-content-word phrase can itself be the complete title
  // when a longer interpretation included an unnecessary modifier.
  const mixed = initial.length && eastAsian.test(initial[0]) ? preferredFileSearchTopics(initial[0], initial) : [];
  return topics.filter(topic => topic.roots.length >= 3 || mixed.some(term => folded(term) === topic.clue.term) ||
    !topics.some(other => other.roots.length > topic.roots.length && topic.clue.pattern.test(other.clue.term)));
}

// Match each real title separately. Prefer an entire subject over a topic
// mentioned in a subtitle or among many other concepts. Spelling guesses
// and component-only hits remain useful lower in the normal ranking.
function primaryTitleMatches(file: ObservedFile, topics: ReturnType<typeof primaryTopics>) {
  const matches = new Map<string, number>();
  if (!topics.length) return matches;
  const metadata = file.fields.find(field => field.role === 'title')!.text.split('\0');
  const titles = [...file.names, ...metadata].map(name => managedFileType(name) === 'other' ? name : basename(name, extname(name)));
  for (const title of distinct(titles)) {
    const text = folded(title);
    const roots = [...retryFeatures(title, categories)];
    if (!roots.length) continue;
    const words = text.match(/[\p{L}\p{M}\p{N}]+|[.!?;…。，！？；]/gu) ?? [];
    const titleWords = refinementWords(text.replace(/^(?:a|an|the)\s+/u, ''));
    for (const {clue, roots: wanted, refinement} of topics) {
      // Later hypotheses can identify an entire original subject. A common
      // phrase inside some longer title still only earns ordinary evidence.
      const whole = text === clue.term || sameOrderedWords(titleWords, refinementWords(clue.term));
      if (refinement && !whole) continue;
      const exact = clue.pattern.test(text);
      const near = exact ? undefined : nearPhrase(clue.words, words, true);
      if (!exact && (!near || near.label === '拼写相近')) continue;
      const coverage = roots.filter(root => wanted.some(w => w === root || sameInflection(w, root))).length / roots.length;
      const level = whole ? 2 : coverage >= .6 ? 1 : 0;
      if (level) matches.set(clue.term, Math.max(level, matches.get(clue.term) ?? 0));
    }
  }
  return matches;
}

export function fileIdentity(hit: SearchHit) {
  return isAbsolute(hit.path) ? `path:${hit.path}` : JSON.stringify([hit.source, hit.path, hit.id]);
}

const signatureOwnerPrefix = /(?:[签簽]名|[签簽]字|[签簽]章|手[签簽]|姓名|[签簽]署人|[签簽]名人|申[请請]人|作者|附件|[员員]工)$/u;
const signatureOwnerSuffix = /^(?:(?:中英文|中文|英文|[汉漢英][语語]|中英[双雙][语語])(?:版|的|[电電]子|手[写寫])*(?:[签簽][名字章]|$)|的|[签簽][名字章]|[电電]子[签簽]|手[写寫签簽]|[亲親][笔筆]|个人|個人|[资資]料|文件|[照相]片|[证證]件照|老[师師]|教授|先生|女士|同[学學])/u;

/** Check a single path component, including conventional labels next to a Chinese name. */
export function imageSearchPersonMatch(component: string, person: string) {
  const name = folded(person).trim(), text = folded(component);
  if (!name || name.length > 80 || /[/\\\p{Cc}]/u.test(name)) return false;
  const pattern = name.split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('[ ._-]*');
  for (const match of text.matchAll(new RegExp(pattern, 'gu'))) {
    const before = text.slice(0, match.index), after = text.slice(match.index + match[0].length);
    // A name must not be a prefix or suffix of another person's name.
    if (/\p{Script=Han}$/u.test(before) && /^\p{Script=Han}/u.test(name) && !signatureOwnerPrefix.test(before)) continue;
    if (/\p{Script=Han}$/u.test(name) && /^\p{Script=Han}/u.test(after) && !signatureOwnerSuffix.test(after)) continue;
    if (!eastAsian.test(name) && (/[\p{L}\p{M}\p{N}]$/u.test(before) && !signatureOwnerPrefix.test(before) ||
        /^[\p{L}\p{M}\p{N}]/u.test(after) && !signatureOwnerSuffix.test(after))) continue;
    return true;
  }
  return false;
}

// First-name inference is deliberately absent: a title attached to a surname
// can refer to many people. Prefer the longest recognized family name.
const compoundFamilies = [
  '欧阳 歐陽', '司马 司馬', '上官', '诸葛 諸葛', '皇甫', '令狐', '夏侯', '尉迟 尉遲',
  '公孙 公孫', '慕容', '长孙 長孫', '宇文', '司徒', '司空', '东方 東方', '独孤 獨孤',
  '拓跋', '南宫 南宮', '端木', '公羊', '公冶', '公良', '公西', '公输 公輸', '公仲',
  '淳于', '太叔', '太史', '太宰', '钟离 鍾離', '仲孙 仲孫', '轩辕 軒轅', '亓官',
  '司寇', '万俟 萬俟', '闻人 聞人', '澹台 澹臺', '濮阳 濮陽', '颛孙 顓孫', '百里',
  '东郭 東郭', '东门 東門', '西门 西門', '呼延', '第五', '梁丘', '闾丘 閭丘', '赫连 赫連',
  '夹谷 夾谷', '谷梁 穀梁', '乐正 樂正', '鲜于 鮮于', '子车 子車', '段干', '仉督',
].map(forms => forms.split(' '));
const surnamePairs = (
  '张張 陈陳 刘劉 赵趙 杨楊 吴吳 孙孫 郑鄭 黄黃 许許 邓鄧 谢謝 冯馮 钟鍾 卢盧 ' +
  '吕呂 蒋蔣 赖賴 韩韓 邹鄒 龙龍 钱錢 苏蘇 马馬 叶葉 谭譚 严嚴 钮鈕 车車 卫衛 ' +
  '华華 汤湯 邝鄺 鲁魯 毕畢 齐齊 罗羅 鲍鮑 费費 单單 贺賀 萧蕭 蓝藍 边邊 邬鄔 ' +
  '陆陸 顾顧 关關 万萬 宫宮 应應 宁寧 寿壽 乌烏 庞龐 龚龔 习習 闵閔 党黨 储儲 ' +
  '贾賈 练練 凤鳳 项項 兰蘭 闫閆 闾閭 国國 厉厲 芦蘆 资資 从從 连連 帅帥 师師 ' +
  '阙闕 乐樂 丰豐 郦酈 经經 郏郟 阳陽 欧歐 闻聞 温溫 阚闞 贡貢 栾欒'
).split(' ');
const singleFamilies = new Set(
  '王李林周徐朱高郭沈唐何曹梁任董丁戴夏范方石田白段崔毛杜郝孔侯邱秦康尹武姚熊邵孟柳包韦韋陶施昌傅史' +
  '彭花安葛潘奚郎滕殷雷倪郁常于邴卞成祝耿匡乜尚裴左柯牧冼卓凌舒莫洪巩鞏巫扶寇甘卜甄穆郜翟阮申邛浦牟' +
  '梅虞寅宦冀屠蒙屈曾沙鞠嵇柴支汪逄瞿涂酆宓暨班仇解翦简簡桂戚樊褚房薄甯窦竇鄂芮曲敖向皮黎辛聂聶祁焦' +
  '宗池童逯邗苗秋柏蔺藺糜米宰裘闽閩缪繆庄莊翁桑庾荣榮郗茅余勾昝祢禰亓羊符巢仝饶饒羿巍娄婁伊蔚路权權' +
  '颉頡冷益岳鄢蓟薊殳芒富隋麻庹束贲賁臧仰容劳勞仉官姜邸种種郄谈談洗佟云雲黑覃封丛叢丑仵甫僧缑緱侍令' +
  '郇弓刀查争井姬易商居农農粟袁蔡魏薛肖尤邢廖谷后游胡冉席毓艾訾雍'
);
const aliasTitles = ['老师', '老師', '教授', '先生', '女士'];
export function signaturePersonAliases(person: string): string[] {
  const name = person.normalize('NFKC').trim();
  if (!/^\p{Script=Han}{2,4}$/u.test(name) || /[教老][授师師]|[先女]生|女士|[签簽]名|[签簽]字|同[学學]|[主院处處科]任/u.test(name)) return [];
  const compound = compoundFamilies.find(forms => forms.some(form => name.startsWith(form)));
  const surname = Array.from(name)[0];
  if (compound?.includes(name)) return [];
  const pair = surnamePairs.find(forms => forms.includes(surname));
  const forms = compound ?? (pair ? [...pair] : singleFamilies.has(surname) ? [surname] : []);
  const original = forms.find(form => name.startsWith(form));
  if (!original) return [];
  return [...new Set([original,...forms].flatMap(form => aliasTitles.map(title => form + title)))];
}

export function matchedSignatureAlias(component: string, person: string): string | undefined {
  const text = component.normalize('NFKC');
  if (!aliasTitles.some(title => text.includes(title))) return;
  for (const alias of signaturePersonAliases(person)) {
    for (const occurrence of text.matchAll(new RegExp(alias, 'gu'))) {
      const before = text.slice(0, occurrence.index), after = text.slice(occurrence.index + alias.length);
      if (/[\p{Script=Latin}\p{M}]$/u.test(before) || /^[\p{Script=Latin}\p{M}]/u.test(after)) continue;
      if (imageSearchPersonMatch(before.slice(-8) + alias + after.slice(0,8), alias)) return alias;
    }
  }
}
export function signatureAliasMatch(component: string, person: string): boolean {
  return !!matchedSignatureAlias(component, person);
}

const unsignedImage = /(?:尚未|未|待|无需|無需|无|無)[签簽]|\bunsigned\b/iu;
const sampleSignature = /[签簽][名字章][\s_（(.-]*(?:模板|[说說]明|示例|[样樣]例|申[请請]表)|\b(?:template|sample|example)s?\b/iu;
export function signaturePurpose(component: string) {
  const value = folded(component).replace(/_/gu, ' ');
  return signatureWord.test(value) && !unsignedImage.test(value) && !sampleSignature.test(value);
}

function namesAnotherSigner(stem: string, person: string) {
  if (!signatureWord.test(stem)) return false;
  const text = stem.normalize('NFKC').replaceAll('_',' ').replace(languageLabels,' ').trim();
  const before = /^(\p{Script=Han}{2,4}?)[ （(.-]*(?:的|电子|電子|手写|手寫)*(?:[签簽][名字]|signatures?\b)/iu;
  const after = /(?:[签簽][名字](?:人|者)?|[签簽]署人)[ _:：.-]+(\p{Script=Han}{2,4})$/u;
  const attributed = before.exec(text)?.[1] ?? after.exec(text)?.[1];
  if (!attributed || attributed === person || /[色图圖底稿样樣章]|^(?:手写|手寫|电子|電子|本人|个人|個人|透明|扫描|掃描|附件|数字|數字)$/u.test(attributed)) return false;
  return signaturePersonAliases(attributed).length > 0;
}

type SignatureImageFile = Pick<SearchHit,'name'|'path'|'signature_image'>;
function signatureImagePath(hit: SignatureImageFile) {
  const pieces = hit.path.split(/[/\\]/u);
  const filename = pieces.pop() || hit.name;
  // A system login or volume name does not identify every image inside it.
  if (/^(?:[a-z]:)?[/\\](?:users|home|volumes)[/\\]/iu.test(hit.path)) pieces.splice(0, 3);
  return {pieces, stem: basename(filename, extname(filename))};
}

export function signatureImageEvidence(hit: SignatureImageFile, person: string) {
  const {pieces,stem} = signatureImagePath(hit);
  const filenamePerson = imageSearchPersonMatch(stem, person);
  const directoryPerson = pieces.some(component => imageSearchPersonMatch(component, person));
  const conflictingOwner = !filenamePerson && namesAnotherSigner(stem, person);
  const alias = !conflictingOwner && !filenamePerson && !directoryPerson &&
    (signatureAliasMatch(stem, person) || pieces.some(component => signatureAliasMatch(component, person)));
  return {
    filenamePerson, directoryPerson,
    signatureHint: !unsignedImage.test(stem.replace(/_/gu, ' ')) && !sampleSignature.test(stem.replaceAll('_',' ')) && (signaturePurpose(stem) || pieces.some(signaturePurpose)),
    ...(alias && {alias: true}),
    ...(conflictingOwner && {conflictingOwner: true}),
    ...(hit.signature_image?.appearance === 'ink_like' && {inkLike: true}),
  };
}

// Bind an explicit label to a signature, allowing conventional separators, a second
// language, or words such as “版”. A language elsewhere in the path is not a label.
const labelGroup = '(?:'+languageLabels.source+')(?:(?:[\\s_、，,+&/()（）-]|和|及|与|與|and)+(?:'+languageLabels.source+'))*';
const sigDescriptor = '(?:(?:[电電]子|手[写寫]|[亲親][笔筆])?[签簽][名字章]|(?:electronic |handwritten |digital |e-?)?signatures?|autographs?)';
const descriptorSep = '(?:[\\s_.,·:：()（）\\[\\]【】/-]|的|版本?|[两兩]版|[双雙][语語]|\\bversions?\\b|\\bin\\b)*';
const pairedLanguageLabel = new RegExp('('+labelGroup+')'+descriptorSep+sigDescriptor+'|'+sigDescriptor+descriptorSep+'('+labelGroup+')','giu');
function boundLanguageLabels(component: string) {
  const text = normalized(component).replaceAll('_',' ');
  const labels = new Set<SignatureLanguage>();
  for (const match of text.matchAll(pairedLanguageLabel)) {
    const value = match[1] ?? match[2];
    const start = match.index + (match[1] ? 0 : match[0].length - value.length);
    for (const language of languagesInText(text,start,start+value.length)) labels.add(language);
  }
  return labels;
}

// “英文.png” may label a file in a dedicated signature folder. “英文课件.png”
// and an unrelated “English” directory elsewhere in the path cannot do so.
function languageOnly(component: string, person: string) {
  const text = folded(component).replaceAll('_',' ');
  const name = folded(person).trim();
  const rest = imageSearchPersonMatch(component,person) ? text.replace(name,' ') : text;
  const residue = rest.replace(languageLabels,' ').replace(/版本?|[两兩]版|\b(?:versions?|and)\b|和|及|与|與|[\s\p{P}&+]/giu,'');
  return residue ? [] : signatureLabelLanguages(rest);
}

export function signatureImageLanguages(hit: SignatureImageFile, person: string) {
  const actualName = hit.path.split(/[/\\]/u).at(-1) || hit.name;
  if (managedFileType(actualName) !== 'image') return [];
  const clues = signatureImageEvidence(hit,person);
  if (clues.conflictingOwner || !clues.signatureHint || !(clues.filenamePerson || clues.directoryPerson)) return [];
  const {stem,pieces} = signatureImagePath(hit), parent = pieces.at(-1) ?? '', grandparent = pieces.at(-2) ?? '';
  const labels = signaturePurpose(stem) ? boundLanguageLabels(withoutLanguageOwner(stem,person)) : new Set<SignatureLanguage>();
  if (signaturePurpose(parent)) {
    for (const language of languageOnly(stem,person)) labels.add(language);
  }
  if (signaturePurpose(parent) && (clues.filenamePerson || imageSearchPersonMatch(parent,person) || imageSearchPersonMatch(grandparent,person))) {
    for (const language of boundLanguageLabels(withoutLanguageOwner(parent,person))) labels.add(language);
  }
  if (imageSearchPersonMatch(parent,person) && signaturePurpose(stem) ||
      imageSearchPersonMatch(grandparent,person) && signaturePurpose(grandparent)) {
    for (const language of languageOnly(parent,person)) labels.add(language);
  }
  return signatureLanguageOrder.filter(language => labels.has(language));
}

export function rankSignatureImages(person: string, groups: readonly (readonly SearchHit[])[], phase: 'person'|'widen',
  requestedLanguages: readonly SignatureLanguage[] = []) {
  const images = new Map<string, {hit: SearchHit; score: number; languages: SignatureLanguage[]}>();
  for (const group of groups) for (const hit of group) {
    const actualName = basename(hit.path || hit.name);
    if (hit.kind !== 'file' || !extname(actualName) || managedFileType(actualName) !== 'image') continue;
    const {filenamePerson, directoryPerson, signatureHint, alias, inkLike, conflictingOwner} = signatureImageEvidence(hit, person);
    if (conflictingOwner) continue;
    const owner = filenamePerson ? 2 : directoryPerson ? 1 : 0;
    if (!owner && !(alias && (inkLike || signatureHint)) && (phase === 'person' || !signatureHint)) continue;
    let tier = 0;
    if (owner && signatureHint) tier = 5;
    else if (owner && inkLike) tier = 4;
    else if (alias && inkLike) tier = 3;
    else if (owner) tier = 2;
    else if (alias && signatureHint) tier = 1;
    const languages = requestedLanguages.length && owner && signatureHint ?
      signatureImageLanguages(hit,person).filter(language => requestedLanguages.includes(language)) : [];
    const score = tier * 16 + languages.length * 6 + owner * 2 + Number(signaturePurpose(actualName)) + Number(!!inkLike) * 0.5;
    const id = fileIdentity(hit);
    if (!images.has(id) || images.get(id)!.score < score) images.set(id, {hit, score, languages});
  }
  const sorted = [...images.values()].sort((a,b) => b.score - a.score);
  // Many versions in one language must not push the other requested version off the first page.
  const representatives = requestedLanguages.flatMap(language => sorted.find(row => row.languages.includes(language)) ?? []);
  return [...new Set([...representatives,...sorted])].slice(0,12).map(({hit,languages}) => {
    if (!languages.length) return hit;
    const reason = '文件名或目录标注：' + languages.map(language => language === 'zh' ? '中文签名' : '英文签名').join('、');
    return {...hit,reasons:[reason,...hit.reasons.filter(old => !old.startsWith('文件名或目录标注：'))]};
  });
}

/** Keep weak title/appearance clues out of the exact owner-and-purpose count. */
export function summarizeSignatureImages(person: string, hits: readonly SearchHit[], requestedLanguages: readonly SignatureLanguage[] = []) {
  const languages = {requested: [...new Set(requestedLanguages)], zh: 0, en: 0};
  const counts = {filenamePerson: 0, directoryPerson: 0, signatureHint: 0, paired: 0};
  let alias = 0, aliasInk = 0, exactInk = 0;
  for (const hit of hits) {
    const clues = signatureImageEvidence(hit, person);
    if (clues.conflictingOwner) continue;
    counts.filenamePerson += Number(clues.filenamePerson);
    counts.directoryPerson += Number(clues.directoryPerson);
    counts.signatureHint += Number(clues.signatureHint);
    counts.paired += Number((clues.filenamePerson || clues.directoryPerson) && clues.signatureHint);
    if (languages.requested.length) for (const language of signatureImageLanguages(hit,person)) languages[language]++;
    if (clues.alias) { alias++; if (clues.inkLike) aliasInk++; }
    else if ((clues.filenamePerson || clues.directoryPerson) && !clues.signatureHint && clues.inkLike) exactInk++;
  }
  return {...counts, ...(alias && {alias}), ...(aliasInk && {aliasInk}), ...(exactInk && {exactInk}),
    ...(languages.requested.length && {languages})};
}

// Broadening reaches other owners' files. Admit only standalone signature
// labels; the model must explicitly choose the new filename/directory probe.
const signatureRetryPhrase = /^(?:(?:[电電]子|手[写寫]|[亲親][笔筆]|[数數][字碼]|[个個]人)?(?:[签簽][名字章]|署名)|手[签簽]|(?:(?:electronic|digital|handwritten|hand[- ]written|personal) )?signatures?|autographs?|e[- ]?signature)$/iu;
const signatureKey = (word: string) => folded(word).trim().replace(/[_-]+/gu, ' ').replace(/\s+/gu, ' ');
export function planSignatureImageRetry(person: string, offered: readonly string[], tried: readonly string[], missingLanguages: readonly SignatureLanguage[] = []) {
  const languageTerms = new Set(signatureLanguageRetryTerms(missingLanguages).map(signatureKey));
  const terms: string[] = [], rejected: {term: string;reason: RetryRejection}[] = [];
  const seen = new Set([...tried, person].map(signatureKey));
  const representatives = [...new Set(missingLanguages)].flatMap(language => {
    const choices = languageProbes[language].map(signatureKey);
    const value = offered.find(word => !/\p{Cc}/u.test(word) && choices.includes(signatureKey(word)) && !seen.has(signatureKey(word)));
    return value ? [value] : [];
  });
  for (const value of [...representatives,...offered.filter(word => !representatives.includes(word))]) {
    const term = value.trim(), key = signatureKey(term);
    let reason: RetryRejection|undefined;
    if (!term || term.length > 120 || /\p{Cc}/u.test(value)) reason = 'invalid';
    else if (seen.has(key)) reason = 'already_tried';
    else if (!languageTerms.has(key) && !signatureRetryPhrase.test(key)) reason = 'qualifier_mismatch';
    else if (!languageTerms.has(key) && [...seen].some(prior => signatureRetryPhrase.test(prior) && key.includes(prior))) reason = 'equivalent';
    else if (terms.length >= 3) reason = 'limit';
    if (reason) rejected.push({term, reason});
    else { terms.push(term); seen.add(key); }
  }
  return {terms, rejected};
}

export function summarizeFileEvidence(hits: SearchHit[], tried: string[], groups?: readonly SearchHit[][], primaryTerms?: readonly string[]): FileSearchReviewInput['evidence'] {
  const files = new Map<string, {visible: Set<SearchHit>; raw: Set<SearchHit>}>(), names = new Set<string>();
  for (const hit of hits) {
    if (hit.kind !== 'file') continue;
    const key = fileIdentity(hit);
    const previous = files.get(key);
    if (previous) previous.visible.add(hit);
    else {
      files.set(key, {visible: new Set([hit]), raw: new Set()});
      names.add(folded(hit.name || basename(hit.path)));
    }
  }
  // Rendering chooses one excerpt. A review can use all live observations
  // for that same ranked file, without adding files outside the result list.
  for (const group of groups ?? []) for (const hit of group) {
    if (hit.kind === 'file') files.get(fileIdentity(hit))?.raw.add(hit);
  }
  // Only strings supplied by the caller as retrieval probes may enter this output.
  const probes = distinct(tried.map(value => value.trim()).filter(value => value && value.length <= 120)).slice(0, 24).map(value => compileClue(value));
  const topics = primaryTopics(primaryTerms, tried);
  const clues = probes.map(({value: term}) => ({term, titlePhrase: 0, snippetPhrase: 0, indexOnly: 0}));
  const top = [];
  for (const {visible, raw} of files.values()) {
    const versions = [...(raw.size ? raw : visible)].map(observedFile);
    const row = {title: [] as number[], snippet: [] as number[], index: [] as number[], reference: false, ...(primaryTerms && {core: [] as number[]})};
    const cores = new Map<string, number>(), whole: number[] = [];
    if (top.length < 4) for (const file of versions) for (const [term, level] of primaryTitleMatches(file, topics))
      cores.set(term, Math.max(cores.get(term) ?? 0, level));
    for (const [i, clue] of probes.entries()) {
      let title = false, body = false, index = false;
      for (const file of versions) {
        for (const field of file.fields) {
          if (field.role === 'author' || !field.text || (field.role === 'body' ? body : title)) continue;
          if (!literalIn(clue, field, file) && !(clue.words.length > 1 && nearby(clue, field))) continue;
          if (field.role === 'body') body = true;
          else title = true;
        }
        index ||= file.indexed.has(clue.term) || (clue.words.length > 1 && clue.words.every(word => file.indexed.has(word)));
        if (title && body) break;
      }
      if (title) {
        clues[i].titlePhrase++; row.title.push(i);
        if (cores.has(clue.term)) row.core?.push(i);
        if (cores.get(clue.term) === 2) whole.push(i);
      }
      if (body) {clues[i].snippetPhrase++; row.snippet.push(i);}
      if (index && !title && !body) {clues[i].indexOnly++; row.index.push(i);}
    }
    if (top.length < 4) {
      row.reference = versions.some(referenceTitle);
      top.push(whole.length ? {...row, whole} : row);
    }
  }
  return {total: files.size, uniqueNames: names.size, clues, top};
}

function looksLikeReferenceTitle(name: string) {
  const extension = extname(name);
  const hasExtension = /^[.][a-z0-9]{1,5}$/u.test(extension);
  if (hasExtension && managedFileType(name) !== 'document') return false;
  const title = (hasExtension ? name.slice(0, -extension.length) : name).replace(/[_-]+/gu, ' ').trim();
  return /(?:^|[:：]\s*)(?:(?:an?|the)\s+)?(?:handbook|textbook|manual|study guide|lecture notes|course notes)\s+(?:of|on|for|to|in)\b/u.test(title)
    || /\b(?:handbook|textbook|manual|study guide|lecture notes|course notes)(?:\s*\([^)]*\))?$/u.test(title)
    || /(?:手册|教材|讲义)(?:\s*[（(][^）)]*[）)]|\s*第[\d一二三四五六七八九十]+版)?$/u.test(title);
}

function referenceTitle(file: ObservedFile) {
  return file.fields.some(field => (field.role === 'name' || field.role === 'title')
    && field.folded.split('\0').some(looksLikeReferenceTitle));
}

type Evidence = ReturnType<typeof searchEvidence>;
function assess(hit: SearchHit, evidence: Evidence, primary: ReturnType<typeof primaryTopics>) {
  const file = observedFile(hit), {fields, indexed} = file;
  const body = fields[fields.length - 1];
  const scores = new Map<string, number>();
  const verifiedProbes = new Set<string>();
  const reasons: string[] = [];
  let preview = 0, topical = false, verifiedPhrase = false, visible = false;
  for (const clue of evidence) {
    const {value, term, key, literal, supporting, expanded, fragment, exact, weight} = clue;
    const matches = (field: Field) => literalIn(clue, field, file);
    if (matches(body)) preview += weight;
    else if (fragment && body.folded.includes(term)) preview += weight / 4;
    const field = fields.find(matches);
    let score = 0, reason = '';
    let observedPhrase = false;
    if (field) {
      score = field.weight + (exact.test(field.text) ? 0.1 : 0);
      reason = `${field.label}命中：${value}`;
      visible ||= !supporting && (field.role !== 'author' || matches(body));
      observedPhrase = clue.compound && !supporting && (field.role !== 'author' || matches(body));
      verifiedPhrase ||= observedPhrase;
    } else if (!literal && !supporting) {
      for (const source of fields) {
        const near = nearby(clue, source);
        if (near) {
          score = source.weight * near.factor;
          reason = `${source.label}${near.label}：${value} → ${near.observed}`;
          if (source === body) preview += weight * near.factor;
          visible ||= source.role !== 'author';
          verifiedPhrase ||= clue.compound && source.role !== 'author';
          observedPhrase = clue.compound && source.role !== 'author' && near.label !== '拼写相近';
          break;
        }
      }
      if (!score && !indexed.has(term) && fragment) {
        const partial = fields.find(field => field.folded.includes(term));
        if (partial) {
          score = partial.weight / 4;
          reason = `${partial.label}部分命中：${value}`;
        }
      }
    }
    if (!score && !literal && indexed.has(term)) score = 2;
    if (score) {
      if (observedPhrase && clue.roots.length) verifiedProbes.add(term);
      if (!supporting) topical = true;
      scores.set(key, Math.max(scores.get(key) ?? 0, score * weight * (supporting ? 0.18 : 1)));
      if (reason && !supporting) reasons.push(reason + (expanded ? '（扩展线索）' : ''));
    }
  }
  // The worker may have a verified vector match even when its excerpt uses another language.
  const semantic = hit.reasons.some(reason => reason.includes('正文含义相近'));
  const core = primaryTitleMatches(file, primary);
  return {scores, reasons: reasons.slice(0, 5), preview, semantic, topical, verifiedPhrase, verifiedProbes, core, reference: visible && referenceTitle(file)};
}

// A reordered, inflected or nested phrase repeats the same evidence. Require
// two independently observed probes with disjoint meaningful roots.
function independentPair(confirmed: Set<string>, probes: Map<string, Evidence[number]>, required?: Set<string>) {
  const observed = [...confirmed].map(term => probes.get(term)!);
  for (const [i, first] of observed.entries()) {
    for (const second of observed.slice(i + 1)) {
      if (required && !required.has(first.term) && !required.has(second.term)) continue;
      if (first.term.includes(second.term) || second.term.includes(first.term)) continue;
      if (!first.roots.some(a => second.roots.some(b => sameInflection(a, b)))) return [first.value, second.value];
    }
  }
}

// When the full topic is absent, a short title can still cover most of the
// subject in the user's language or its stable translation. A word in a
// passage, or a substring of a longer filename, does not establish this.
function partialSubjectTitle(hit: SearchHit, reasons: Set<string>, subjects: readonly string[]) {
  if (!subjects.length) return;
  const titles = [basename(hit.name, extname(hit.name)), ...[...reasons].flatMap(reason => /^标题：(.+)$/u.exec(reason)?.[1] ?? [])];
  for (const name of titles) {
    const title = folded(name).trim();
    if (!/^(?:[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}|[a-z]{6,}(?: [a-z]+)*)$/u.test(title) ||
        isSupporting(title, generic) || isSupporting(title, categories)) continue;
    const size = title.replace(/\s/gu, '').length;
    const match = subjects.find(value => {
      const subject = folded(value);
      return subject !== title && size >= .6 * subject.replace(/\s/gu, '').length && literalPattern(title, false).test(subject);
    });
    if (match) return match;
  }
}

function documentPreference(hit: SearchHit) {
  const extension = extname(hit.path || hit.name).toLowerCase() || extname(hit.name).toLowerCase();
  const document = /^\.(?:pdf|epub|djvu|docx?|odt|rtf|tex)$/u.test(extension);
  if (/(?:^|[\\/])(?:node_modules|caches?|\.cache|site-packages|__pycache__|deriveddata|\.git)(?:[\\/]|$)/iu.test(hit.path)) return document ? 0.85 : 0.25;
  if (/^\.(?:js|jsx|mjs|cjs|ts|tsx|py|swift|c|cpp|h|hpp|java|json|map|lock|log)$/u.test(extension)
      || /^(?:license|copying)(?:[.-]|$)/iu.test(hit.name)) return 0.4;
  if (document) return 1.4;
  return 1;
}

export function rankFileSearchHits(query: string, terms: string[], groups: SearchHit[][], primaryTerms?: readonly string[]): SearchHit[] {
  const evidence = searchEvidence(query, terms);
  if (!evidence.length) return [];
  const literalOnly = queryParts(query).literal === 'quoted' || literalCluesOnly(fileSearchTerms(query));
  const wantsDocument = wantsSearchDocument(query);
  const paperRequest = /\b(?:papers?|articles?|thes(?:is|es))\b|论文|学术文章|研究文章/iu.test(query)
    && !/\b(?:handbooks?|textbooks?|manuals?|(?:lecture|course) notes|study guides?)\b|教材|课本|手册|讲义/iu.test(query);
  const topicKeys = new Set(evidence.filter(clue => !clue.contextual).map(clue => clue.key));
  const mixed = preferredFileSearchTopics(query, primaryTerms ?? terms);
  const originalSubjects = mixed.length ? originalSubjectProbes(originalClues(query), mixed[0]) : [];
  const subjects = [...mixed.slice(1, 2), ...originalSubjects];
  mixed.push(...originalSubjects);
  const mixedKeys = new Set(mixed.map(value => folded(value)));
  const primary = primaryTopics(wantsDocument ? primaryTerms : mixed, terms);
  const primaryKeys = new Set(primary.filter(topic => !topic.refinement).map(({clue}) => clue.term));
  const probes = new Map(evidence.filter(clue => clue.roots.length).map(clue => [clue.term, clue]));
  const acronyms = new Set(evidence.filter(clue => /^[A-Z]{2,8}$/u.test(clue.value)).map(clue => clue.key));
  const contextOnly = topicKeys.size === 0;
  type Candidate = {sources: Set<string>; topical: boolean; semantic: boolean; verifiedPhrase: boolean; verifiedProbes: Set<string>; corroborated: boolean; mixedSubject: number; core: number; titleProof?: {level: number; term: string}; reference: boolean; action: SearchHit; excerpt: SearchHit; preview: number; support: Map<string, number>; score: number; votes: number; reasons: Set<string>};
  const files = new Map<string, Candidate>();
  for (const hits of groups) {
    const seen = new Set<string>();
    for (const [index, hit] of hits.entries()) {
      if (hit.kind !== 'file') continue;
      // Display text is folded for matching. File identities retain the exact filesystem spelling.
      const key = fileIdentity(hit);
      const match = assess(hit, evidence, primary);
      const semantic = match.semantic && !literalOnly;
      const preview = match.preview + (hit.snippet.trim() ? 0.1 : 0);
      const file: Candidate = files.get(key) ?? {sources: new Set<string>(), topical: false, semantic: false, verifiedPhrase: false, verifiedProbes: new Set<string>(), corroborated: false, mixedSubject: 0, core: 0, reference: false, action: hit, excerpt: hit, preview: -1, support: new Map<string, number>(), score: 0, votes: 0, reasons: new Set<string>()};
      if (file.action.id.startsWith('spot-') && !hit.id.startsWith('spot-')) file.action = hit;
      // A second verified excerpt for the same native PDF comes from a later
      // search pass. On equal support show the new evidence in the review.
      const newerPdfExcerpt = hit.source === file.excerpt.source && hit.id === file.excerpt.id
        && hit.label === 'PDF 正文片段' && file.excerpt.label === hit.label;
      if (preview > file.preview || (preview === file.preview && (hit === file.action || newerPdfExcerpt))) {
        file.excerpt = hit;
        file.preview = preview;
      }
      // A title from one source and an author from another corroborate the same path.
      for (const [term, score] of match.scores) file.support.set(term, Math.max(score, file.support.get(term) ?? 0));
      file.topical ||= match.topical;
      file.semantic ||= semantic;
      file.verifiedPhrase ||= match.verifiedPhrase;
      for (const [term, level] of match.core) {
        file.core = Math.max(file.core, level);
        if (!file.titleProof || level > file.titleProof.level) file.titleProof = {term, level};
        file.reasons.add('题名主体命中：' + term);
      }
      for (const term of match.verifiedProbes) file.verifiedProbes.add(term);
      file.reference ||= match.reference;
      if (match.topical || semantic) file.sources.add(hit.source);
      if ((match.scores.size || semantic) && !seen.has(key)) {
        file.votes += 1 / (index + 1);
        seen.add(key);
      }
      for (const reason of [...hit.reasons, ...match.reasons]) file.reasons.add(reason);
      files.set(key, file);
    }
  }
  const frequency = new Map<string, number>();
  for (const file of files.values()) for (const term of file.support.keys()) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  for (const file of files.values()) {
    const preference = wantsDocument ? documentPreference(file.action) : 1;
    file.verifiedPhrase &&= preference > 0.4;
    if (preference < 1) file.core = 0;
    if ([...file.verifiedProbes].some(term => mixedKeys.has(term))) file.mixedSubject = 2;
    else {
      const partial = partialSubjectTitle(file.action, file.reasons, subjects);
      if (partial) {
        file.mixedSubject = 1;
        file.topical = true;
        file.score = 1;
        file.reasons.add('题名部分对应原主题：' + partial);
      }
    }
    if (file.topical) {
      if (preference <= 0.4) {
        const matchedTopics = [...file.support.keys()].filter(term => topicKeys.has(term));
        // A common word in source code or cached package metadata is not enough
        // to identify a paper described by several independent clues.
        const loneTopic = matchedTopics.length === 1 ? matchedTopics[0] : undefined;
        if (contextOnly || (loneTopic && !loneTopic.includes(' ') && (topicKeys.size > 1 || acronyms.has(loneTopic)))) continue;
      }
      if (preference > 1) file.reasons.add('文档格式符合查询');
      for (const [term, score] of file.support) {
        const prevalence = (frequency.get(term) ?? 1) / files.size;
        file.score += score * (wantsDocument ? 1 - 0.42 * prevalence : 1);
      }
      file.score *= preference;
      if (paperRequest && file.reference) {
        file.core = 0;
        file.score *= 0.82;
        file.reasons.add('题名提示讲义、教材或手册');
      }
      if ((paperRequest || file.mixedSubject === 2) && file.verifiedPhrase) {
        const pair = independentPair(file.verifiedProbes, probes);
        if (pair) {
          file.corroborated = true;
          file.reasons.add(`已核实独立检索短语：${pair.join('、')}`);
          // Two distinct original topics can corroborate a stronger new
          // discovery even if its filename is just a catalog number.
          const original = new Set([...file.verifiedProbes].filter(term => primaryKeys.has(term)));
          if (!file.reference && preference >= 1 && original.size) {
            if (independentPair(original, probes)) file.core = 2;
            else if (independentPair(file.verifiedProbes, probes, original)) file.core = Math.max(1, file.core);
          }
        }
      }
    } else if (file.semantic && !file.support.size && preference >= 1) file.score = 1;
  }
  const ranked = [...files.values()].filter(file => file.score > 0)
    .sort((a, b) => b.mixedSubject - a.mixedSubject || b.core - a.core || Number(b.corroborated) - Number(a.corroborated) || Number(b.verifiedPhrase) - Number(a.verifiedPhrase) || b.score - a.score || b.votes - a.votes);
  const seenProofs = new Set<string>(), independent: Candidate[] = [], copies: Candidate[] = [];
  for (const file of ranked) {
    // Distinct paths still have their own actions. Defer copies only when their
    // displayed names, matched clues and supporting previews provide the same evidence.
    const proof = JSON.stringify([folded(file.action.name || basename(file.action.path)), [...file.support].sort(([a], [b]) => a.localeCompare(b)),
      file.preview > 0.1 ? folded(file.excerpt.snippet) : '']);
    if (seenProofs.has(proof)) copies.push(file);
    else {independent.push(file); seenProofs.add(proof);}
  }
  return [...independent, ...copies].slice(0, 12)
    .map(({action, excerpt, reasons, sources, titleProof}) => {
      if (sources.size > 1 || (sources.size === 1 && !sources.has(action.source))) reasons.add(`匹配来源：${[...sources].join('、')}`);
      if (action.source !== excerpt.source && excerpt.snippet) reasons.add(`片段来自 ${excerpt.source}`);
      const first = titleProof ? [(titleProof.level === 2 ? '完整题名命中：' : '题名主体命中：') + titleProof.term] : [];
      return {...action, snippet: excerpt.snippet, label: excerpt.label, reasons: [...new Set([...first, ...reasons])]};
    });
}
