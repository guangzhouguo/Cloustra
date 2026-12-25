import type { ErrorRequestHandler, Request, RequestHandler } from 'express';
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';

import {uploadDiagnosticSchema} from '../shared/upload-diagnostic.js';
export {uploadDiagnosticSchema} from '../shared/upload-diagnostic.js';
const MAX_LOG_BYTES=128*1024,MAX_BYTES=100*1024*1024,MAX_ELAPSED_MS=24*60*60*1000;
const uuid=z.string().uuid();

type UploadRoute = 'codex-images' | 'attachments' | 'uw-document' | 'upload-transfer-chunk';
interface ServerDiagnostic {
  id: string;
  stage: 'server-start' | 'server-end' | 'server-aborted' | 'server-body-error';
  route: UploadRoute;
  legacy: boolean;
  contentLength?: number;
  bodyBytes?: number;
  elapsedMs?: number;
  httpStatus?: number;
  bodyError?: 'request.aborted' | 'request.size.invalid' | 'entity.too.large';
  receivedBytes?: number;
  expectedBytes?: number;
  clientBuild?: string;
  transport?: 'xhr' | 'fetch';
  chunkIndex?: number;
}
type Diagnostic = z.infer<typeof uploadDiagnosticSchema> | ServerDiagnostic;

/** A private, bounded metadata log. Failure must never change upload behavior. */
export class UploadDiagnostics {
  private pending = Promise.resolve();
  private queued = 0;
  private requests = new WeakMap<Request, {common: Omit<ServerDiagnostic,'stage'>;started:number;errorObserved?:boolean}>();
  constructor(private readonly dataDir: string) {}

  write(record: Diagnostic): Promise<boolean> {
    // Bound retained work as well as disk usage if the disk becomes slow.
    if (this.queued >= 256) return Promise.resolve(false);
    const line = JSON.stringify({ ...record, at: new Date().toISOString() }) + '\n';
    if (Buffer.byteLength(line) > 4096) return Promise.resolve(false);
    this.queued++;
    const result = this.pending.then(async () => {
      await mkdir(this.dataDir, {recursive: true, mode: 0o700});
      const file = await open(join(this.dataDir, 'upload-diagnostics.jsonl'),
        constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.nlink !== 1) return false;
        await file.chmod(0o600);
        // Rotate in place without keeping an unbounded archive of diagnostics.
        if (stat.size + Buffer.byteLength(line) > MAX_LOG_BYTES) await file.truncate(0);
        await file.writeFile(line);
        return true;
      } finally { await file.close(); }
    }).catch(() => false).finally(() => { this.queued--; });
    this.pending = result.then(() => {});
    return result;
  }

  readonly observeUploads: RequestHandler = (req, res, next) => {
    let route: UploadRoute | undefined;
    let transferId:string|undefined,chunkIndex:number|undefined;
    if(req.method==='PUT') {
      const chunk=/^\/api\/upload-transfers\/([^/]+)\/chunks\/(0|[1-9]\d{0,3})$/.exec(req.path);
      if(chunk&&uuid.safeParse(chunk[1]).success&&Number(chunk[2])<1600){route='upload-transfer-chunk';transferId=chunk[1];chunkIndex=Number(chunk[2]);}
    }
    if (req.method === 'POST') {
      if (req.path === '/api/codex-images') route = 'codex-images';
      else if (req.path === '/api/attachments') route = 'attachments';
      else {
        const match = /^\/api\/uw\/codex\/sessions\/([^/]+)\/documents\/upload$/.exec(req.path);
        if (match && uuid.safeParse(match[1]).success) route = 'uw-document';
      }
    }
    if (!route) return next();
    const suppliedId = uuid.safeParse(req.header('X-Butler-Upload-Id'));
    const length = req.header('Content-Length');
    const contentLength = length && /^\d{1,9}$/.test(length) && Number(length) <= MAX_BYTES ? Number(length) : undefined;
    const build=req.header('X-Butler-Upload-Build'),transport=req.header('X-Butler-Upload-Transport');
    const common:Omit<ServerDiagnostic,'stage'> = {id: transferId??(suppliedId.success ? suppliedId.data : randomUUID()), route, legacy: !suppliedId.success,
      ...(chunkIndex===undefined?{}:{chunkIndex}),
      ...(contentLength === undefined ? {} : {contentLength}),
      ...(build&&/^[a-zA-Z0-9._-]{1,80}$/.test(build)?{clientBuild:build}:{}),
      ...(transport==='xhr'||transport==='fetch'?{transport}:{})};
    const started = performance.now();
    this.requests.set(req,{common,started});
    let finished = false;
    const finish = (stage: 'server-end' | 'server-aborted') => {
      if (finished) return;
      finished = true;
      req.removeListener('aborted', aborted);
      res.removeListener('finish', ended);
      res.removeListener('close', closed);
      // Inspect only the parser's completed buffer. A data listener here could
      // start flowing before express.raw attaches and consume upload bytes.
      const bodyBytes = Buffer.isBuffer(req.body) ? Math.min(req.body.length, MAX_BYTES) : undefined;
      void this.write({ ...common, stage, elapsedMs: Math.min(MAX_ELAPSED_MS, Math.max(0, Math.round(performance.now() - started))),
        ...(bodyBytes === undefined ? {} : {bodyBytes}),
        ...(stage === 'server-end' || res.headersSent ? {httpStatus: res.statusCode} : {}) });
    };
    const aborted = () => finish('server-aborted');
    const ended = () => finish('server-end');
    const closed = () => { if (!res.writableFinished) aborted(); };
    req.once('aborted', aborted);
    res.once('finish', ended);
    res.once('close', closed);
    void this.write({...common, stage: 'server-start'});
    next();
  };

  /** raw-body already counted these bytes. Observe its error without touching
   * the request stream or starting it before the body parser is attached. */
  readonly observeErrors: ErrorRequestHandler = (error,req,_res,next) => {
    const request=this.requests.get(req);
    if(request&&!request.errorObserved&&['request.aborted','request.size.invalid','entity.too.large'].includes(error?.type)) {
      request.errorObserved=true;
      const bounded=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=MAX_BYTES?value:undefined;
      const receivedBytes=bounded(error.received),expectedBytes=bounded(error.expected);
      void this.write({...request.common,stage:'server-body-error',bodyError:error.type,
        elapsedMs:Math.min(MAX_ELAPSED_MS,Math.max(0,Math.round(performance.now()-request.started))),
        ...(receivedBytes===undefined?{}:{receivedBytes}),...(expectedBytes===undefined?{}:{expectedBytes})});
    }
    next(error);
  };
}
