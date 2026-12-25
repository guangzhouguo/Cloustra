import {it,expect} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import sharp from 'sharp';
import {UwDocuments} from '../src/server/uw/documents';
import {randomUUID} from 'node:crypto';
import {CodexAdapter} from '../src/server/adapters/codex';
import {Applications} from '../src/server/applications';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {BUSINESS_LIMITS} from '../src/shared/direct-business-protocol';
import type {SessionItem} from '../src/shared/types';

it('pages final UTF-8 session presentation without skipping source rows or reducing internal source reads',async()=>{
 const root=mkdtempSync(join(tmpdir(),'direct-large-history-')),id=randomUUID();mkdirSync(join(root,'sessions'));
 const state=new DatabaseSync(join(root,'state_5.sqlite')),history=new DatabaseSync(join(root,'thread_history_1.sqlite'));
 state.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,name TEXT,cwd TEXT,model TEXT,updated_at_ms INTEGER,updated_at INTEGER,archived INTEGER,history_mode TEXT,rollout_path TEXT)');
 state.prepare('INSERT INTO threads VALUES(?,?,NULL,?,?,1000,1,0,?,?)').run(id,'Synthetic history',root,'fixture','paginated',join(root,'sessions','missing.jsonl'));
 history.exec('CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT,PRIMARY KEY(thread_id,turn_id)); CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,updated_at_ordinal INTEGER,item_type TEXT,item_json TEXT,created_at_ms INTEGER,PRIMARY KEY(thread_id,turn_id,item_id))');
 history.prepare('INSERT INTO thread_turns VALUES(?,?,?,?)').run(id,'turn',1,'completed');
 const imagePath=join(root,'earlier.png');writeFileSync(imagePath,await sharp({create:{width:2,height:2,channels:4,background:'white'}}).png().toBuffer());
 const text='测'.repeat(32768),insert=history.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?,?,?)');
 for(let n=1;n<=201;n++){
  const type=n%3===0?'userMessage':'agentMessage';
  const body=type==='userMessage'?{content:[{type:'text',text}]}:{text:n===2?'![Earlier](<'+imagePath+'>)\n'+text:text,...(n%3===1?{phase:'commentary'}:{})};
  insert.run(id,'turn',String(n),n,n,type,JSON.stringify({type,id:String(n),...body}),1000+n);
 }
 const adapter=new CodexAdapter({codexHome:root}),store=new Store(join(root,'store.sqlite'));
 const applications=new Applications({projectRoot:root,sources:{codex:adapter,zcode:{available:()=>false,list:async()=>({items:[],total:0,limit:1,offset:0,observedAt:'',scope:'fixture'}),read:async()=>{throw Error('No synthetic ZCode session');}}}});
 const documents=new UwDocuments({directory:join(root,'documents'),python:resolve('.local/pdf-editor-venv/bin/python')});
 const app=createApp({store,adapter,applications,uwDocuments:documents,projectRoot:root,dataDir:root,paintHome:root,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('not used');},stop:async()=>{},close:async()=>{}}});
 const call=async(path:string)=>{const result=await app.locals.executeRemote(matchRemoteCall('GET',path),{accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}});expect(result.status).toBe(200);expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(BUSINESS_LIMITS.jsonBytes-1024);return result.body;};
 const ids=(items:SessionItem[]):string[]=>items.flatMap(item=>item.activityItems?ids(item.activityItems):[item.id]);
 try{
  const single=await call(`/api/apps/codex/sessions/${id}?limit=1`);expect(single.items[0].text).toBe(text);
  const raw=await adapter.read(id,200);expect(raw.items).toHaveLength(200);expect(raw.items[0].id).toBe('2');
  const detail=await call(`/api/apps/codex/sessions/${id}?limit=200`);let collected=ids(detail.items);expect(detail.historyPage.hasMore).toBe(true);
  let before=detail.historyPage.before,pages=0,imageUrl='';
  while(before){const page=await call(`/api/apps/codex/sessions/${id}/history?limit=200&before=${before}`);collected=[...ids(page.items),...collected];imageUrl=page.items.flatMap((item:any)=>item.images??[]).find((image:any)=>image.name==='earlier.png')?.url??imageUrl;before=page.nextCursor;expect(++pages).toBeLessThan(30);}
  expect(imageUrl).toMatch(/^\/api\/session-images\//);
  const preview=await app.locals.executeRemote(matchRemoteCall('POST',`/api/uw/codex/sessions/${id}/documents/preview`,{url:imageUrl}),{accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}});expect(preview.status).toBe(200);
  expect(collected.sort((a,b)=>Number(a)-Number(b))).toEqual(Array.from({length:201},(_,n)=>String(n+1)));
  const sync=await call(`/api/apps/codex/sessions/${id}/sync?limit=200`);expect(sync.type).toBe('snapshot');
  await call(`/api/sessions/${id}`);
  expect((await adapter.read(id,200)).items).toHaveLength(200);
  const originals=Array.from({length:90},()=>store.addMessage('assistant','测'.repeat(50000)));
  const huge=store.addMessage('assistant','🙂'.repeat(3*1024*1024));
  const boot=await call('/api/bootstrap?pages=true');expect(boot.messagePage.hasMore).toBe(true);
  let messages=boot.messages,cursor=boot.messagePage.before;
  while(cursor){const page=await call('/api/messages?before='+cursor);messages=[...page.items,...messages];cursor=page.before;}
  expect(messages.map((m:any)=>m.id)).toEqual([...originals,huge].map(m=>m.id));
  expect(messages.at(-1)).toMatchObject({textTruncated:true,textUrl:'/api/messages/'+huge.id+'/text'});
  const full=await app.locals.executeRemote(matchRemoteCall('GET','/api/messages/'+huge.id+'/text'),{accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}});
  expect(full.kind).toBe('file');expect(Buffer.from(full.file.bytes).toString()).toBe(huge.text);expect(store.listMessages().at(-1)?.text).toBe(huge.text);
  const foreign=await app.locals.executeRemote(matchRemoteCall('GET','/api/messages?before='+randomUUID()),{accessMode:'local',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}});expect(foreign.status).toBe(404);

 }finally{await app.locals.directManager.close();app.locals.closeUploadTransfers();store.close();state.close();history.close();rmSync(root,{recursive:true,force:true});}
},30000);

it('bounds collection display responses and detects changed or cross-scope continuation instead of dropping records',async()=>{
 const {createDocumentHandlers}=await import('../src/server/remote/documents');
 const {createPaintLibraryHandlers}=await import('../src/server/paint-space');
 const {createPaintLayeredHandlers}=await import('../src/server/paint-layered');
 const {executableHandlers}=await import('../src/server/remote/domain');
 const {createRemoteDispatcher}=await import('../src/server/remote/dispatcher');
 const thread=randomUUID(),rows=Array.from({length:301},(_,n)=>({id:randomUUID(),threadId:thread,name:'测'.repeat(10000),updatedAt:'2026-10-18',sourcePath:'/synthetic/'+n}));
 const documents={list:async()=>({items:rows}),refresh:async()=>({items:rows}),setMembership:async()=>({items:rows})};
 const execute=createRemoteDispatcher(executableHandlers({...createDocumentHandlers({documents:documents as any}),...createPaintLibraryHandlers({list:async()=>({items:rows})} as any),...createPaintLayeredHandlers({list:async()=>rows} as any,{list:async()=>({items:rows})} as any)}));
 const context={accessMode:'local' as const,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 const read=async(path:string)=>{const result=await execute(matchRemoteCall('GET',path)!,context);expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(BUSINESS_LIMITS.jsonBytes-1024);return result as any;};
 for(const path of [`/api/uw/codex/sessions/${thread}/documents`,'/api/paint/library']){
  const first=await read(path+'?pages=true');expect(first.body.items.length).toBeLessThan(rows.length);expect(first.body.nextCursor).toBeTruthy();
  let cursor=first.body.nextCursor,ids=first.body.items.map((row:any)=>row.id);
  while(cursor){const page=await read(path+'?pages=true&cursor='+cursor);ids.push(...page.body.items.map((row:any)=>row.id));cursor=page.body.nextCursor;}
  expect(new Set(ids).size).toBe(rows.length);expect(ids).toHaveLength(rows.length);
  const cross=await read((path.startsWith('/api/paint')?`/api/uw/codex/sessions/${thread}/documents`:'/api/paint/library')+'?pages=true&cursor='+first.body.nextCursor);expect(cross.status).toBe(400);
  rows.push({...rows[0],id:randomUUID()});expect((await read(path+'?pages=true&cursor='+first.body.nextCursor)).status).toBe(409);rows.pop();
 }
 for(const suffix of ['/refresh','/'+rows[0].id+'/membership']){
  const result=await execute(matchRemoteCall('POST',`/api/uw/codex/sessions/${thread}/documents`+suffix+'?pages=true',suffix==='/refresh'?{}:{member:true})!,context);expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(BUSINESS_LIMITS.jsonBytes-1024);expect((result as any).body.nextCursor).toBeTruthy();
 }
});

it('accounts for Office UTF-8 notice and revision overhead at the existing worker boundary',async()=>{
 const {officeContentWorker,readOfficeContent}=await import('../src/server/uw/office-content');
 const {fixturePython}=await import('./helpers/python');
 const root=mkdtempSync(join(tmpdir(),'office-wire-boundary-')),worker=join(root,'boundary.py');
 // Adversarial subprocess boundary, not a valid Excel sheet title or a claim
 // about real Office semantics. The worker output itself remains below 8 MiB.
 writeFileSync(worker,"import json\nprint(json.dumps({'ok':True,'result':{'kind':'xlsx','sections':[{'id':'sheet:1','title':'x'*(8*1024*1024-250),'blocks':[]}]}}))\n");
 try{
  const result=await officeContentWorker<any>(fixturePython,{action:'read',input:'synthetic',kind:'xlsx'},worker);expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(BUSINESS_LIMITS.jsonBytes);
  const status=await readOfficeContent(fixturePython,'synthetic','xlsx',100,worker).then(()=>200,error=>error.status);expect(status).toBe(413);
 }finally{rmSync(root,{recursive:true,force:true});}
},20000);

it('keeps a valid Office file at the one-million-codepoint text limit below the complete UTF-8 envelope',async()=>{
 const {readOfficeContent}=await import('../src/server/uw/office-content');const {fixturePython}=await import('./helpers/python');
 const root=mkdtempSync(join(tmpdir(),'office-full-text-')),path=join(root,'valid.docx');
 try{
  execFileSync(fixturePython,['-c',"from docx import Document;import sys;d=Document();d.add_paragraph('🙂'*1000000);d.save(sys.argv[1])",path]);
  const content=await readOfficeContent(fixturePython,path,'docx',100);expect([...content.sections[0].blocks[0].text]).toHaveLength(1000000);
  expect(Buffer.byteLength(JSON.stringify({version:'direct-business-v2',peerEpoch:randomUUID(),callId:randomUUID(),status:200,body:content}))).toBeLessThan(BUSINESS_LIMITS.jsonBytes);
 }finally{rmSync(root,{recursive:true,force:true});}
},20000);
