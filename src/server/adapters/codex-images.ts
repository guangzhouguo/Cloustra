import { createHash } from 'node:crypto';
import { basename, isAbsolute } from 'node:path';
import type { SessionImageSource, SessionItem } from '../../shared/types.js';

export const MAX_SESSION_ITEM_IMAGES = 32;

/** Only metadata crosses the history reader; the media boundary opens the exact result slot. */
export function generatedImageSource(content: Record<string,unknown>,path:string,threadId:string,item:Pick<SessionItem,'id'|'turnId'>):SessionImageSource|undefined {
  if(!threadId||!item.turnId||!item.id||typeof content.resultPrefix!=='string'||typeof content.resultLength!=='number'
    ||!Number.isSafeInteger(content.resultLength)||content.resultLength<12||content.resultLength>Math.ceil(20*1024*1024/3)*4+64)return;
  const prefix=content.resultPrefix;
  const mime=/^data:image\/(png|jpeg|gif|webp);base64,/.exec(prefix)?.[1]
    ??(prefix.startsWith('iVBORw0KGgo')?'png':prefix.startsWith('/9j/')?'jpeg':prefix.startsWith('R0lGOD')?'gif':prefix.startsWith('UklGR')?'webp':undefined);
  if(!mime)return;
  const locator={threadId,turnId:item.turnId,itemId:item.id,contentIndex:0,kind:'generated' as const};
  return {id:createHash('sha256').update(JSON.stringify(locator)).digest('hex').slice(0,32),name:`生成的图片.${mime==='jpeg'?'jpg':mime}`,path,encoding:'codex-history-image',locator};
}

/** The media boundary reopens this exact native content slot read-only. */
export function historyImageSource(content: Record<string, unknown>, path: string, threadId: string, item: Pick<SessionItem, 'id' | 'turnId'>): SessionImageSource | undefined {
  if (!threadId || !item.turnId || !item.id || typeof content.urlPrefix !== 'string'
    || typeof content.urlLength !== 'number' || !Number.isSafeInteger(content.urlLength)
    || typeof content.contentIndex !== 'number' || !Number.isSafeInteger(content.contentIndex) || content.contentIndex < 0) return;
  const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(content.urlPrefix);
  if (!match || content.urlLength <= content.urlPrefix.indexOf(',') + 1
    || content.urlLength > Math.ceil(20 * 1024 * 1024 / 3) * 4 + 64) return;
  const locator = { threadId, turnId: item.turnId, itemId: item.id, contentIndex: content.contentIndex };
  const id = createHash('sha256').update(JSON.stringify(locator)).digest('hex').slice(0, 32);
  return { id, name: `图片 ${content.contentIndex + 1}.${match[1] === 'jpeg' ? 'jpg' : match[1]}`,
    path, encoding: 'codex-history-image', locator };
}

/** Locators remain server-only; the media service validates and opens the file. */
export function localImageSource(path: unknown, item: Pick<SessionItem, 'id' | 'turnId'>, index: number, sourceUrl?: string): SessionImageSource | undefined {
  if (typeof path !== 'string' || !isAbsolute(path) || path.startsWith('//') || path.length > 4096
    || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(path)) return;
  const name = basename(path);
  if (!name || name === '.' || name === '..' || name === '/' || name.length > 255) return;
  const id = createHash('sha256').update(JSON.stringify([item.turnId, item.id, index, path])).digest('hex').slice(0, 32);
  return { id, name, path, ...(sourceUrl === undefined ? {} : { sourceUrl }) };
}

function withoutCode(text: string): string {
  let fence: { marker: string; length: number } | undefined;
  let inlineTicks = 0;
  return text.split('\n').map(line => {
    const match = /^[ \t>]*(`{3,}|~{3,})(.*)$/u.exec(line);
    const marker = match?.[1];
    if (fence) {
      if (marker?.[0] === fence.marker && marker.length >= fence.length && !match?.[2].trim()) fence = undefined;
      return '';
    }
    if (marker) { fence = { marker: marker[0], length: marker.length }; inlineTicks = 0; return ''; }
    if (/^(?: {4}|\t)/u.test(line)) return '';
    let visible = '';
    for (let at = 0; at < line.length;) {
      if (line[at] === '`') {
        let end = at + 1;
        while (line[end] === '`') end++;
        const length = end - at;
        if (inlineTicks === 0) inlineTicks = length;
        else if (inlineTicks === length) inlineTicks = 0;
        visible += ' ';
        at = end;
      } else {
        visible += inlineTicks ? ' ' : line[at];
        at++;
      }
    }
    return visible;
  }).join('\n');
}

/** Only explicit local raster Markdown destinations, never arbitrary prose paths. */
export function assistantImageSources(text: string, item: Pick<SessionItem, 'id' | 'turnId'>): SessionImageSource[] {
  const images: SessionImageSource[] = [];
  const source = withoutCode(text);
  const markdownImages = /(?<!\\)!\[(?:\\.|[^\]\\\r\n])*\]\(\s*(?:<([^<>\r\n]+)>|([^\s()]+))(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\s*\)/gu;
  for (const match of source.matchAll(markdownImages)) {
    const sourceUrl = match[1] ?? match[2];
    const drivePath = process.platform === 'win32' && /^[A-Za-z]:[\\/]/u.test(sourceUrl);
    if (!drivePath && !sourceUrl.startsWith('/')) continue;
    if (!/\.(?:png|jpe?g|webp|gif|avif|heic|heif|bmp|tiff?)$/iu.test(sourceUrl)) continue;
    let path: string;
    try { path = decodeURIComponent(sourceUrl); } catch { continue; }
    // Check decoded separators too. UNC/device paths, URL authorities and NTFS streams are not local images.
    const localPart = drivePath ? path.slice(2) : path;
    if (/^[\\/]{2}/u.test(localPart) || (process.platform === 'win32' && localPart.includes(':'))) continue;
    const image = localImageSource(path, item, images.length, sourceUrl);
    if (image) images.push(image);
    if (images.length >= MAX_SESSION_ITEM_IMAGES) break;
  }
  return images;
}
