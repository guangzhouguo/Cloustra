import {type RuntimeObserver} from '../document-runtime.js';
import { setMaxListeners } from 'node:events';
import { constants, type Stats } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createHmac, randomBytes } from 'node:crypto';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { SessionDetail, SessionItem } from '../../shared/types.js';
import type { UwPdfPreview } from '../../shared/uw.js';
import { documentPreviewReferences } from '../../shared/artifact-references.js';
import { isMacDownloadsPath } from './mac-downloads.js';
import { convertOfficeToPdf, detectOfficeKind } from './office-preview.js';
import { fontConfig } from './preview-fonts.js';
import { PreviewError, renderPdf, type PdfRenderer } from './pdf-renderer.js';

const MAX_BYTES = 50 * 1024 * 1024;
const LIFETIME_MS = 30 * 60 * 1000;
const MAX_RECORDS = 32;
const MAX_REFERENCES = 12;
const TIMEOUT_MS = 30_000;
const OFFICE_TIMEOUT_MS = 90_000;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
type DocumentKind = 'pdf' | 'docx' | 'pptx' | 'xlsx';
const sourceMimes: Record<DocumentKind, string> = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const sourceLabels: Record<DocumentKind, string> = { pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel' };
type Source = { path: string; name: string; kind: DocumentKind; fingerprint: string; bytes?: Buffer };
type RecordEntry = { threadId:string; key: string; source: Source; directory: string; pages: string[]; pageCount: number; expiresAt: number };
type Reference = { path: string; item: SessionItem };
type Media = { bytes: Buffer; mime: string; name: string; sourcePath?: string };

function fingerprint(stat: Stats): string { return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'); }

/** Sources come only from native assistant history. A browser never supplies a filesystem path. */
function references(detail: SessionDetail): Reference[] {
  if (detail.session.provider !== 'codex') return [];
  const output: Reference[] = [];
  // Prefer current replies so older documents cannot crowd out a newly produced file.
  for (const item of [...detail.items].reverse()) {
    if (item.role !== 'assistant') continue;
    const seen = new Set<string>();
    for (const reference of documentPreviewReferences(item.text)) {
      if (!isAbsolute(reference.path) && !isAbsolute(detail.session.cwd)) continue;
      const path = resolve(detail.session.cwd, reference.path);
      // One visible card refreshes the whole window. Leave Downloads links for explicit opens.
      if (isMacDownloadsPath(path)) continue;
      if (path && !seen.has(path) && output.length < MAX_REFERENCES) { output.push({ path, item }); seen.add(path); }
    }
    if (output.length >= MAX_REFERENCES) break;
  }
  return output.sort((a, b) => detail.items.indexOf(a.item) - detail.items.indexOf(b.item));
}

async function sourceFile(path: string, full = false, expected?: string): Promise<Source> {
  let file;
  try {
    const entry = await lstat(path);
    if (!entry.isFile()) throw new PreviewError('文件预览不可用：路径不是普通文件或使用了符号链接。');
    if (entry.size > MAX_BYTES) throw new PreviewError('文件超过 50 MiB，未生成预览。');
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_BYTES || stat.size < 8) throw new PreviewError('文件预览不可用：文件格式或大小不符合要求。');
    const version = fingerprint(stat);
    if (expected && version !== expected) throw new PreviewError('原文件已变化，请刷新后查看。');
    const kind = /\.(pdf|docx|pptx|xlsx)$/i.exec(path)?.[1].toLowerCase() as DocumentKind | undefined;
    if (!kind) throw new PreviewError('文件预览不可用：此格式暂不支持。');
    const header = Buffer.alloc(8);
    await file.read(header, 0, header.length, 0);
    if (kind === 'pdf' ? !/^%PDF-\d\.\d/.test(header.toString('ascii')) : !header.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) throw new PreviewError('文件预览不可用：内容与文件格式不匹配。');
    let bytes: Buffer | undefined;
    if (full) {
      bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const result = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!result.bytesRead) break;
        offset += result.bytesRead;
      }
      if (offset !== stat.size || fingerprint(await file.stat()) !== version) throw new PreviewError('原文件正在变化，请稍后再试。');
      bytes = bytes.subarray(0, offset);
      if (kind !== 'pdf' && detectOfficeKind(bytes, path) !== kind) throw new PreviewError('Office 文件格式无效或不受支持，未生成预览。');
    }
    return { path, name: basename(path), kind, fingerprint: version, bytes };
  } catch (error) {
    if (error instanceof PreviewError) throw error;
    throw new PreviewError('原文件不存在或无法读取。');
  } finally { await file?.close(); }
}

/** Private, expiring page previews of local documents already present in a Codex reply. */
export class UwPdfPreviews {
  private readonly directory: string;
  private readonly secret = randomBytes(32);
  private readonly records = new Map<string, RecordEntry>();
  private readonly inFlight = new Map<string, Promise<string>>();
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private setup?: Promise<void>;
  private fonts?: string;
  private readonly controller = new AbortController();
  private readonly renderer: PdfRenderer;

  constructor(options: { dataDir: string; renderer?: PdfRenderer; onRuntime?:RuntimeObserver }) {
    this.directory = join(resolve(options.dataDir), 'pdf-previews');
    this.renderer = options.renderer ?? (request=>renderPdf({...request,onRuntime:options.onRuntime}));
    setMaxListeners(20, this.controller.signal); // Two active jobs and at most sixteen queued jobs.
  }

  async close(): Promise<void> {
    this.controller.abort();
    await Promise.allSettled([...this.inFlight.values()]);
    this.records.clear();
  }

  private async initialize() {
    this.setup ??= (async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      if (!(await lstat(this.directory)).isDirectory()) throw new PreviewError('PDF 私有缓存目录不可用。');
      await chmod(this.directory, 0o700);
      this.fonts = await fontConfig(this.directory);
      // Only our own expired job directories are removed, never source documents.
      for (const name of await readdir(this.directory)) {
        if (!/^preview-[A-Za-z0-9]+$/.test(name)) continue;
        const path = join(this.directory, name);
        const stat = await lstat(path);
        if (stat.isDirectory() && stat.mtimeMs < Date.now() - LIFETIME_MS) await rm(path, { recursive: true, force: true });
      }
    })().catch(error => {
      this.setup = undefined;
      throw error;
    });
    await this.setup;
  }

  private async prune() {
    const removals: Array<Promise<void>> = [];
    for (const [token, record] of this.records) {
      if (record.expiresAt <= Date.now() || this.records.size > MAX_RECORDS) {
        this.records.delete(token); removals.push(rm(record.directory, { recursive: true, force: true }));
      }
    }
    await Promise.all(removals);
  }

  private async limited<T>(deadline: number, timeoutMs: number, work: () => Promise<T>): Promise<T> {
    const signal = this.controller.signal;
    if (signal.aborted) throw new PreviewError('文件预览已停止。');
    if (this.active >= 2) {
      if (this.waiters.length >= 16) throw new PreviewError('PDF 预览正在处理其他文件，请稍后再试。');
      await new Promise<void>((accept, reject) => {
        const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); };
        const remove = () => { const index = this.waiters.indexOf(proceed); if (index >= 0) this.waiters.splice(index, 1); };
        const abort = () => { cleanup(); remove(); reject(new PreviewError('文件预览已停止。')); };
        const proceed = () => { cleanup(); accept(); };
        const timer = setTimeout(() => {
          cleanup(); remove();
          reject(new PreviewError(`文件预览处理超过 ${Math.ceil(timeoutMs / 1000)} 秒，请稍后再试。`));
        }, Math.max(1, deadline - performance.now()));
        this.waiters.push(proceed);
        signal.addEventListener('abort', abort, { once: true });
      });
    } else this.active++;
    try {
      if (signal.aborted) throw new PreviewError('文件预览已停止。');
      return await work();
    }
    finally {
      const next = this.waiters.shift();
      if (next) next(); else this.active--;
    }
  }

  private async render(threadId:string, key: string, source: Source): Promise<string> {
    const timeoutMs = source.kind === 'pdf' ? TIMEOUT_MS : OFFICE_TIMEOUT_MS;
    const deadline = performance.now() + timeoutMs;
    return this.limited(deadline, timeoutMs, async () => {
      await this.initialize();
      let directory: string | undefined;
      try {
        const content = await sourceFile(source.path, true, source.fingerprint);
        directory = await mkdtemp(join(this.directory, 'preview-'));
        await chmod(directory, 0o700);
        const originalSnapshot = join(directory, `source.${source.kind}`);
        await writeFile(originalSnapshot, content.bytes!, { mode: 0o600, flag: 'wx' });
        let snapshot = originalSnapshot;
        if (source.kind !== 'pdf') {
          try { snapshot = await convertOfficeToPdf(originalSnapshot, directory, source.kind, { timeoutMs: Math.max(1, deadline - performance.now()), signal: this.controller.signal }); }
          catch { throw new PreviewError('Office 文件暂时无法转换为阅读预览，请确认预览组件可用或稍后再试。'); }
        }
        const pageCount = await this.renderer({ snapshot, directory, deadline, timeoutMs, signal: this.controller.signal, fonts: this.fonts });
        if (this.controller.signal.aborted) throw new PreviewError('文件预览已停止。');
        if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new PreviewError('PDF 页数无法读取，未生成预览。');
        const pages: string[] = [];
        const entries = await readdir(directory);
        for (let page = 1; page <= Math.min(3, pageCount); page++) {
          const name = entries.find(value => /^page-\d+\.png$/.test(value) && Number(value.slice(5, -4)) === page);
          if (!name) throw new PreviewError('PDF 页面图片生成失败，请稍后再试。');
          const path = join(directory, name);
          const stat = await lstat(path);
          if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new PreviewError('PDF 页面图片大小超出限制。');
          await chmod(path, 0o600);
          const bytes = await readFile(path);
          if (!bytes.subarray(0, 8).equals(PNG_HEADER) || bytes.length < 24 || Math.max(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) > 1400) throw new PreviewError('PDF 页面图片生成失败，请稍后再试。');
          pages.push(path);
        }
        await rm(originalSnapshot);
        if (snapshot !== originalSnapshot) await rm(snapshot);
        // A source edited during rendering must not receive a valid stale token.
        await sourceFile(source.path, false, source.fingerprint);
        const token = randomBytes(32).toString('base64url');
        this.records.set(token, { threadId,key, source, directory, pages, pageCount, expiresAt: Date.now() + LIFETIME_MS });
        await this.prune();
        return token;
      } catch (error) {
        if (directory) await rm(directory, { recursive: true, force: true });
        throw error;
      }
    });
  }

  async project(detail: SessionDetail): Promise<UwPdfPreview[]> {
    await this.prune();
    return Promise.all(references(detail).map(async reference => {
      const scope = JSON.stringify([detail.session.id, reference.item.turnId, reference.item.id, reference.path]);
      const kind = /\.(pdf|docx|pptx|xlsx)$/i.exec(reference.path)![1].toLowerCase() as DocumentKind;
      const descriptor: UwPdfPreview = {
        id: createHmac('sha256', this.secret).update(scope).digest('base64url'),
        kind, sourceItemId: reference.item.id, name: basename(reference.path).slice(0, 240),
        sourceLabel: `Codex 原文件：${basename(reference.path).slice(0, 240)}（${sourceLabels[kind]}）`, pageCount: null, pages: [],
      };
      try {
        const source = await sourceFile(reference.path);
        const key = JSON.stringify([scope, source.fingerprint]);
        let token = [...this.records].find(([, record]) => record.key === key)?.[0];
        if (!token) {
          let pending = this.inFlight.get(key);
          if (!pending) {
            pending = this.render(detail.session.id,key,source);
            this.inFlight.set(key, pending);
            void pending.finally(() => this.inFlight.delete(key)).catch(() => {});
          }
          token = await pending;
        }
        const record = this.records.get(token);
        if (!record) throw new PreviewError('PDF 预览已过期，请刷新后查看。');
        return { ...descriptor, pageCount: record.pageCount, originalUrl: `/api/uw/pdf/${token}/original`, pages: record.pages.map((_, index) => ({ page: index + 1, url: `/api/uw/pdf/${token}/page/${index + 1}` })) };
      } catch (error) {
        return { ...descriptor, error: error instanceof PreviewError ? error.message : 'PDF 页面预览暂时不可用，请稍后再试。' };
      }
    }));
  }

  location(threadId:string,token:string){
    const record=this.records.get(token);
    if(record?.threadId===threadId&&record.expiresAt>Date.now())return record.source.path;
  }

  async read(token: string, kind: 'original' | number): Promise<Media | undefined> {
    if (this.controller.signal.aborted) return undefined;
    await this.prune();
    const record = /^[A-Za-z0-9_-]{43}$/.test(token) ? this.records.get(token) : undefined;
    if (!record || (kind !== 'original' && (!Number.isInteger(kind) || kind < 1 || kind > record.pages.length))) return;
    try {
      const source = await sourceFile(record.source.path, kind === 'original', record.source.fingerprint);
      if (kind === 'original') return { bytes: source.bytes!, mime: sourceMimes[source.kind], name: source.name, sourcePath: source.path };
      return { bytes: await readFile(record.pages[kind - 1]), mime: 'image/png', name: `${source.name.replace(/\.(pdf|docx|pptx|xlsx)$/i, '')}-page-${kind}.png` };
    } catch { return; }
  }
}
