import {afterEach,expect,it} from 'vitest';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {OnlyOfficeService,loadOnlyOfficeConfig} from '../src/server/onlyoffice';
import {sign,resultUrl} from '../src/server/onlyoffice-protocol';
import type {UwDocuments} from '../src/server/uw/documents';
import type {UwDocument} from '../src/shared/uw-documents';

const config={publicUrl:'https://editor.example/docs',internalUrl:'http://127.0.0.1:18483',callbackBaseUrl:'http://gateway.internal:4327',jwtSecret:'fixture-secret-32-characters-for-signatures'};
const owner={computerId:'laptop',origin:'https://laptop.example',sessionId:'paired-session',preview:false};
const folders:string[]=[];
afterEach(async()=>{for(const path of folders.splice(0))await rm(path,{recursive:true,force:true});});
async function fixture(){
  const directory=await mkdtemp(join(tmpdir(),'onlyoffice-service-'));folders.push(directory);
  const threadId=randomUUID(),documentId=randomUUID(),input={threadId,documentId,requestId:randomUUID(),revision:0};
  let revision=0,current=Buffer.from('source snapshot'),authorized=true,member=true,loseReply=false,count=0;
  const receipts=new Map<string,number>(),results=new Map<string,Buffer>(),requests:string[]=[];
  const fail=(status:number)=>Object.assign(new Error('fixture'),{status});
  const doc=()=>({id:documentId,threadId,name:'预算.xlsx',kind:'pdf',originalKind:'xlsx',pageCount:1,revision} as UwDocument);
  const storage={
    assertThreadAccess:async(id:string)=>{if(id!==threadId)throw fail(404);},
    history:async()=>{if(!member)throw fail(403);},
    get:async()=>doc(),downloadNative:async()=>({bytes:current,name:doc().name,mime:'fixture'}),
    saveEditedOfficeFile:async(t:string,d:string,p:{revision:number;requestId:string},bytes:Buffer)=>{
      if(t!==threadId||d!==documentId||!member)throw fail(403);
      if(receipts.has(p.requestId))return {...doc(),revision:receipts.get(p.requestId)};
      if(p.revision!==revision)throw fail(409);
      count++;revision++;current=Buffer.from(bytes);receipts.set(p.requestId,revision);
      if(loseReply){loseReply=false;throw fail(503);}
      return doc();
    },
  } as unknown as UwDocuments;
  const service=()=>new OnlyOfficeService({directory,config:()=>config,store:()=>storage,assertAccess:p=>{if(p.sessionId!==owner.sessionId||!authorized)throw fail(403);},request:async target=>{
    const path=String(target);requests.push(path);if(path===config.internalUrl+'/healthcheck')return new Response('true');
    const bytes=results.get(path);return bytes?new Response(new Uint8Array(bytes)):new Response('unknown',{status:404});
  }});
  const launch=await service().open(owner,input);
  const cap=new URL(launch.config.document.url).pathname.split('/').at(-2)!;
  const emit=(app:OnlyOfficeService,status:number,url?:string)=>{
    const data={key:launch.sessionId,status,...(url?{url,filetype:'xlsx'}:{})};
    const header='Bearer '+sign({operation:'callback',payload:data},config.jwtSecret);
    return app.callback(launch.sessionId,cap,header,data);
  };
  return {directory,input,service,launch,cap,results,requests,emit,count:()=>count,external:()=>{revision++;current=Buffer.from('external update');},
    revoke:()=>{authorized=false;},remove:()=>{member=false;},lose:()=>{loseReply=true;}};
}

it('binds the signed editor, pinned source and relaunch to the exact owner and file',async()=>{
  const f=await fixture(),app=f.service();
  expect(f.launch.apiScriptUrl).toBe(config.publicUrl+'/web-apps/apps/api/documents/api.js');
  expect(f.launch.config.editorConfig.customization.forcesave).toBe(true);
  expect((await app.open(owner,f.input)).sessionId).toBe(f.launch.sessionId);
  await expect(app.open(owner,{...f.input,documentId:randomUUID()})).rejects.toMatchObject({status:409});
  await expect(app.status({...owner,preview:true},f.launch.sessionId)).rejects.toMatchObject({status:403});
  const source=f.launch.config.document.url;
  const header='Bearer '+sign({operation:'download',payload:{url:source}},config.jwtSecret);
  f.external();
  expect((await app.source(f.launch.sessionId,f.cap,header)).bytes.toString()).toBe('source snapshot');
  await expect(app.source(f.launch.sessionId,f.cap,'Bearer '+f.launch.config.token)).rejects.toMatchObject({status:403});
  await expect(app.source(f.launch.sessionId,f.cap,header.slice(0,-3))).rejects.toMatchObject({status:403});
  f.remove();
  await expect(app.source(f.launch.sessionId,f.cap,header)).rejects.toMatchObject({status:403});
});

it('reconciles a lost force-save reply after restart, and finalizes a repeated final callback once',async()=>{
  const f=await fixture(),app=f.service();
  const url=config.publicUrl+'/cache/files/key/output.xlsx?one';
  f.results.set(config.internalUrl+'/cache/files/key/output.xlsx?one',Buffer.from('first edit'));
  f.lose();
  await expect(f.emit(app,6,url)).rejects.toMatchObject({status:503});
  expect(f.count()).toBe(1);
  expect((await app.recovery(owner,f.launch.sessionId)).bytes.toString()).toBe('first edit');
  const restarted=f.service();
  expect(await f.emit(restarted,6,url)).toEqual({error:0});
  expect(await restarted.status(owner,f.launch.sessionId)).toMatchObject({state:'saved',revision:1,canRecover:false,finalized:false});
  const finalUrl=url.replace('one','two');
  f.results.set(config.internalUrl+'/cache/files/key/output.xlsx?two',Buffer.from('final edit'));
  await f.emit(restarted,2,finalUrl);
  f.results.clear();
  await f.emit(restarted,2,finalUrl);
  expect(await restarted.status(owner,f.launch.sessionId)).toMatchObject({state:'closed',revision:2,finalized:true});
  expect(f.count()).toBe(2);
});

it('rejects unsigned/forged or off-service URLs, and retains a conflict copy without overwriting the source',async()=>{
  const f=await fixture(),app=f.service();
  const body={key:f.launch.sessionId,status:6,url:config.publicUrl+'/cache/book.xlsx'},header='Bearer '+sign({payload:body},config.jwtSecret);
  await expect(app.callback(f.launch.sessionId,f.cap,header,{...body,url:'http://elsewhere/private'})).rejects.toMatchObject({status:403});
  await expect(app.callback(f.launch.sessionId,f.cap,undefined,body)).rejects.toMatchObject({status:403});
  await expect(f.emit(app,6,'http://elsewhere/private')).rejects.toMatchObject({status:403});
  expect(f.requests).not.toContain('http://elsewhere/private');
  await f.emit(app,4);
  expect(await app.status(owner,f.launch.sessionId)).toMatchObject({state:'error',finalized:false});
  f.external();f.results.set(config.internalUrl+'/cache/book.xlsx',Buffer.from('edited copy'));
  await expect(app.callback(f.launch.sessionId,f.cap,undefined,{token:sign({...body,operation:'callback'},config.jwtSecret)})).rejects.toMatchObject({status:409});
  expect(await app.status(owner,f.launch.sessionId)).toMatchObject({state:'conflict',revision:0,canRecover:true,finalized:false});
  expect((await app.recovery(owner,f.launch.sessionId)).bytes.toString()).toBe('edited copy');
  f.results.set(config.internalUrl+'/cache/final.xlsx',Buffer.from('last changes on close'));
  await expect(f.emit(app,2,config.publicUrl+'/cache/final.xlsx')).rejects.toMatchObject({status:409});
  expect((await app.recovery(owner,f.launch.sessionId)).bytes.toString()).toBe('last changes on close');
  expect(f.count()).toBe(0);
  f.revoke();
  await expect(app.recovery(owner,f.launch.sessionId)).rejects.toMatchObject({status:403});
  await expect(f.emit(app,2,body.url)).rejects.toMatchObject({status:403});
});

it('requires private host configuration and supports a no-change disconnect',async()=>{
  const f=await fixture(),app=f.service();
  expect(loadOnlyOfficeConfig(f.directory)).toBeUndefined();
  await writeFile(join(f.directory,'onlyoffice.json'),JSON.stringify(config),{mode:0o600});
  expect(loadOnlyOfficeConfig(f.directory)).toEqual(config);
  await f.emit(app,4);
  expect(await app.status(owner,f.launch.sessionId)).toMatchObject({state:'closed',revision:0,finalized:true});
  await f.emit(app,1);
  expect(await app.status(owner,f.launch.sessionId)).toMatchObject({state:'editing',finalized:false});
});

it('maps only a signed cache result from the bound client relay back to laptop',()=>{
 const local={...config,publicUrl:'http://127.0.0.1:18483',internalUrl:'http://127.0.0.1:18483'};
 const relay='http://'+'e'.repeat(32)+'.localhost:20123',other='http://'+'f'.repeat(32)+'.localhost:20123';
 const path='/cache/files/key/output.xlsx?md5=fixture';
 expect(resultUrl(relay+path,local,relay).href).toBe(local.internalUrl+path);
 expect(()=>resultUrl(other+path,local,relay)).toThrow();
 expect(()=>resultUrl(relay+'/admin',local,relay)).toThrow();
 expect(()=>resultUrl(relay+path,local)).toThrow();
 expect(()=>resultUrl(relay+path,config,relay)).toThrow();
});
