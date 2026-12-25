import {expect,it,vi} from 'vitest';import {randomUUID} from 'node:crypto';import {deliverCloudMessage,startCloudInboxConnector} from '../src/server/cloud-inbox-connector';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';import {join} from 'node:path';import {tmpdir} from 'node:os';
const msg=()=>({requestId:randomUUID(),deviceId:randomUUID(),threadId:randomUUID(),text:'offline request',lease:randomUUID()});
it('checks persisted receipts before sending and does not replay unknown or failed sends',async()=>{for(const status of ['queued','delivery_unknown','failed']){let sends=0;const result=await deliverCloudMessage(msg(),{validDevice:()=>true,canSend:async()=>true,receipt:()=>({status,text:'offline request'}),send:async()=>{sends++;return{status:'accepted',text:'offline request'};}});expect(sends).toBe(0);expect(result.status).toBe(status==='queued'?'delivered':status==='failed'?'failed':'needs_review');}});
it('sends exactly the original identity and leaves unavailable or revoked messages unexecuted',async()=>{const message=msg();let sends=0;const options={validDevice:()=>true,canSend:async()=>true,receipt:()=>null,send:async(threadId:string,input:{requestId:string;text:string})=>{expect(threadId).toBe(message.threadId);expect(input.requestId).toBe(message.requestId);sends++;return{status:'queued',text:input.text};}};expect((await deliverCloudMessage(message,{...options,validDevice:()=>false})).status).toBe('failed');expect((await deliverCloudMessage(message,{...options,canSend:async()=>false})).status).toBe('waiting');expect(sends).toBe(0);expect((await deliverCloudMessage(message,options)).status).toBe('delivered');expect(sends).toBe(1);});
it('halts ambiguous failures and request identity conflicts for review',async()=>{const options={validDevice:()=>true,canSend:async()=>true,receipt:()=>null,send:async()=>{throw Error('receipt lost');}};expect((await deliverCloudMessage(msg(),options)).status).toBe('needs_review');expect((await deliverCloudMessage(msg(),{...options,receipt:()=>({status:'queued',text:'different'})})).status).toBe('needs_review');});

it('holds a wakeable claim, drains the next message immediately and aborts the wait on shutdown',async()=>{
 vi.useFakeTimers();const dir=mkdtempSync(join(tmpdir(),'cloud-connector-wake-'));let stop=()=>{};
 try{
  writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin:'https://butler.example',secret:'s'.repeat(43)}),{mode:0o600});
  const message=msg();let claims=0;let waitingSignal:AbortSignal|undefined;const requests:{path:string;body:any}[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
   const path=url.split('/').at(-1)!,body=JSON.parse(String(init.body));requests.push({path,body});
   if(path==='claim'&&++claims>1){waitingSignal=init.signal!;return new Promise((_resolve,reject)=>init.signal!.addEventListener('abort',()=>reject(Error('stopped')),{once:true}));}
   return new Response(JSON.stringify(path==='sync'?{revoked:[]}:path==='claim'?{message}:{}),{status:200});
  }));
  const send=vi.fn(async()=>({status:'queued',text:message.text}));
  stop=startCloudInboxConnector({dataDir:dir,origin:'https://butler.example',devices:()=>[],threads:async()=>[],revoke:()=>{},validDevice:()=>true,canSend:async()=>true,receipt:()=>null,send});
  await vi.advanceTimersByTimeAsync(1);
  expect(claims).toBe(2);expect(send).toHaveBeenCalledTimes(1);
  expect(requests.filter(r=>r.path==='claim').every(r=>r.body.waitMs===8000)).toBe(true);
  stop();expect(waitingSignal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(10000);expect(claims).toBe(2);
 }finally{stop();vi.unstubAllGlobals();vi.useRealTimers();rmSync(dir,{recursive:true,force:true});}
});
