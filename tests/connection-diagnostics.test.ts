import {EventEmitter} from 'node:events';
import type {WebSocket} from 'ws';
import express from 'express';
import { createServer, request as httpRequest } from 'node:http';
import { linkSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ConnectionDiagnostics } from '../src/server/connection-diagnostics';
import { privatePath, secureDirectory } from '../src/shared/private-files.mjs';

const cleanups:Array<()=>Promise<void>>=[];
it('samples body stages without session identifiers and bounds repeated slow-stage logging',async()=>{
 const f=await fixture();
 for(let i=0;i<100;i++)f.diagnostics.observeBodyStage('native-read',23066,'failed');
 f.diagnostics.observeBodyStage('projection',8,'ok');
 await expect.poll(()=>f.healthRecords().length).toBe(2);
 expect(f.healthRecords().map(r=>({event:r.event,elapsedMs:r.elapsedMs,outcome:r.outcome}))).toEqual([
  {event:'body-native-read',elapsedMs:23066,outcome:'failed'},{event:'body-projection',elapsedMs:8,outcome:'ok'}
 ]);
 expect(Object.keys(f.healthRecords()[0]).sort()).toEqual(['elapsedMs','event','outcome','source','timestamp']);
});
afterEach(async()=>{for(const cleanup of cleanups.splice(0))await cleanup();});
async function fixture() {
  const root=mkdtempSync(join(tmpdir(),'connection-diagnostics-')),dataDir=join(root,'private');
  const path=join(dataDir,'connection-diagnostics.jsonl');
  const app=express(),diagnostics=new ConnectionDiagnostics(dataDir);
  app.use((req,res,next)=>{res.locals.accessMode=req.headers['x-test-mode']??'remote';next();});
  app.use(diagnostics.observe);
  app.use((req,res)=>{if(req.path.endsWith('/stall'))return;res.status(req.path.endsWith('/failure')?503:200).type('text').send('secret response body');});
  const server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const address=server.address();if(!address||typeof address==='string')throw Error('port');
  const url=`http://127.0.0.1:${address.port}`;
  const records=():Array<Record<string,unknown>>=>{try{return readFileSync(path,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}};
  cleanups.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));rmSync(root,{recursive:true,force:true});});
  const healthPath=join(dataDir,'connection-health.jsonl'),healthRecords=()=>{try{return readFileSync(healthPath,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));}catch{return [];}};
  return {root,dataDir,path,url,records,healthPath,healthRecords,diagnostics};
}

it.each(['remote','public'])('records only coarse %s request metadata without leaking identifiers, queries, headers or bodies',async(mode)=>{
  const f=await fixture();
  if(process.platform==='win32')secureDirectory(f.dataDir);
  for(const mode of ['local','denied'])await fetch(f.url+'/api/bootstrap',{headers:{'X-Test-Mode':mode}});
  expect(f.records()).toEqual([]);
  const thread='11111111-1111-4111-8111-111111111111';
  const routes=[['/api/bootstrap','bootstrap'],['/api/mobile/access','access'],[`/api/apps/codex/sessions/${thread}/sync`,'sync'],[`/api/apps/codex/sessions/${thread}/interactions`,'controls'],['/api/session-images/private-image-id','image'],['/assets/private-build.js','asset'],['/private-document-path','other']];
  for(const [path,route] of routes){
    const response=await fetch(f.url+path+'?token=secret-query&cursor=private-cursor',{headers:{'X-Test-Mode':mode,Cookie:'secret-cookie','X-Butler-Token':'secret-token','User-Agent':'secret-user-agent'}});
    expect(response.status).toBe(200);await response.text();
    await expect.poll(()=>f.records().filter(record=>record.route===route&&record.event==='finish').length).toBe(1);
  }
  const records=f.records();expect(records).toHaveLength(routes.length*2);
  for(const [path,route] of routes){
    const entries=records.filter(record=>record.route===route);
    expect(entries.map(record=>record.event)).toEqual(['start','finish']);
    expect(entries[1]).toMatchObject({requestId:entries[0].requestId,method:'GET',status:200,durationMs:expect.any(Number),bytesSent:20,timestamp:expect.any(String)});
  }
  const text=readFileSync(f.path,'utf8');
  for(const privateValue of [thread,'secret','private-image-id','private-build','private-document-path','private-cursor','Cookie','User-Agent','token=','/api/'])expect(text).not.toContain(privateValue);
  expectPrivateLog(f.path);
});

function expectPrivateLog(path:string){
  if(process.platform==='win32')expect(privatePath(path)).toBe(true);
  else expect(statSync(path).mode&0o777).toBe(0o600);
}

it('records arrival before a stalled response and a client disconnect exactly once without inventing sent bytes',async()=>{
  const f=await fixture();
  const request=httpRequest(f.url+'/api/apps/codex/sessions/private-thread/stall');request.on('error',()=>{});request.end();
  try{await expect.poll(()=>f.records().length).toBe(1);expect(f.records()[0].event).toBe('start');}
  finally{request.destroy();}
  await expect.poll(()=>f.records().length).toBe(2);
  expect(f.records().map(record=>record.event)).toEqual(['start','aborted']);
  expect(f.records()[1]).toMatchObject({requestId:f.records()[0].requestId,durationMs:expect.any(Number)});
  expect(f.records()[1]).not.toHaveProperty('status');expect(f.records()[1]).not.toHaveProperty('bytesSent');
});

it('preserves a server error status and rotates within one private backup',async()=>{
  const f=await fixture();secureDirectory(f.dataDir);
  const line=JSON.stringify({event:'older'})+'\n';
  writeFileSync(f.path,line.repeat(Math.floor((256*1024-80)/line.length)),{mode:0o644});
  writeFileSync(f.path+'.1','previous backup',{mode:0o644});
  const response=await fetch(f.url+'/api/failure');expect(response.status).toBe(503);await response.text();
  await expect.poll(()=>f.records().some(record=>record.event==='finish')).toBe(true);
  expect(f.records().find(record=>record.event==='finish')).toMatchObject({status:503});
  for(const path of [f.path,f.path+'.1']){expect(statSync(path).size).toBeLessThanOrEqual(256*1024);expectPrivateLog(path);}
  expect(readFileSync(f.path+'.1','utf8')).toContain('older');
});

it('continues appending after rotating a full health log or truncating an oversized one',async()=>{
  for(const extra of [0,1]){
    const f=await fixture();mkdirSync(f.dataDir,{recursive:true});
    const previous=' '.repeat(512*1024+extra);
    writeFileSync(f.healthPath,previous);
    f.diagnostics.observeBodyStage('queue',10,'ok');
    f.diagnostics.observeBodyStage('projection',21,'ok');
    await expect.poll(()=>f.healthRecords().map(row=>row.event)).toEqual(['body-queue','body-projection']);
    expect(statSync(f.healthPath).size).toBeLessThan(1024);
    if(!extra)expect(readFileSync(f.healthPath+'.1','utf8')).toBe(previous);
  }
});

it('keeps serving requests without writing through a linked diagnostic file',async()=>{
  const f=await fixture();mkdirSync(f.dataDir,{recursive:true});
  const target=join(f.root,'untouched');writeFileSync(target,'private target');
  try{symlinkSync(target,f.path);}
  catch(error){
    if(process.platform!=='win32'||(error as NodeJS.ErrnoException).code!=='EPERM')throw error;
    // Creating file symlinks can require elevation on Windows. The same
    // single-file guard must reject hard links without special privileges.
    linkSync(target,f.path);
  }
  const response=await fetch(f.url+'/api/bootstrap');expect(response.status).toBe(200);expect(await response.text()).toBe('secret response body');
  // The request must not wait for storage, and a failed telemetry write cannot
  // follow the link and overwrite its target.
  await new Promise(done=>setTimeout(done,30));expect(readFileSync(target,'utf8')).toBe('private target');
});

it('accepts bounded socket metadata only with current authorization and omits credentials',async()=>{
 const f=await fixture(),socket=new EventEmitter();let active=true;
 f.diagnostics.observeSocket(socket as WebSocket,()=>active?{csrfToken:'secret-token'}:null);
 const report=(csrfToken:string,extra={})=>socket.emit('message',Buffer.from(JSON.stringify({type:'connection.diagnostic',csrfToken,records:[{event:'socket-close',code:1006,elapsedMs:1000,...extra}]})),false);
 report('wrong');report('secret-token',{text:'private chat'});report('secret-token');
 await expect.poll(()=>f.healthRecords().length).toBe(1);expect(f.healthRecords()[0]).toMatchObject({source:'browser',event:'socket-close',code:1006});
 active=false;report('secret-token');await new Promise(r=>setTimeout(r,20));expect(f.healthRecords()).toHaveLength(1);
 const text=readFileSync(f.healthPath,'utf8');expect(text).not.toContain('secret-token');expect(text).not.toContain('private chat');
});

it('keeps device and host connection evidence separate from routine HTTP rotation',async()=>{
 const f=await fixture(),socket=new EventEmitter(),trace=f.diagnostics.observeSocket(socket as WebSocket,()=>({csrfToken:'fixture'}));
 if(process.platform==='win32')secureDirectory(f.dataDir);
 const clientId='22222222-2222-4222-8222-222222222222',connectionId='33333333-3333-4333-8333-333333333333';
 socket.emit('message',Buffer.from(JSON.stringify({type:'connection.diagnostic',csrfToken:'fixture',records:[{event:'socket-open',clientId,connectionId,clientKind:'phone'}]})),false);
 trace({event:'sync-read',operation:'workspace.directory',requestId:'44444444-4444-4444-8444-444444444444',elapsedMs:2100,executionMs:2000,sendMs:100,status:200,outcome:'ok',bufferedBytes:0});
 socket.emit('close',1006);await expect.poll(()=>f.healthRecords().length).toBe(3);
 const [browser,read,closed]=f.healthRecords();expect(read).toMatchObject({source:'host-request',clientId,connectionId,clientKind:'phone',executionMs:2000,sendMs:100});expect(closed.hostConnectionId).toBe(read.hostConnectionId);expect(browser.reportingConnectionId).toBe(read.hostConnectionId);
 expect(f.records()).toEqual([]);expectPrivateLog(f.healthPath);
});
it('samples large Mac scheduler delays with one global monitor',async()=>{
 const f=await fixture();vi.useFakeTimers();let monotonic=0;const clock=vi.spyOn(performance,'now').mockImplementation(()=>monotonic),stop=f.diagnostics.startHostMonitor();
 try{monotonic=11000;await vi.advanceTimersByTimeAsync(1000);}finally{stop();clock.mockRestore();vi.useRealTimers();}
 await expect.poll(()=>f.healthRecords().length).toBe(1);expect(f.healthRecords()[0]).toMatchObject({source:'host-runtime',event:'event-loop-delay',elapsedMs:10000});
});

it('does not mistake wall-clock corrections for host event-loop stalls',async()=>{
 const f=await fixture();vi.useFakeTimers();const stop=f.diagnostics.startHostMonitor();
 try{vi.setSystemTime(Date.now()+10000);await vi.advanceTimersByTimeAsync(1000);}finally{stop();vi.useRealTimers();}
 await new Promise(r=>setTimeout(r,30));expect(f.healthRecords()).toEqual([]);
});
