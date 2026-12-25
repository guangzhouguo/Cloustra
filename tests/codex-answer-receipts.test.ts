import {it,expect,afterEach} from 'vitest';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {RemoteReceipts} from '../src/server/remote/receipts';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {createCodexControlHandlers} from '../src/server/remote/codex';
import type {CodexControlsPort} from '../src/server/codex-control-routes';
const cleanups:Array<()=>void>=[];afterEach(()=>{for(const cleanup of cleanups.splice(0).reverse())cleanup();});
const principal={computerId:'fixture-computer',sessionId:'fixture-paired',origin:'https://fixture.invalid',preview:false};
function fixture(){const root=mkdtempSync(join(tmpdir(),'answer-receipts-')),filename=join(root,'receipts.sqlite');cleanups.push(()=>rmSync(root,{recursive:true,force:true}));const receipts=new RemoteReceipts(filename);cleanups.push(()=>receipts.close());return {receipts,filename};}
it.each(['resolved','pending'] as const)('recovers the original %s native answer acknowledgement after response loss and restart without saving answers or sending again',async status=>{
 const {receipts,filename}=fixture(),threadId=randomUUID(),requestId=randomUUID(),nativeId='async:'+'a'.repeat(64);let sends=0;
 const input={operation:'codex.answer',params:{id:threadId},query:{},requestId,body:{requestId:nativeId,answers:{question:['private fixture answer']}}};
 const result={kind:'json' as const,status:200,body:{threadId,requestId:nativeId,status}};
 expect(await receipts.execute(principal,input,()=>{sends++;return result;})).toEqual(result);receipts.close();
 const reopened=new RemoteReceipts(filename);cleanups.push(()=>reopened.close());
 expect(await reopened.lookup(principal,requestId)).toEqual(result);
 expect(await reopened.lookup({...principal,sessionId:'other-pairing'},requestId)).toMatchObject({status:404});
 expect(await reopened.execute(principal,input,()=>{sends++;throw Error('must not resend');})).toEqual(result);expect(sends).toBe(1);
 expect(readFileSync(filename).includes(Buffer.from('private fixture answer'))).toBe(false);
});
it('returns a known expired-question rejection while leaving a genuinely unknown delivery fenced',async()=>{
 const {receipts}=fixture(),threadId=randomUUID();let unknown=false;
 const controls={answer:async()=>{throw Object.assign(Error(unknown?'delivery confirmation lost':'question already closed'),{status:unknown?503:409});}} as unknown as CodexControlsPort;
 const execute=createRemoteDispatcher(createCodexControlHandlers(controls),receipts);
 const input=()=>({operation:'codex.answer',params:{id:threadId},query:{},requestId:randomUUID(),body:{requestId:'native-fixture',decision:'once'}});
 expect(await execute(input(),{accessMode:'public',principal,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}})).toMatchObject({status:409,body:{error:'question already closed'}});
 unknown=true;const pending=input();expect(await execute(pending,{accessMode:'public',principal,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}})).toMatchObject({status:409,body:{reconcileRequired:true}});
 expect(await receipts.lookup(principal,pending.requestId)).toMatchObject({status:409,body:{reconcileRequired:true}});
});
