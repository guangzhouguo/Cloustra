import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {ManagedDeliveryService} from '../src/server/managed-delivery.js';
import {CodexDeliveryStore} from '../src/server/codex-delivery.js';
import {canRetryCodexDelivery} from '../src/shared/codex-sync.js';

const cleanup:(()=>void)[]=[];
afterEach(()=>{while(cleanup.length)cleanup.pop()!();});
function setup(){
  const dir=mkdtempSync(join(tmpdir(),'managed-receipts-')),file=join(dir,'managed-deliveries.sqlite');
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));
  const changed=vi.fn();
  function open(){
    const service=new ManagedDeliveryService(file,changed);
    cleanup.push(()=>service.close());
    return service;
  }
  const thread=randomUUID(),input={requestId:randomUUID(),text:'Hello',model:'model-one',attachmentIds:[randomUUID(),randomUUID()]};
  return {file,changed,thread,input,open,service:open()};
}

it('coalesces concurrent submits and keeps a scoped receipt through completion and restart',async()=>{
  const {thread,input,open,service,changed}=setup();
  let finish!:(ok:boolean)=>void,allow!:()=>void;
  const finished=new Promise<boolean>(done=>finish=done),gate=new Promise<void>(done=>allow=done);
  const send=vi.fn(async()=>{await gate;return {finished};});
  const a=service.submit('zcode',thread,input,send);
  const b=service.submit('zcode',thread,input,send);
  expect(service.list(thread)[0]).toMatchObject({status:'submitting',requestId:input.requestId});
  allow();
  const accepted=await a;
  expect(await b).toEqual(accepted);
  expect(accepted).toMatchObject({model:input.model,text:input.text,attachmentIds:input.attachmentIds,turnId:input.requestId,status:'accepted'});
  expect(service.list(randomUUID(),[input.requestId])).toEqual([]);
  finish(true);
  await finished;
  expect(service.list(thread)[0]).toMatchObject({status:'completed',id:accepted.id});
  expect(changed).toHaveBeenCalledWith(thread);
  service.close();
  const after=open();
  expect(after.list(thread)[0]).toMatchObject({model:input.model,id:accepted.id});
  expect(after.historyRequests('zcode',thread,[input.requestId,randomUUID()])).toEqual(new Set([input.requestId]));
  expect(after.historyRequests('zcode',randomUUID(),[input.requestId])).toEqual(new Set());
  expect(after.historyRequests('antigravity',thread,[input.requestId])).toEqual(new Set());
  expect(await after.submit('zcode',thread,input,send)).toMatchObject({status:'completed',id:accepted.id});
  expect(send).toHaveBeenCalledTimes(1);
});

it('rejects reused ids with changed model, provider, thread, text or attachment order after restart',async()=>{
  const {thread,input,open,service}=setup(),send=vi.fn(async()=>{});
  await service.submit('zcode',thread,input,send);
  service.close();
  const again=open();
  for(const patch of [{text:' Hello '},{model:'model-two'},{model:undefined},{attachmentIds:[...input.attachmentIds].reverse()}]){
    await expect(again.submit('zcode',thread,{...input,...patch},send)).rejects.toMatchObject({status:409});
  }
  await expect(again.submit('zcode',randomUUID(),input,send)).rejects.toMatchObject({status:409});
  await expect(again.submit('another' as 'zcode',thread,input,send)).rejects.toMatchObject({status:409});
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([{status:409},{status:503,delivery:'not-sent'}])('allows an explicit same-id retry after a preflight refusal (%j)',async refusal=>{
  const {thread,input,service}=setup();
  const send=vi.fn(async()=>{}).mockRejectedValueOnce(Object.assign(new Error('refused'),refusal));
  await expect(service.submit('zcode',thread,input,send)).rejects.toMatchObject(refusal);
  const [failed]=service.list(thread);
  expect(canRetryCodexDelivery(failed)).toBe(true);
  const result=await service.submit('zcode',thread,input,send);
  expect(result).toMatchObject({id:failed.id,status:'completed',error:null});
  expect(await service.submit('zcode',thread,input,send)).toEqual(result);
  expect(send).toHaveBeenCalledTimes(2);
});

it.each(['send','finished','failure'])('does not retry an uncertain %s even when an error looks like a refusal',async stage=>{
  const {thread,input,service}=setup();
  const error=Object.assign(Error('private detail'),{status:409,delivery:'unknown'});
  const send=vi.fn(async()=>{
    if(stage==='send')throw error;
    return {finished:stage==='finished'?Promise.reject(error):Promise.resolve(false),failure:()=>{throw error;}};
  });
  await service.submit('zcode',thread,input,send);
  const receipt=await service.submit('zcode',thread,input,send);
  expect(receipt.status).toBe('delivery_unknown');
  expect(JSON.stringify(receipt)).not.toContain('private detail');
  expect(send).toHaveBeenCalledTimes(1);
});

it('includes older requested receipts only for the current thread and only once',async()=>{
  const {thread,input,service}=setup(),send=vi.fn(async()=>{});
  const other=randomUUID();
  await service.submit('zcode',randomUUID(),{...input,requestId:other},send);
  const first=await service.submit('zcode',thread,input,send);
  for(let i=0;i<50;i++)await service.submit('zcode',thread,{...input,requestId:randomUUID()},send);
  expect(service.list(thread)).toHaveLength(50);
  const items=service.list(thread,[other,input.requestId,input.requestId]);
  expect(items).toHaveLength(51);
  expect(items.at(-1)).toEqual(first);
});

it.each(['submitting','accepted','uncertain'])('never resends a %s request across a host restart',async stage=>{
  const {thread,input,service,open}=setup();
  let finish!:()=>void;
  const gate=new Promise<void>(done=>finish=done);
  const send=vi.fn(async()=>{
    if(stage==='uncertain')throw Object.assign(new Error('private detail'),{status:502});
    if(stage==='submitting')await gate;
    return {finished:gate.then(()=>true)};
  });
  const response=service.submit('zcode',thread,input,send);
  await Promise.resolve();
  if(stage!=='submitting')await response;
  service.close();
  const resumed=open();
  const receipt=await resumed.submit('zcode',thread,input,send);
  expect(receipt.status).toBe('delivery_unknown');
  expect(JSON.stringify(receipt)).not.toContain('private detail');
  finish();
  await response;
  expect(resumed.list(thread)[0].status).toBe('delivery_unknown');
  expect(send).toHaveBeenCalledTimes(1);
});

it.each([['permission-required','failed'],['failed','failed'],['interrupted','interrupted']])('does not offer a second send after an accepted %s turn',async(reason,status)=>{
  const {thread,input,service}=setup();
  const send=vi.fn(async()=>({finished:Promise.resolve(false),failure:()=>reason}));
  await service.submit('zcode',thread,input,send);
  const receipt=await service.submit('zcode',thread,input,send);
  expect(receipt.status).toBe(status);
  expect(canRetryCodexDelivery(receipt)).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});

it('preserves existing managed attachment and text limits without changing native Codex',async()=>{
  const {thread,input,file,service}=setup();
  const legacy={...input,text:'x'.repeat(64000),attachmentIds:Array.from({length:16},()=>randomUUID())};
  await service.submit('zcode',thread,legacy,async()=>{});
  expect(service.list(thread)[0]).toMatchObject({text:legacy.text,attachmentIds:legacy.attachmentIds});
  const send=vi.fn(async()=>{});
  for(const attachmentIds of [[...legacy.attachmentIds,randomUUID()],[input.attachmentIds[0],input.attachmentIds[0]]]){
    await expect(service.submit('zcode',thread,{...input,requestId:randomUUID(),attachmentIds},send)).rejects.toMatchObject({status:400});
  }
  expect(send).not.toHaveBeenCalled();
  const nativeFile=join(file,'..','codex-deliveries.sqlite'),native=new CodexDeliveryStore(nativeFile);
  try{
    expect(()=>native.create(thread,legacy)).toThrow();
    native.create(thread,input);
    expect(()=>new ManagedDeliveryService(nativeFile,vi.fn())).toThrow();
    expect(native.get(input.requestId)?.status).toBe('submitting');
  }finally{native.close();}
});

it('keeps only recognized preflight reasons for the matching agent when the UI reloads',async()=>{
 const {thread,input,service,open}=setup();
 const reason='ZCode 暂无可用模型。';
 const refuse=async(message:string)=>{throw Object.assign(Error(message),{status:409,delivery:'not-sent'});};
 await expect(service.submit('zcode',thread,input,()=>refuse(reason))).rejects.toThrow(reason);
 service.close();
 const after=open();
 expect(after.list(thread)[0]).toMatchObject({status:'failed',error:reason});
 await expect(after.submit('zcode',thread,input,()=>refuse('private reason'))).rejects.toThrow();
 expect(after.list(thread)[0].error).toBe('未发送，草稿已保留。');
});

it('preserves ZCode choices across restart and binds each request to its model, reasoning level and access',async()=>{
 const {thread,input,open,service}=setup(),send=vi.fn(async()=>{});
 const zcodeSettings={access:'read-only' as const,model:'provider/model',reasoningLevel:'high'};
 const turn={...input,model:undefined,zcodeSettings};
 const receipt=await service.submit('zcode',thread,turn,send);
 expect(receipt).toMatchObject({zcodeSettings});
 service.close();
 const again=open();
 expect(again.list(thread)[0]).toMatchObject({id:receipt.id,zcodeSettings});
 const reordered={model:zcodeSettings.model,reasoningLevel:'high',access:zcodeSettings.access};
 expect(await again.submit('zcode',thread,{...turn,zcodeSettings:reordered},send)).toEqual(receipt);
 for(const patch of [{access:'default' as const},{reasoningLevel:'low'},{model:'provider/other'}]){
  await expect(again.submit('zcode',thread,{...turn,zcodeSettings:{...zcodeSettings,...patch}},send)).rejects.toMatchObject({status:409});
 }
 await expect(again.submit('zcode',thread,{...turn,zcodeSettings:undefined},send)).rejects.toMatchObject({status:409});
 await expect(again.submit('antigravity',thread,{...turn,requestId:randomUUID()},send)).rejects.toThrow();
 expect(send).toHaveBeenCalledTimes(1);
});
