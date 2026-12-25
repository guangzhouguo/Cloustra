import { createServer, request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp, type CodexSyncPort } from '../src/server/app.js';
import { Store } from '../src/server/store.js';
import { MobileAccess,MOBILE_SESSION_COOKIE } from '../src/server/mobile-access.js';
import { CodexAdapter } from '../src/server/adapters/codex.js';
import type { UwRequest, UwTask, UwView } from '../src/shared/uw.js';
import type { SessionDetail } from '../src/shared/types.js';
import type { UwDocuments } from '../src/server/uw/documents.js';
import type { UwPdfPreview } from '../src/shared/uw.js';

const thread='01a0b831-0c89-7430-9ca1-c929a550d2b3';
const taskId='e6aaf035-d48d-43ee-97e8-06d1a24a3ec2';
const detail:SessionDetail={session:{id:thread,provider:'codex',title:'日常',cwd:'/project',model:null,updatedAt:'',archived:false,state:'completed',stateSource:'persisted',capabilities:{read:true,send:true,interrupt:false}},items:[],totalItems:0,coverage:'complete',coverageNote:'fixture',observedAt:'',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''}};
const task:UwTask={id:taskId,requestId:taskId,threadId:thread,text:'额外要求',attachmentIds:[],model:'deepseek-v4-pro',status:'queued',round:0,deliveryRequestId:null,turnId:null,error:null,createdAt:'',updatedAt:''};
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const fn of cleanup.splice(0))await fn();});
async function fixture(documents?:UwDocuments,codexSync?:CodexSyncPort){
  if(documents)Object.assign(documents,{createLibraryOfficeStore:()=>undefined,createOfficeStore:()=>undefined});
  const root=mkdtempSync(join(tmpdir(),'uw-http-'));
  const store=new Store(join(root,'state.sqlite'));
  const access=new MobileAccess({dataDir:root});
  const view:UwView={threadId:thread,messages:[],tasks:[task],canSend:true,reason:'',session:detail.session};
  const uw={get:vi.fn(async()=>view),send:vi.fn(async(_id:string,_input:UwRequest)=>task),stop:vi.fn(async()=>({...task,status:'stopped' as const}))};
  const pdf={project:vi.fn(async():Promise<UwPdfPreview[]>=>[]),read:vi.fn(async(_token:string,kind:'original'|number)=>kind==='original'?{bytes:Buffer.from('%PDF-fixture'),mime:'application/pdf',name:'报告.pdf'}:{bytes:Buffer.from('png'),mime:'image/png',name:'报告-1.png'})};
  class Adapter extends CodexAdapter{override async read(){return detail;}}
  const adapter=new Adapter({codexHome:join(root,'empty')});
  const app=createApp({store,adapter,uw,uwPdf:pdf,uwDocuments:documents,codexSync,mobileAccess:access,projectRoot:root,dataDir:root,credentialConfigured:true,token:'test-token',runtime:{send:async()=>{throw Error('not used');},stop:async()=>{},close:async()=>{}}});
  const server:Server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();if(!address||typeof address==='string')throw Error('port');
  cleanup.push(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();rmSync(root,{recursive:true,force:true});});
  return {url:`http://127.0.0.1:${address.port}`,root,store,view,uw,pdf,access,adapter};
}
it('shares concurrent preview lookups for one thread and reads again after settlement',async()=>{
 const {url,adapter,pdf}=await fixture();
 let release!:()=>void;
 const hold=new Promise<void>(resolve=>{release=resolve;});
 const read=vi.spyOn(adapter,'read').mockImplementationOnce(async()=>{await hold;return detail;});
 const path=url+`/api/uw/codex/sessions/${thread}/artifacts`;
 const first=fetch(path),second=fetch(path);
 try {
  await vi.waitFor(()=>expect(read).toHaveBeenCalled());
 }finally{release();}
 expect((await Promise.all([first,second])).map(r=>r.status)).toEqual([200,200]);
 expect(pdf.project).toHaveBeenCalledTimes(1);
 expect((await fetch(path)).status).toBe(200);
 expect(read).toHaveBeenCalledTimes(2);
});
it('lets clients poll a slow document lookup across requests and recovers without duplicate rendering',async()=>{
 const {url,pdf}=await fixture();
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 const result:UwPdfPreview[]=[{id:'p',sourceItemId:'output',name:'paper.pdf',sourceLabel:'PDF',pageCount:2,pages:[]}];
 pdf.project.mockImplementationOnce(async()=>{await held;return result;});
 const path=url+`/api/uw/codex/sessions/${thread}/artifacts?lookup=`;
 try {
  const initial=await fetch(path+'start');expect(initial.status).toBe(202);
  const {pending}=await initial.json();expect(pending).toMatch(/^[a-f0-9-]{36}$/);
  const poll=await fetch(path+pending);expect(poll.status).toBe(202);
  expect((await poll.json()).pending).toBe(pending);
  release();
  const ready=await fetch(path+pending);expect(ready.status).toBe(200);
  expect((await ready.json()).items).toEqual(result);
  expect((await (await fetch(path+pending)).json()).items).toEqual(result);
  expect(pdf.project).toHaveBeenCalledTimes(1);
  expect((await (await fetch(path+'start')).json()).items).toEqual([]);
  expect(pdf.project).toHaveBeenCalledTimes(2);
  const other=path.replace(thread,taskId);
  expect((await (await fetch(other+pending)).json()).items).toEqual([]);
  expect(pdf.project).toHaveBeenCalledTimes(3);
 }finally{release();}
});
it('keeps UW task APIs scoped, validated, authenticated and immediately acknowledged',async()=>{
  const {url,uw}=await fixture();const path=`/api/uw/codex/sessions/${thread}`;
  expect((await fetch(url+path)).status).toBe(200);
  const headers={'Content-Type':'application/json','X-Butler-Token':'test-token'};
  const payload={requestId:taskId,text:'额外要求'};
  expect((await fetch(url+path+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)})).status).toBe(403);
  for(const body of [{...payload,threadId:'other'}, {...payload,text:''}, {...payload,attachmentIds:['not-uuid']}]){
    expect((await fetch(url+path+'/messages',{method:'POST',headers,body:JSON.stringify(body)})).status).toBe(400);
  }
  const sent=await fetch(url+path+'/messages',{method:'POST',headers,body:JSON.stringify(payload)});
  expect(sent.status).toBe(202);expect((await sent.json()).status).toBe('queued');expect(uw.send).toHaveBeenCalledExactlyOnceWith(thread,payload);
  expect((await fetch(url+path+`/tasks/${taskId}/stop`,{method:'POST',headers,body:'{}'})).status).toBe(200);
  expect(uw.stop).toHaveBeenCalledExactlyOnceWith(thread,taskId);
  expect((await fetch(url+'/api/uw/codex/sessions/not-a-thread')).status).toBe(400);
});
it('projects UW uploaded and native images to opaque image URLs instead of returning local locators',async()=>{
  const {url,root,store,view}=await fixture();
  const image=join(root,'test.png');writeFileSync(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64'));
  store.addAttachment({id:taskId,name:'图片.png',mimeType:'image/png',size:180,path:image});
  view.messages=[{id:'u',threadId:thread,taskId,role:'user',text:'看图',attachmentIds:[taskId],sourceTurnId:null,createdAt:''},{id:'a',threadId:thread,taskId,role:'assistant',text:'已处理',attachmentIds:[],sourceTurnId:'turn',createdAt:'',source:{turnId:'turn',items:[{id:'orig',turnId:'turn',role:'assistant',text:'原图',kind:'agentMessage',timestamp:null,imageSources:[{id:'picture',name:'图.png',path:image}]}]}}];
  const body=await (await fetch(url+`/api/uw/codex/sessions/${thread}`)).json();
  expect(JSON.stringify(body)).not.toContain(root);expect(JSON.stringify(body)).not.toContain('imageSources');
  expect(body.messages[0].images[0].url).toMatch(/^\/api\/session-images\//);
  expect((await fetch(url+body.messages[0].images[0].url)).status).toBe(200);
  expect(body.messages[1].source.items[0].images[0].url).toMatch(/^\/api\/session-images\//);
});
it('serves only bounded PDF token routes and disallows client file paths',async()=>{
  const {url,pdf,adapter}=await fixture();const token='a'.repeat(43);
  const read=vi.spyOn(adapter,'read');
  expect((await fetch(url+`/api/uw/codex/sessions/${thread}/artifacts`)).status).toBe(200);
  expect(read).toHaveBeenCalledWith(thread,200,{fileReferences:'visible-window'});
  expect(pdf.project).toHaveBeenCalledOnce();
  const page=await fetch(url+`/api/uw/pdf/${token}/page/1`);expect(page.status).toBe(200);expect(page.headers.get('content-type')).toContain('image/png');
  const original=await fetch(url+`/api/uw/pdf/${token}/original`);expect(original.headers.get('content-disposition')).toContain('attachment');
  for(const path of [`/api/uw/pdf/${token}/page/0`,`/api/uw/pdf/${token}/page/4`,`/api/uw/pdf/bad/original`,`/api/uw/pdf/${token}/original?path=/private/file.pdf`])expect((await fetch(url+path)).status).toBe(400);
  expect(pdf.read).toHaveBeenCalledTimes(2);
});
it('opens only a PDF token belonging to the selected conversation and enforces the existing write token',async()=>{
  const openBytes=vi.fn(async()=>({id:taskId,threadId:thread,name:'报告.pdf',kind:'pdf',pageCount:1,revision:0,sourcePath:'/private/import',downloadUrl:'/download'}));
  const documents={openBytes} as unknown as UwDocuments;
  const {url,pdf}=await fixture(documents);
  const path=url+`/api/uw/codex/sessions/${thread}/documents/open`;
  const source=`/api/uw/pdf/${'b'.repeat(43)}/original`;
  const body=JSON.stringify({url:source});
  const headers={'Content-Type':'application/json','X-Butler-Token':'test-token'};
  expect((await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body})).status).toBe(403);
  expect((await fetch(path,{method:'POST',headers,body})).status).toBe(404);
  expect(openBytes).not.toHaveBeenCalled();
  pdf.project.mockResolvedValue([{id:'b'.repeat(43),sourceItemId:'item',name:'报告.pdf',sourceLabel:'PDF',pageCount:1,pages:[],originalUrl:source}]);
  expect((await fetch(path,{method:'POST',headers,body})).status).toBe(200);
  expect(openBytes).toHaveBeenCalledExactlyOnceWith(thread,Buffer.from('%PDF-fixture'),'报告.pdf',{convertToPages:false});
  expect((await fetch(path,{method:'POST',headers,body:JSON.stringify({url:'https://example.com/file.pdf'})})).status).toBeGreaterThanOrEqual(400);
  expect(openBytes).toHaveBeenCalledTimes(1);
});

it('returns a durable document handoff without waiting for native Codex execution',async()=>{
  const request={requestId:taskId,text:'文件及批注要求',attachmentIds:[]};
  const documents={buildDispatch:async()=>request} as unknown as UwDocuments;
  const submit=vi.fn(async()=>({id:taskId,requestId:taskId,threadId:thread,text:request.text,status:'submitting' as const,turnId:null,queueId:null,error:null,createdAt:'',updatedAt:''}));
  const send=vi.fn(async()=>{throw Error('must not wait for native send');});
  const transport={status:async()=>({state:'ready' as const,canSend:true,reason:''}),list:()=>[],send,submit};
  const {url}=await fixture(documents,transport);
  const response=await fetch(url+`/api/uw/codex/sessions/${thread}/documents/${taskId}/send`,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'test-token'},body:JSON.stringify({requestId:taskId,revision:1,note:'请处理批注'})});
  expect(response.status).toBe(202);expect((await response.json()).status).toBe('submitting');
  expect(submit).toHaveBeenCalledExactlyOnceWith(thread,request);expect(send).not.toHaveBeenCalled();
});

it.each([false,true])('serves page dimensions (background=%s) only after pairing and validates scope/revision',async background=>{
  const sizes={pages:[{page:1,width:600,height:800},{page:2,width:300,height:500}]};
  const pageSizes=vi.fn(async(id:string,docId:string,revision?:number)=>{
    if(id!==thread||docId!==taskId||revision!==undefined&&revision!==0)throw Object.assign(Error('not found'),{status:404});return sizes;
  });
  const {url,access}=await fixture({pageSizes} as unknown as UwDocuments);
  const path=`/api/uw/codex/sessions/${thread}/documents/${taskId}${background?'/background':''}/page-sizes`;
  const local=await fetch(url+path+'?revision=0');expect(local.status).toBe(200);expect(await local.json()).toEqual(sizes);expect(local.headers.get('cache-control')).toBe('no-store');
  expect(pageSizes).toHaveBeenLastCalledWith(...(background?[thread,taskId,0,true]:[thread,taskId,0]));
  for(const suffix of ['?revision=-1','?revision=1.5','?revision=bad','?revision=2147483648','?path=/private/file'])expect((await fetch(url+path+suffix)).status).toBe(400);
  expect((await fetch(url+path+'?revision=1')).status).toBe(404);
  expect((await fetch(url+path.replace(thread,'22222222-2222-4222-8222-222222222222'))).status).toBe(404);
  access.configure({host:'butler.example.ts.net:8443',ownerLogin:'owner@example.test'});
  const remote={Host:'butler.example.ts.net:8443','Tailscale-User-Login':'owner@example.test',Origin:'https://butler.example.ts.net:8443'};
  const read=(headers:Record<string,string>)=>new Promise<{status:number;data:unknown}>((resolveResult,reject)=>{
    const req=httpRequest(url+path,{headers},response=>{const parts:Buffer[]=[];response.on('data',part=>parts.push(part));response.on('end',()=>resolveResult({status:response.statusCode!,data:JSON.parse(Buffer.concat(parts).toString())}));});req.on('error',reject);req.end();
  });
  const count=pageSizes.mock.calls.length;expect((await read(remote)).status).toBe(401);expect(pageSizes).toHaveBeenCalledTimes(count);
  const paired=access.pair(access.createCode().code,'Test phone');const headers={...remote,Cookie:`${MOBILE_SESSION_COOKIE}=${paired.token}`};
  expect(await read(headers)).toEqual({status:200,data:sizes});
  access.revoke(paired.session.id);expect((await read(headers)).status).toBe(401);
});

it('renews just the requested history image and resolves it in M outside the recent window',async()=>{
  const resolve=vi.fn(async()=>null);
  const {url,root,adapter,uw}=await fixture({resolve} as unknown as UwDocuments);
  const path=join(root,'old.png'),imageId='a'.repeat(32);
  writeFileSync(path,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAAYUlEQVR4nN3QUQ2AMADE0NIgZhImHBGTgwT++V5CwxPQXO64x2CHeW3JIDESIzESIzESIzESIzESIzESIzESIzHnZG0JLeY/H5IYiZEYiZEYiZEYiZEYiZEYiZEYvx7w9gBXfQRuuAEzDAAAAABJRU5ErkJggg==','base64'));
  vi.spyOn(adapter,'readHistoryPage').mockResolvedValue({threadId:thread,items:[{role:'user',id:'old',turnId:'turn',kind:'userMessage',text:'PRIVATE',timestamp:null,imageSources:[{id:imageId,name:'图片 2.png',path}]}],nextCursor:null,hasMore:false,observedAt:'now'});
  const route=url+'/api/apps/codex/sessions/'+thread+'/history';
  const old=(await (await fetch(route)).json()).items[0].images[0];
  const lookup=(source:string,id=thread)=>fetch(url+'/api/uw/codex/sessions/'+id+'/documents/resolve',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'test-token'},body:JSON.stringify({url:source})});
  expect((await lookup(old.url)).status).toBe(200);
  expect(uw.get).not.toHaveBeenCalled();
  const query='?turnId=turn&itemId=old&imageId=';
  const r=await fetch(route+query+imageId);
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({threadId:thread,image:old});
  expect((await fetch(route+query+'b'.repeat(32))).status).toBe(404);
  expect((await fetch(route+'?itemId=old')).status).toBe(400);
  vi.spyOn(adapter,'read').mockResolvedValue({...detail,session:{...detail.session,id:taskId}});
  expect((await lookup(old.url,taskId)).status).toBe(404);
  expect(resolve).toHaveBeenCalledTimes(1);
});

it('adds an unsent uploaded image to the selected Magic Space with its original name and no message dispatch',async()=>{
  const open=vi.fn(async(id:string,_path:string,name:string)=>({id:taskId,threadId:id,name,kind:'image',pageCount:1,revision:0,downloadUrl:'/download'}));
  const resolve=vi.fn(async()=>null);
  const {url,root,store,uw}=await fixture({open,resolve} as unknown as UwDocuments);
  const file=join(root,'stored-upload.png');writeFileSync(file,'uploaded bytes');
  store.addAttachment({id:taskId,name:'相册图片.png',mimeType:'image/png',size:14,path:file});
  const base=url+`/api/uw/codex/sessions/${thread}/documents`,headers={'Content-Type':'application/json','X-Butler-Token':'test-token'};
  const body=JSON.stringify({url:`/api/codex-images/${taskId}`});
  expect((await fetch(base+'/open',{method:'POST',headers:{'Content-Type':'application/json'},body})).status).toBe(403);
  expect((await fetch(base+'/resolve',{method:'POST',headers,body})).status).toBe(200);
  expect(open).not.toHaveBeenCalled();
  const added=await fetch(base+'/open',{method:'POST',headers,body});expect(added.status).toBe(200);
  expect(await added.json()).toMatchObject({threadId:thread,name:'相册图片.png'});
  expect(open).toHaveBeenCalledExactlyOnceWith(thread,file,'相册图片.png',{convertToPages:false});expect(uw.send).not.toHaveBeenCalled();
  expect((await fetch(base.replace(thread,taskId)+'/open',{method:'POST',headers,body})).status).toBe(404);
  for(const source of [`/api/attachments/${taskId}?path=/private/file`,`https://example.com/api/attachments/${taskId}`,'/api/attachments/00000000-0000-4000-8000-000000000000'])expect((await fetch(base+'/open',{method:'POST',headers,body:JSON.stringify({url:source})})).status).toBeGreaterThanOrEqual(400);
  expect(open).toHaveBeenCalledTimes(1);
});
