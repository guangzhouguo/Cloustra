import {unzipSync} from 'fflate';
import {SaxesParser, type SaxesTagNS} from 'saxes';
import type {EmbeddedSignatureResult} from './file-search-embedded.js';
import {imageSearchPersonMatch} from './file-search-ranking.js';
import {detectOfficeKind} from './uw/office-preview.js';

type Level = EmbeddedSignatureResult['level'];
type Result = EmbeddedSignatureResult;
const strength: Level[] = ['none', 'person', 'person_and_signature', 'signature_image_clue'];
const signature = /(?:[签簽][名字]|手[签簽]|手[写寫][签簽]|亲笔署名|親筆署名|\b(?:signatures?|autographs?|signed by)\b)/iu;
const invalidLabel = /(?:数字证书|數位憑證|数字签名|數位簽章|证书|證書|憑證|[签簽]名[值域]|[样樣]例|示例|模板|(?:[尚未待需请請]|无需|無需)[签簽]|代[码碼][签簽]|\b(?:certificat\w*|digitally signed|digital signature|cryptograph\w*|unsigned|sample|example|template|placeholder|required)\b)/iu;
const otherPicture = /(?:标志|標誌|商标|商標|徽[章标標]|[照相]片|证件照|證件照|肖像|二维码|二維碼|公章|印章|\b(?:logos?|photos?|photographs?|portraits?|headshots?|seals?|stamps?|badges?|qr[ -]?codes?)\b)/iu;
const labelOnly = /^(?:(?:本人|申请人|申請人|经办人|經辦人|审核人|審核人|负责人|負責人|author|applicant|reviewer|signer)\s*)?(?:[签簽][名字]|手[签簽]|手[写寫][签簽]|电子[签簽]名|電子簽名|(?:handwritten |electronic )?signature|signed by)\s*[:：]?$/iu;
function wrongPicture(text: string) {
  return otherPicture.test(text.replace(/[_./-]+/gu, ' ').replace(/([a-z])([A-Z])/gu, '$1 $2'));
}
function levelOf(raw: string, person: string): Level {
  const text = raw.normalize('NFKC').replace(/[_\s]+/gu, ' ').trim();
  if (!imageSearchPersonMatch(text, person)) return 'none';
  if (!signature.test(text) || invalidLabel.test(text)) return 'person';
  const name = person.normalize('NFKC').trim().split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join(' +');
  const sep = "[\\s:：、,，()（）\\[\\]【】'’的-]*";
  const role = '(?:[签簽][名字](?:人|者)?|手[签簽]|亲笔署名|親筆署名|(?:handwritten |electronic )?signature(?: of)?|autograph(?: of)?|signed by)';
  const pattern = new RegExp('(?:' + role + sep + '(' + name + ')|(' + name + ')' + sep + "(?:s\\s+)?(?:的|之|电子|電子)?\\s*" + role + ')', 'igu');
  for (const match of text.matchAll(pattern)) {
    const start = match.index + (match[1] ? match[0].length - match[1].length : 0);
    const end = start + (match[1] ?? match[2]).length;
    const before = text.slice(0, start), after = text.slice(end);
    // Delimit this occurrence so another valid mention does not bless a longer person's name.
    if (imageSearchPersonMatch(before.slice(-8) + text.slice(start, end) + after.slice(0, 8), person)) return 'person_and_signature';
  }
  return 'person';
}
function empty(): Result { return {status: 'unconfirmed', level: 'none', limited: false}; }
function record(result: Result, level: Level, unit: 'page' | 'paragraph', location: number) {
  if (strength.indexOf(level) <= strength.indexOf(result.level)) return;
  Object.assign(result, {level, status: level === 'signature_image_clue' ? 'matched' : 'unconfirmed', unit, location});
}
const bounded = () => Object.assign(new Error(), {budget: true});
function xml(bytes: Uint8Array, open: (tag: SaxesTagNS) => void, close?: (tag: SaxesTagNS) => void, text?: (value: string) => void) {
  const parser = new SaxesParser({xmlns: true});
  parser.on('doctype', () => { throw new Error(); });
  const normalizedTag = (tag: SaxesTagNS) => {
    // ISO Strict packages use different namespace URIs for the same artwork.
    if (tag.uri.startsWith('http://purl.oclc.org/ooxml/')) {
      tag.uri = tag.uri.replace('http://purl.oclc.org/ooxml/wordprocessingml/', 'http://schemas.openxmlformats.org/wordprocessingml/2006/')
        .replace('http://purl.oclc.org/ooxml/drawingml/', 'http://schemas.openxmlformats.org/drawingml/2006/');
    }
    return tag;
  };
  parser.on('opentag', tag => open(normalizedTag(tag)));
  if (close) parser.on('closetag', tag => close(normalizedTag(tag)));
  if (text) { parser.on('text', text); parser.on('cdata', text); }
  const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : 'utf-8';
  parser.write(new TextDecoder(encoding, {fatal: true}).decode(bytes)).close();
}
const docNs = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawNs = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const legacyNs = 'urn:schemas-microsoft-com:vml';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const objectNs = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const pictureNs = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
function attr(tag: SaxesTagNS, name: string, uri = '') {
  return Object.values(tag.attributes).find(a => a.local === name && (a.uri === uri || uri === relNs && a.uri === 'http://purl.oclc.org/ooxml/officeDocument/relationships'))?.value ?? '';
}
type Graphic = {ids: string[]; alt: string; inline: boolean; curves: number};
async function inspectDocx(data: Buffer, person: string): Promise<Result> {
  detectOfficeKind(data, 'document.docx', {requireMainPartBinding: true});
  const main = 'word/document.xml', relations = 'word/_rels/document.xml.rels';
  const result = empty();
  const parts = unzipSync(data, {filter: entry => {
    if (/^word\/(?:header|footer|footnotes|endnotes)\d*\.xml$/u.test(entry.name)) result.limited = true;
    if (entry.name !== main && entry.name !== relations) return false;
    if (entry.originalSize > 2 * 1024 * 1024) throw bounded();
    return true;
  }});
  const links = new Map<string, string>();
  if (parts[relations]) xml(parts[relations], tag => {
    if (tag.uri !== 'http://schemas.openxmlformats.org/package/2006/relationships' || tag.local !== 'Relationship' ||
        ![relNs + '/image','http://purl.oclc.org/ooxml/officeDocument/relationships/image'].includes(attr(tag, 'Type')) || (attr(tag, 'TargetMode') || 'Internal') !== 'Internal') return;
    const target = attr(tag, 'Target').replace(/^(?:\.\/|\/word\/)/u, '');
    if (/^media\/[\p{L}\p{M}\p{N}_ .-]+$/u.test(target)) links.set(attr(tag, 'Id'), 'word/' + target);
  });
  const body = {depth: 0, hidden: 0, text: 0};
  let hiddenRun = false, truncated = false;
  let paragraph = 0, p: {text: string; graphics: Graphic[]} | undefined, drawing: Graphic | undefined;
  const candidates: {paragraph: number; media: string[]}[] = [];
  const concealed = (tag: SaxesTagNS) => tag.uri === docNs && ['del','moveFrom','txbxContent'].includes(tag.local) ||
    tag.uri === 'http://schemas.openxmlformats.org/markup-compatibility/2006' && tag.local === 'Fallback';
  xml(parts[main], tag => {
    if (tag.uri === docNs && tag.local === 'body') body.depth++;
    if (!body.depth) return;
    if (concealed(tag)) body.hidden++;
    if (body.hidden || truncated) return;
    if (tag.uri === docNs && tag.local === 'r') hiddenRun = false;
    if (tag.uri === docNs && ['vanish','webHidden','specVanish'].includes(tag.local) &&
        !/^(?:0|false|off)$/iu.test(attr(tag, 'val', docNs))) hiddenRun = true;
    if (hiddenRun) return;
    if (tag.uri === docNs) {
      if (tag.local === 'p') {
        if (++paragraph > 2400) { result.limited = true; truncated = true; return; }
        p = {text: '', graphics: []};
      }
      if (!p) return;
      if (tag.local === 't') body.text++;
      if (tag.local === 'tab' || tag.local === 'br') p.text += ' ';
      if (tag.local === 'drawing' || tag.local === 'pict') {
        drawing = {ids: [], alt: '', inline: tag.local === 'pict', curves: 0};
        p.graphics.push(drawing);
      }
    }
    if (!drawing) return;
    if (tag.uri === objectNs && tag.local === 'inline') drawing.inline = true;
    if ((tag.uri === objectNs && tag.local === 'docPr') || (tag.uri === pictureNs && tag.local === 'cNvPr') || tag.uri === legacyNs && tag.local === 'shape') {
      drawing.alt += ' ' + ['name','descr','title','alt'].map(key => attr(tag, key)).join(' ');
    }
    if (tag.uri === drawNs && tag.local === 'blip') drawing.ids.push(attr(tag, 'embed', relNs));
    if (tag.uri === legacyNs && tag.local === 'imagedata') drawing.ids.push(attr(tag, 'id', relNs));
    if (tag.uri === drawNs && ['quadBezTo','cubicBezTo'].includes(tag.local)) drawing.curves++;
    if (tag.uri === legacyNs && (tag.local === 'curve' || tag.local === 'shape' && /(?:c|qb)\s*[-\d]/iu.test(attr(tag, 'path')))) drawing.curves++;
  }, tag => {
    if (!body.depth) return;
    if (body.hidden) { if (concealed(tag)) body.hidden--; return; }
    if (tag.uri !== docNs || truncated) return;
    if (tag.local === 'r') hiddenRun = false;
    if (hiddenRun) return;
    if (tag.local === 'body') body.depth--;
    if (tag.local === 't' && p) body.text--;
    if (tag.local === 'drawing' || tag.local === 'pict') drawing = undefined;
    if (tag.local !== 'p' || !p) return;
    const text = p.text.trim(), level = levelOf(text, person);
    record(result, level, 'paragraph', paragraph);
    for (const graphic of p.graphics) {
      const alt = levelOf(graphic.alt, person);
      // Alt text describes this graphic; a bare image or a floating logo on the same
      // page cannot promote a name. For unlabeled graphics require an inline field.
      if (alt === 'person' || alt === 'person_and_signature') record(result, alt, 'paragraph', paragraph);
      const selfDescribed = alt === 'person_and_signature';
      const neutralAlt = graphic.alt.replace(/\b(?:picture|image|drawing)\s*\d*\b/giu, '').trim();
      if (signature.test(graphic.alt) && !selfDescribed && !labelOnly.test(neutralAlt)) continue;
      const explicit = selfDescribed || graphic.inline && labelOnly.test(neutralAlt) && text.length <= 72 &&
        (level === 'person_and_signature' || text === person);
      if ((!explicit && !(graphic.inline && level === 'person_and_signature' && text.length <= 72 && p.graphics.length === 1)) ||
          invalidLabel.test(text + ' ' + graphic.alt) || wrongPicture(text + ' ' + graphic.alt)) continue;
      if (graphic.curves >= 2) record(result, 'signature_image_clue', 'paragraph', paragraph);
      const media = graphic.ids.map(id => links.get(id)).filter((path): path is string => !!path && !wrongPicture(path));
      if (media.length) candidates.push({paragraph, media});
    }
    p = undefined;
  }, value => { if (p && body.text && !body.hidden && !hiddenRun && !truncated) p.text += value; });
  // Verify a real declared media part by magic; no pixels or text are returned.
  const wanted = new Set(candidates.flatMap(candidate => candidate.media));
  let total = 0;
  const media = wanted.size ? unzipSync(data, {filter: entry => {
    if (!wanted.has(entry.name)) return false;
    if (entry.originalSize > 2 * 1024 * 1024 || total + entry.originalSize > 4 * 1024 * 1024) { result.limited = true; return false; }
    total += entry.originalSize;
    return true;
  }}) : {};
  const validMedia = new Set<string>();
  const entries = Object.entries(media);
  if (entries.length > 24) result.limited = true;
  for (const [name, bytes] of entries.slice(0, 24)) {
    if (bytes.length < 12) continue;
    const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(24, bytes.length));
    const raster = head.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) || head.readUInt16BE(0) === 0xffd8 ||
      /^(?:GIF8[79]a|BM|RIFF[\s\S]{4}WEBP|II\*\x00|MM\x00\*)/u.test(head.toString('latin1'));
    if (!raster) { result.limited = true; continue; }
    try {
      const {default: sharp} = await import('sharp');
      const meta = await sharp(bytes, {limitInputPixels: 16_000_000}).metadata();
      if (meta.width && meta.height && meta.width * meta.height <= 16_000_000) validMedia.add(name);
      else result.limited = true;
    } catch { result.limited = true; }
  }
  for (const candidate of candidates) {
    if (candidate.media.some(name => validMedia.has(name))) record(result, 'signature_image_clue', 'paragraph', candidate.paragraph);
  }
  return result;
}

type Box = {x: number; y: number; w: number; h: number};
type Line = Box & {text: string};
function rect(x1: number, y1: number, x2: number, y2: number): Box {
  return {x: Math.min(x1,x2), y: Math.min(y1,y2), w: Math.abs(x1-x2), h: Math.abs(y1-y2)};
}
function distance(a: Box, b: Box) {
  return [Math.max(0, a.x-b.x-b.w, b.x-a.x-a.w), Math.max(0, a.y-b.y-b.h, b.y-a.y-a.h)];
}
// Keep distinct columns apart. PDFKit/PDF.js may split a single field across many text runs.
function textLines(items: Line[]) {
  const rows: Line[][] = [];
  for (const item of items.sort((a,b) => b.y-a.y)) {
    const row = rows.at(-1);
    if (row && Math.abs(row[0].y-item.y) <= Math.min(3, item.h/3)) row.push(item);
    else rows.push([item]);
  }
  const lines: Line[] = [];
  for (const row of rows) {
    let line: Line | undefined;
    for (const item of row.sort((a,b) => a.x-b.x)) {
      const gap = line ? item.x-line.x-line.w : Infinity;
      if (!line || gap > 16 || gap < -4) { line = {...item}; lines.push(line); }
      else {
        line.text += (gap > 1.5 ? ' ' : '') + item.text;
        line.w = Math.max(line.w, item.x+item.w-line.x);
        line.h = Math.max(line.h, item.h);
      }
    }
  }
  return lines;
}
async function inspectPdf(data: Buffer, person: string): Promise<Result> {
  const {getDocument, OPS, AnnotationMode, Util} = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const {fileURLToPath} = await import('node:url');
  const library = import.meta.resolve('pdfjs-dist/build/pdf.mjs');
  const task = getDocument({data: Uint8Array.from(data), verbosity: 0, useSystemFonts: false,
    disableFontFace: true, useWorkerFetch: false, useWasm: false, enableXfa: false,
    cMapUrl: fileURLToPath(new URL('../cmaps/', library)), cMapPacked: true,
    standardFontDataUrl: fileURLToPath(new URL('../standard_fonts/', library)),
    maxImageSize: 6_000_000, canvasMaxAreaInBytes: 12_000_000, stopAtErrors: true});
  const result = empty();
  try {
    const document = await task.promise;
    result.limited = document.numPages > 10;
    for (let n = 1; n <= Math.min(document.numPages, 10); n++) {
      const page = await document.getPage(n);
      const content = await page.getTextContent();
      if (content.items.length > 4000) { result.limited = true; continue; }
      const items: Line[] = [];
      for (const item of content.items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const [a,b,c,d,x,y] = item.transform;
        if (Math.abs(b) > 0.2 || Math.abs(c) > 0.2 || a <= 0 || d <= 0) { result.limited = true; continue; }
        items.push({x, y, w: item.width, h: item.height, text: item.str});
      }
      if (!items.length) { result.limited = true; continue; }
      const lines = textLines(items);
      const anchors: Line[] = [];
      for (const line of lines) {
        const level = levelOf(line.text, person);
        record(result, level, 'page', n);
        if (level === 'person_and_signature' && line.text.length < 88 && !wrongPicture(line.text)) anchors.push(line);
        if (level === 'person' && line.text.trim().normalize('NFKC').toLowerCase() === person.normalize('NFKC').toLowerCase() &&
            lines.some(other => labelOnly.test(other.text.trim()) && Math.abs(other.x-line.x) <= 12 &&
              other.y > line.y && other.y-line.y <= Math.min(26, line.h*2.3))) {
          record(result, 'person_and_signature', 'page', n);
          anchors.push(line);
        }
      }
      if (!anchors.length) continue;
      const annotations = await page.getAnnotations({intent: 'display'});
      const blocked: Box[] = lines.filter(line => wrongPicture(line.text) || invalidLabel.test(line.text));
      const graphics: Box[] = [];
      for (const annotation of annotations.slice(0, 300)) {
        if (!Array.isArray(annotation.rect) || annotation.rect.length !== 4) continue;
        const [x1,y1,x2,y2] = annotation.rect, box = rect(x1,y1,x2,y2);
        if (annotation.fieldType === 'Sig') blocked.push(box);
        if (annotation.subtype === 'Ink' && !(annotation.annotationFlags & (1|2|32)) && annotation.inkLists?.length) graphics.push(box);
      }
      const list = await page.getOperatorList({annotationMode: AnnotationMode.DISABLE});
      if (list.fnArray.length > 45000 || annotations.length > 300) { result.limited = true; continue; }
      let matrix: number[] = [1,0,0,1,0,0], groupDepth = 0;
      const stack: number[][] = [];
      function addGraphic(bounds: number[]) {
        const [x1,y1,x2,y2] = bounds;
        const pts = [[x1,y1],[x2,y1],[x1,y2],[x2,y2]].map(([x,y]) =>
          [matrix[0]*x + matrix[2]*y + matrix[4], matrix[1]*x + matrix[3]*y + matrix[5]]);
        graphics.push(rect(Math.min(...pts.map(p=>p[0])), Math.min(...pts.map(p=>p[1])),
          Math.max(...pts.map(p=>p[0])), Math.max(...pts.map(p=>p[1]))));
      }
      for (let i = 0; i < list.fnArray.length; i++) {
        const op = list.fnArray[i], args = list.argsArray[i];
        // Transparency group matrices and masks can change the coordinate system.
        if (op === OPS.beginGroup) { groupDepth++; result.limited = true; continue; }
        if (op === OPS.endGroup) { groupDepth--; continue; }
        if (groupDepth) continue;
        if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
          stack.push(matrix);
          if (op === OPS.paintFormXObjectBegin && args?.[0]) matrix = Util.transform(matrix, args[0]);
        } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) matrix = stack.pop() ?? [1,0,0,1,0,0];
        else if (op === OPS.transform) matrix = Util.transform(matrix, args);
        else if ([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].includes(op)) addGraphic([0,0,1,1]);
        else if (op === OPS.constructPath && [OPS.stroke, OPS.closeStroke].includes(args[0]) && args[2] && args[1]?.[0]?.length >= 22) {
          // Exclude lines, rectangles, and charts; require curved strokes in the field.
          let curves = 0;
          const path = args[1][0];
          for (let j = 0; j < path.length;) {
            const draw = path[j++];
            if (draw === 2) { curves++; j += 6; }
            else if (draw === 0 || draw === 1) j += 2;
            else if (draw === 3) { curves++; j += 4; }
            else if (draw !== 4) break;
          }
          if (curves >= 3) addGraphic(args[2]);
        }
      }
      const nearField = graphics.some(graphic => {
        if (graphic.w < 14 || graphic.w > 220 || graphic.h < 4 || graphic.h > 68 || graphic.w < graphic.h * 1.45) return false;
        if (blocked.some(label => { const [dx,dy] = distance(graphic,label); return dx < 28 && dy < 20; })) return false;
        return anchors.some(label => {
          const [dx,dy] = distance(graphic,label);
          return (dx <= 24 && dy === 0) || (dx === 0 && dy <= 12);
        });
      });
      if (nearField) { record(result, 'signature_image_clue', 'page', n); break; }
      page.cleanup();
    }
  } finally { await task.destroy(); }
  return result;
}

process.once('message', async (input: {data: Buffer; format: 'pdf' | 'docx' | 'legacy_text'; person: string}) => {
  let result: Result;
  try {
    if (input.format === 'legacy_text') {
      result = {...empty(), limited: true, reason: 'legacy_format'};
      for (const line of input.data.toString('utf8').split(/[\r\n]/u)) {
        const level = levelOf(line, input.person);
        if (strength.indexOf(level) > strength.indexOf(result.level)) result.level = level;
      }
    } else result = input.format === 'pdf' ? await inspectPdf(input.data, input.person) : await inspectDocx(input.data, input.person);
  }
  catch (error) {
    result = {status: 'unsupported', level: 'none', limited: true, reason: (error as {budget?: boolean})?.budget ? 'budget' : 'unreadable'};
  }
  process.send?.(result);
});
