import {documentWorker, observeWorker, type RuntimeObserver} from '../document-runtime.js';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

export class PreviewError extends Error {}
class MissingPreviewCommand extends PreviewError {}
type PdfTool = 'pdfinfo' | 'pdftoppm';
export function pdfCommand(name: PdfTool): string {
  return ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'].map(directory => join(directory, name)).find(existsSync) ?? name;
}
type RunOptions = { deadline: number; timeoutMs: number; signal: AbortSignal; fonts?: string; executable?: string; onRuntime?:RuntimeObserver };
export type PdfRenderer = (options: RunOptions & { snapshot: string; directory: string }) => Promise<number>;

/** Keep paths/document contents out of diagnostics; wait for process exit before cleanup. */
export function runPdfCommand(name: PdfTool, args: string[], options: RunOptions): Promise<string> {
  const { deadline, timeoutMs, signal, fonts } = options;
  const remaining = Math.floor(deadline - performance.now());
  const timeout = () => new PreviewError(`文件预览处理超过 ${Math.ceil(timeoutMs / 1000)} 秒，请稍后再试。`);
  if (signal.aborted) return Promise.reject(new PreviewError('文件预览已停止。'));
  if (remaining <= 0) return Promise.reject(timeout());
  const started = performance.now(), startedAt = new Date().toISOString();
  const debug = process.env.BUTLER_DEBUG_PDF === '1';
  const diagnostics = debug || process.env.NODE_ENV === 'test';
  // Only flag values are useful for diagnosis. Source/cache paths remain private.
  const safeArgs = name === 'pdfinfo' ? ['<pdf>'] : args.map((arg, index) => index >= args.length - 2 ? '<path>' : arg);
  return new Promise((accept, reject) => {
    const child = execFile(options.executable ?? pdfCommand(name), args, {
      windowsHide:true,timeout: remaining, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024, encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C', PYTHONNOUSERSITE:'1', PYTHONDONTWRITEBYTECODE:'1', ...(fonts ? { FONTCONFIG_FILE: fonts } : {}) },
    }, (error, stdout) => {
      clearTimeout(slow);
      signal.removeEventListener('abort', abort);
      if (diagnostics && (debug || performance.now() - started >= 2000)) log('end', error);
      if (signal.aborted) reject(new PreviewError('文件预览已停止。'));
      else if (!error) accept(stdout);
      else if (error.code === 'ENOENT') reject(new MissingPreviewCommand('PDF 预览组件未安装，暂时无法生成页面图片。'));
      else if (error.killed) reject(timeout());
      else reject(new PreviewError('PDF 无法预览：文件已损坏、加密或格式不受支持。'));
    });
    if(options.executable)observeWorker(child,'documents',options.onRuntime);
    const log = (phase: string, error?: { code?: string | number; killed?: boolean; signal?: string | null } | null) => {
      console.error('[pdf-preview]', JSON.stringify({ phase, command: name, args: safeArgs, pid: child.pid,
        startedAt, at: new Date().toISOString(), elapsedMs: Math.round(performance.now() - started), remainingMs: remaining,
        code: error?.code ?? null, killed: error?.killed ?? child.killed, signal: error?.signal ?? null, aborted: signal.aborted }));
    };
    const abort = () => { child.kill('SIGKILL'); };
    signal.addEventListener('abort', abort, { once: true });
    const slow = setTimeout(() => { if (diagnostics) log('slow'); }, 2000);
    slow.unref();
    if (debug) log('start');
  });
}

const renderWithPython: PdfRenderer = async options => {
  const output=await runPdfCommand('pdfinfo',[
    documentWorker(process.env.MAC_BUTLER_ROOT??'.','pdf-preview-worker.py'),options.snapshot,options.directory,
  ],{...options,executable:process.env.UW_PDF_PYTHON??'python3'});
  let count:unknown;try{count=JSON.parse(output).pageCount;}catch{throw new PreviewError('PDF 页数无法读取，未生成预览。');}
  if(typeof count!=='number'||!Number.isSafeInteger(count)||count<1)throw new PreviewError('PDF 页数无法读取，未生成预览。');
  return count;
};

const renderWithPoppler: PdfRenderer = async options => {
  const info = await runPdfCommand('pdfinfo', [options.snapshot], options);
  const pageCount = Number(/^Pages:\s+(\d+)\s*$/m.exec(info)?.[1]);
  if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new PreviewError('PDF 页数无法读取，未生成预览。');
  await runPdfCommand('pdftoppm', ['-f', '1', '-l', String(Math.min(3, pageCount)), '-scale-to', '1400', '-png', options.snapshot, join(options.directory, 'page')], options);
  return pageCount;
};

export const renderPdf: PdfRenderer = async options => {
  const selected=process.env.BUTLER_PDF_RENDERER;
  if(selected==='python')return renderWithPython(options);
  try{return await renderWithPoppler(options);}
  catch(error){
    if(selected||!(error instanceof MissingPreviewCommand)||!process.env.UW_PDF_PYTHON)throw error;
    return renderWithPython(options);
  }
};
