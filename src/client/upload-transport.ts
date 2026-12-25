import { computerUrl } from './computer-scope';
export interface UploadProgress {
  phase: 'queued' | 'reading' | 'uploading' | 'processing' | 'recovering';
  loaded: number;
  total: number;
}
export type UploadProgressListener = (progress: UploadProgress) => void;
export class UploadTransportFailure extends Error {
  constructor(public readonly code: 'NETWORK' | 'TIMEOUT') { super(code); }
}
const cancelled = () => new DOMException('Upload cancelled', 'AbortError');
const MAX_ACTIVE_UPLOADS = 2;
const UPLOAD_TIMEOUT_MS = 120_000;
let active = 0;
const waiting: Array<() => void> = [];
function drain() { while (active < MAX_ACTIVE_UPLOADS && waiting.length) waiting.shift()!(); }

/** Bound reading, POST and its response body, independently of ordinary API reads. */
export function runQueuedUpload<T>(task: (signal: AbortSignal) => Promise<T>, signal: AbortSignal, timeoutMs=UPLOAD_TIMEOUT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let started = false, settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (error: unknown, value?: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); signal.removeEventListener('abort', abort);
      if (started) active--;
      else { const index = waiting.indexOf(start); if (index >= 0) waiting.splice(index, 1); }
      if (error) reject(error); else resolve(value as T);
      drain();
    };
    const abort = () => { controller.abort(); finish(cancelled()); };
    const start = () => {
      if (settled) return;
      started = true; active++;
      timer = setTimeout(() => {
        // Settle first so an abort callback cannot disguise a timeout as removal.
        finish(new UploadTransportFailure('TIMEOUT')); controller.abort();
      }, Math.min(30*60*1000,Math.max(UPLOAD_TIMEOUT_MS,timeoutMs)));
      try { task(controller.signal).then(value => finish(null, value), error => finish(error)); }
      catch (error) { finish(error); }
    };
    if (signal.aborted) { reject(cancelled()); return; }
    signal.addEventListener('abort', abort, { once: true });
    if (active < MAX_ACTIVE_UPLOADS) start(); else waiting.push(start);
  });
}

/** The body must be a memory-backed Blob: never pass a picked File to WebKit. */
export function sendUploadRequest(path: string, headers: Record<string, string>, body: Blob, signal: AbortSignal, onProgress?: UploadProgressListener, method:'POST'|'PUT'='POST'): Promise<Response> {
  if (signal.aborted) return Promise.reject(cancelled());
  // Non-browser consumers retain the existing fetch contract. Fetch cannot
  // measure bytes sent, so it deliberately never synthesizes a percentage.
  if (typeof XMLHttpRequest === 'undefined') return fetch(computerUrl(path), { method, headers, body, signal, credentials: 'same-origin' });
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (error: unknown, response?: Response) => {
      if (settled) return;
      settled = true; signal.removeEventListener('abort', abort);
      xhr.onload = xhr.onerror = xhr.onabort = xhr.ontimeout = null;
      xhr.upload.onprogress = xhr.upload.onload = null;
      if (error) reject(error); else resolve(response!);
    };
    const abort = () => { xhr.abort(); finish(cancelled()); };
    xhr.open(method, computerUrl(path));
    xhr.withCredentials = true;
    xhr.responseType = 'text';
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => {
      if (!event.lengthComputable || signal.aborted) return;
      const loaded = Math.max(0, Math.min(body.size, event.loaded));
      onProgress?.({ phase: loaded === body.size ? 'processing' : 'uploading', loaded, total: body.size });
    };
    xhr.upload.onload = () => { if (!signal.aborted) onProgress?.({ phase: 'processing', loaded: body.size, total: body.size }); };
    xhr.onload = () => {
      if (!xhr.status) { finish(new UploadTransportFailure('NETWORK')); return; }
      try { finish(null, new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status })); }
      catch { finish(new UploadTransportFailure('NETWORK')); }
    };
    xhr.onerror = () => finish(new UploadTransportFailure('NETWORK'));
    xhr.ontimeout = () => finish(new UploadTransportFailure('TIMEOUT'));
    xhr.onabort = () => finish(cancelled());
    signal.addEventListener('abort', abort, { once: true });
    try { xhr.send(body); } catch (error) { finish(error); }
  });
}
