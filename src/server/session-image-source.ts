import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SessionImageSource } from '../shared/types.js';
export type ImageLocator = Pick<SessionImageSource, 'path' | 'encoding' | 'locator'> & {workspaceImage?:boolean};
export type ImageData = { bytes: Buffer; mime: string; path: string; fingerprint: string };
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_ENCODED_BYTES = Math.ceil(MAX_BYTES / 3) * 4 + 64;
export function imageMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii'))) return 'image/gif';
  if (bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
}

export function decodeImageDataUrl(value: string): { bytes: Buffer; mime: string } | undefined {
  if (value.length > MAX_ENCODED_BYTES) return;
  const prefix = /^data:(image\/(?:png|jpeg|gif|webp));base64,/.exec(value.slice(0, 64));
  if (!prefix) return;
  const encoded = value.slice(prefix[0].length);
  if (!encoded.length || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > MAX_BYTES || bytes.toString('base64') !== encoded) return;
  const mime = imageMime(bytes);
  return mime && mime === prefix[1] ? { bytes, mime } : undefined;
}

export function validLocator(locator: SessionImageSource['locator']): locator is NonNullable<SessionImageSource['locator']> {
  return !!locator && [locator.threadId, locator.turnId, locator.itemId].every(value =>
    typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\u0000-\u001f\u007f]/u.test(value))
    && Number.isInteger(locator.contentIndex) && locator.contentIndex >= 0 && locator.contentIndex < 4096
    && (locator.kind===undefined||locator.kind==='generated'&&locator.contentIndex===0);
}

/** Read one proven native image slot, without copying or returning its JSON body. */
async function readNativeImage(source: ImageLocator, full: boolean, expected?: string): Promise<ImageData | undefined> {
  const { path, locator } = source;
  if (!validLocator(locator) || !isAbsolute(path) || path.length > 4096 || /[\u0000-\u001f\u007f]/u.test(path)) return;
  let db: DatabaseSync | undefined;
  try {
    if (!(await lstat(path)).isFile()) return;
    const resolved = await realpath(path);
    db = new DatabaseSync(resolved, { readOnly: true });
    db.exec('PRAGMA query_only=ON');
    if(locator.kind==='generated'){
      const row=db.prepare(`SELECT CASE WHEN json_valid(item_json) THEN CASE
        WHEN json_extract(item_json,'$.type')='imageGeneration' AND json_extract(item_json,'$.status')='completed'
          AND json_type(item_json,'$.result')='text' AND length(json_extract(item_json,'$.result')) BETWEEN 12 AND ${MAX_ENCODED_BYTES}
        THEN json_extract(item_json,'$.result') END END AS result
        FROM thread_items WHERE thread_id=? AND turn_id=? AND item_id=? AND item_type='imageGeneration' LIMIT 1`)
        .get(locator.threadId,locator.turnId,locator.itemId);
      if(typeof row?.result!=='string')return;
      const value=row.result,fingerprint=createHash('sha256').update(value).digest('hex');if(expected&&expected!==fingerprint)return;
      const mime=value.startsWith('data:')?undefined:imageMime(Buffer.from(value.slice(0,48),'base64'));
      const image=decodeImageDataUrl(mime?`data:${mime};base64,${value}`:value);
      return image?{bytes:full?image.bytes:image.bytes.subarray(0,32),mime:image.mime,path:resolved,fingerprint}:undefined;
    }
    const part = `$.content[${locator.contentIndex}]`;
    // CASE guards malformed JSON and bounds the individual URL before SQLite
    // copies it into JavaScript. No other content part is returned to the caller.
    const row = db.prepare(`SELECT CASE WHEN json_valid(item_json) THEN
      CASE WHEN json_extract(item_json, '$.type')='userMessage'
        AND json_extract(item_json, ?)='image' AND json_type(item_json, ?)='text' THEN
        CASE WHEN length(json_extract(item_json, ?)) BETWEEN 24 AND ${MAX_ENCODED_BYTES}
          THEN json_extract(item_json, ?) END END END AS image_url
      FROM thread_items WHERE thread_id=? AND turn_id=? AND item_id=? AND item_type='userMessage' LIMIT 1`)
      .get(`${part}.type`, `${part}.url`, `${part}.url`, `${part}.url`, locator.threadId, locator.turnId, locator.itemId);
    if (typeof row?.image_url !== 'string') return;
    const fingerprint = createHash('sha256').update(row.image_url).digest('hex');
    if (expected && expected !== fingerprint) return;
    const image = decodeImageDataUrl(row.image_url);
    return image ? { bytes: full ? image.bytes : image.bytes.subarray(0, 32), mime: image.mime, path: resolved, fingerprint } : undefined;
  } catch { return; }
  finally { db?.close(); }
}

/** Read only an explicit source image, never a client-supplied path or remote URL. */
async function readImage(path: string, full: boolean, expected?: string, encoding?: 'image-data-url', workspaceImage=false): Promise<ImageData | undefined> {
  if (!isAbsolute(path) || path.length > 4096 || /[\u0000-\u001f\u007f]/u.test(path)) return;
  let file;
  try {
    const before=await lstat(path);
    if (!before.isFile()) return;
    const resolved = await realpath(path);
    if(workspaceImage && (resolved!==path || before.nlink!==1))return;
    file = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if(workspaceImage && (stat.nlink!==1 || stat.dev!==before.dev || stat.ino!==before.ino || await realpath(path)!==path))return;
    if (!stat.isFile() || stat.size < 12 || stat.size > (encoding ? MAX_ENCODED_BYTES : MAX_BYTES)) return;
    const fingerprint = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`+(workspaceImage?':'+stat.ctimeMs:'');
    if (expected && expected !== fingerprint) return;
    const complete = full || !!encoding;
    const bytes = Buffer.alloc(complete ? stat.size + 1 : Math.min(32, stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const read = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    if (complete && offset !== stat.size) return;
    let content = bytes.subarray(0, offset);
    if (encoding) {
      const image = decodeImageDataUrl(content.toString('latin1'));
      return image ? { ...image, path: resolved, fingerprint } : undefined;
    }
    const mime = imageMime(content);
    return mime ? { bytes: content, mime, path: resolved, fingerprint } : undefined;
  } catch { return; }
  finally { await file?.close(); }
}

export function readSource(source: ImageLocator, full: boolean, expected?: string): Promise<ImageData | undefined> {
  return source.encoding === 'codex-history-image' ? readNativeImage(source, full, expected)
    : readImage(source.path, full, expected, source.encoding, source.workspaceImage);
}

