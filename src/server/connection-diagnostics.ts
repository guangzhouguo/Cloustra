import {connectionDiagnosticFrame,hostConnectionDiagnosticSchema,type HostConnectionDiagnostic,type ConnectionDiagnostic} from '../shared/connection-diagnostic.js';
import {timingSafeEqual} from 'node:crypto';
import type {WebSocket} from 'ws';
import type { RequestHandler } from 'express';
import { constants } from 'node:fs';
import { lstat, mkdir, open, type FileHandle } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type {TunnelObservation} from './computer-access.js';

type Evidence=Partial<Omit<ConnectionDiagnostic,'event'|'outcome'>>&{outcome?:ConnectionDiagnostic['outcome']|'cancelled';tunnelTransport?:TunnelObservation['transport'];source:'browser'|'host-tunnel'|'host-socket'|'host-request'|'host-runtime';event:string;timestamp:string;durationMs?:number;hostConnectionId?:string;reportingConnectionId?:string;executionMs?:number;sendMs?:number;bufferedBytes?:number;requestId?:string};
const MAX_LOG_BYTES=256*1024;
const MAX_QUEUED=256;
type Route='bootstrap'|'access'|'sync'|'controls'|'image'|'asset'|'other';
type Method='GET'|'HEAD'|'POST'|'PUT'|'PATCH'|'DELETE'|'OPTIONS'|'OTHER';
interface ConnectionRecord {
  requestId:string;
  route:Route;
  method:Method;
  event:'start'|'finish'|'aborted';
  timestamp:string;
  status?:number;
  durationMs?:number;
  bytesSent?:number;
}

function routeCategory(path:string):Route {
  if(path==='/api/bootstrap')return 'bootstrap';
  if(path==='/api/mobile/access')return 'access';
  if(/^\/api\/apps\/codex\/sessions\/[^/]+\/sync$/.test(path))return 'sync';
  if(path==='/api/apps/codex/bridge'||/^\/api\/apps\/codex\/sessions\/[^/]+\/(?:interactions(?:\/answer)?|queue(?:\/action)?|deliveries)$/.test(path))return 'controls';
  if(path==='/api/codex-images'||/^\/api\/(?:session-images|attachments)\/[^/]+$/.test(path))return 'image';
  if(path.startsWith('/assets/')||['/','/index.html','/manifest.webmanifest','/sw.js','/favicon.ico'].includes(path))return 'asset';
  return 'other';
}

async function privateLog(path:string,append:boolean):Promise<FileHandle> {
  const file=await open(path,constants.O_RDWR|constants.O_CREAT|constants.O_NOFOLLOW|constants.O_NONBLOCK|(append?constants.O_APPEND:0),0o600);
  try {
    const stat=await file.stat();
    if(!stat.isFile()||stat.nlink!==1)throw Error('Invalid diagnostics destination');
    if(process.platform==='win32'){
      // Windows lacks O_NOFOLLOW. Verify the directory entry against the open handle.
      const entry=await lstat(path);
      if(!entry.isFile()||entry.dev!==stat.dev||entry.ino!==stat.ino)throw Error('Invalid diagnostics destination');
    }
    await file.chmod(0o600);
    return file;
  } catch(error){await file.close();throw error;}
}

/** Private coarse HTTP metadata only. No request URL, header, identifier or
 * body enters a record; start events also reveal requests still in flight. */
export class ConnectionDiagnostics {
  private pending=Promise.resolve();
  private queued=0;
  constructor(private readonly dataDir:string){}
  private bodySamples=new Map<string,number>();
  observeBodyStage(stage:'queue'|'native-read'|'mirror-enqueue'|'projection'|'bridge',elapsedMs:number,outcome:'ok'|'failed'|'cancelled'){
    if(!Number.isFinite(elapsedMs)||elapsedMs<0)return;
    const key=`${stage}:${outcome}:${elapsedMs>=1000?'slow':'fast'}`,now=Date.now();
    if(now-(this.bodySamples.get(key)??-Infinity)<60000)return;
    this.bodySamples.set(key,now);
    this.write({source:'host-runtime',event:`body-${stage}`,elapsedMs:Math.min(86400000,Math.round(elapsedMs)),outcome,timestamp:new Date(now).toISOString()});
  }

  private write(record:ConnectionRecord|Evidence):void {
    if(this.queued>=MAX_QUEUED)return;
    const line=JSON.stringify(record)+'\n',bytes=Buffer.byteLength(line);
    if(bytes>1024)return;
    this.queued++;
    this.pending=this.pending.then(async()=>{
      await mkdir(this.dataDir,{recursive:true,mode:0o700});
      const evidence='source'in record,limit=evidence?512*1024:MAX_LOG_BYTES,path=join(this.dataDir,evidence?'connection-health.jsonl':'connection-diagnostics.jsonl');
      // Windows append-only handles deny truncate. This queue serializes
      // writes, so use the checked file size as the write offset there.
      const append=process.platform!=='win32';
      const file=await privateLog(path,append);
      try {
        const stat=await file.stat();
        if(stat.size>limit)await file.truncate(0);
        else if(stat.size+bytes>limit){
          // Rotate via checked file handles, so a symlink or hard link at
          // either destination can never redirect diagnostic writes.
          const backup=await privateLog(path+'.1',false);
          try {
            const contents=Buffer.alloc(stat.size);
            let offset=0;
            while(offset<contents.length){const read=await file.read(contents,offset,contents.length-offset,offset);if(!read.bytesRead)break;offset+=read.bytesRead;}
            await backup.truncate(0);await backup.writeFile(contents.subarray(0,offset));
          } finally {await backup.close();}
          await file.truncate(0);
        }
        if(append)await file.writeFile(line);
        else {
          const buffer=Buffer.from(line),position=stat.size+bytes>limit?0:stat.size;
          let offset=0;
          while(offset<buffer.length){
            const {bytesWritten}=await file.write(buffer,offset,buffer.length-offset,position+offset);
            if(!bytesWritten)throw Error('Incomplete diagnostics write');
            offset+=bytesWritten;
          }
        }
      } finally {await file.close();}
    }).catch(()=>{/* Telemetry failure must not change a request or poison the queue. */}).finally(()=>{this.queued--;});
  }

  observeSocket(socket:WebSocket,authorize:()=>{csrfToken:string}|null):(record:HostConnectionDiagnostic)=>void {
    const started=performance.now(),hostConnectionId=randomUUID();
    let client:Pick<ConnectionDiagnostic,'clientId'|'connectionId'|'clientKind'>={};
    socket.once('close',(code:number)=>{if(Number.isInteger(code)&&code>=0&&code<=4999)this.write({source:'host-socket',hostConnectionId,...client,event:'close',code,timestamp:new Date().toISOString(),durationMs:Math.min(86400000,Math.max(0,Math.round(performance.now()-started)))});});
    let remaining=64,windowStart=Date.now();
    socket.on('message',(raw,binary)=>{
      if(binary)return;
      try{
        const value=JSON.parse(raw.toString());if(value?.type!=='connection.diagnostic')return;
        const frame=connectionDiagnosticFrame.safeParse(value);if(!frame.success)return;
        const auth=authorize();if(!auth)return;
        const a=Buffer.from(frame.data.csrfToken),b=Buffer.from(auth.csrfToken);if(a.length!==b.length||!timingSafeEqual(a,b))return;
        if(Date.now()-windowStart>=60000){remaining=64;windowStart=Date.now();}
        for(const record of frame.data.records){if(remaining--<=0)break;if(record.event==='socket-open'&&record.clientId)client={clientId:record.clientId,connectionId:record.connectionId,clientKind:record.clientKind};this.write({...record,source:'browser',reportingConnectionId:hostConnectionId,timestamp:new Date().toISOString()});}
      }catch{/* Malformed or unauthorized telemetry cannot affect a connection. */}
    });
    const sampled=new Map<string,number>();let hostRemaining=120,hostWindow=Date.now();
    return record=>{
      try{if(!authorize())return;const parsed=hostConnectionDiagnosticSchema.safeParse(record);if(!parsed.success)return;
       const now=Date.now();if(now-hostWindow>=60000){hostWindow=now;hostRemaining=120;}
       if(hostRemaining<=0)return;
       if(record.outcome==='ok'&&record.elapsedMs<2000&&now-(sampled.get(record.operation)??-Infinity)<60000)return;
       sampled.set(record.operation,now);hostRemaining--;this.write({...parsed.data,...client,source:'host-request',hostConnectionId,timestamp:new Date().toISOString()});
      }catch{/* Observability never changes a response. */}
    };
  }

  startHostMonitor():()=>void {
    let last=performance.now(),reported=-Infinity;
    const timer=setInterval(()=>{const now=performance.now(),delay=now-last-1000;last=now;if(delay<1000||now-reported<30000)return;reported=now;this.write({source:'host-runtime',event:'event-loop-delay',timestamp:new Date().toISOString(),elapsedMs:Math.min(86400000,Math.max(0,Math.round(delay)))});},1000);timer.unref?.();return()=>clearInterval(timer);
  }

  observeTunnel(record:TunnelObservation):void {
    this.write({source:'host-tunnel',timestamp:new Date().toISOString(),event:record.event,
      ...(record.transport ? {tunnelTransport:record.transport} : {}),
      ...(Number.isInteger(record.code)&&record.code!>=0&&record.code!<=255?{code:record.code}:{}),
      ...(Number.isFinite(record.durationMs)?{durationMs:Math.min(86400000,Math.max(0,Math.round(record.durationMs!)))}:{})});
  }

  readonly observe:RequestHandler=(req,res,next)=>{
    if(res.locals.accessMode!=='remote'&&res.locals.accessMode!=='public')return next();
    try {
      const method:Method=['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(req.method)?req.method as Method:'OTHER';
      const common={requestId:randomUUID(),route:routeCategory(req.path),method};
      const started=performance.now();let completed=false;
      const finish=(event:'finish'|'aborted')=>{
        if(completed)return;completed=true;
        req.removeListener('aborted',aborted);res.removeListener('finish',ended);res.removeListener('close',closed);
        try {
          const status=res.headersSent||event==='finish'?res.statusCode:undefined;
          const length=res.getHeader('Content-Length');
          const bytes=typeof length==='number'?length:typeof length==='string'&&/^\d{1,16}$/.test(length)?Number(length):undefined;
          // Content-Length is meaningful only after a completed response. It
          // cannot establish how much reached the peer on an aborted stream.
          const bytesSent=event==='finish'?(method==='HEAD'||status===204||status===304?0:bytes):undefined;
          this.write({...common,event,timestamp:new Date().toISOString(),durationMs:Math.min(86400000,Math.max(0,Math.round(performance.now()-started))),
            ...(status!==undefined&&Number.isInteger(status)&&status>=100&&status<=599?{status}:{}),
            ...(bytesSent!==undefined&&Number.isSafeInteger(bytesSent)&&bytesSent>=0?{bytesSent}:{})});
        } catch {/* A diagnostics field must never interfere with completion. */}
      };
      const aborted=()=>finish('aborted'),ended=()=>finish('finish'),closed=()=>{if(!res.writableFinished)aborted();};
      req.once('aborted',aborted);res.once('finish',ended);res.once('close',closed);
      this.write({...common,event:'start',timestamp:new Date().toISOString()});
    } catch {/* Classification or storage failure must not alter the request. */}
    next();
  };
}
