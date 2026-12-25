import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {afterEach,expect,it} from 'vitest';
import {RemoteReceipts} from '../src/server/remote/receipts.js';
import {parseReceiptReference} from '../src/server/remote/receipt-results.js';
import type {RemoteCall} from '../src/shared/remote/contracts.js';

const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
const principal={computerId:'model-receipt-fixture',sessionId:'paired-fixture',origin:'https://fixture.example',preview:false};

it.each(['deepseek-flash','custom-flash-2026','deepseek-v4-flash','deepseek-v4-pro'])('recovers the exact %s acknowledgement after restart without replaying settings',async model=>{
 const root=mkdtempSync(join(tmpdir(),'model-receipt-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const file=join(root,'receipts.sqlite'),first=new RemoteReceipts(file);cleanup.push(()=>first.close());
 const call:RemoteCall={operation:'core.settings',params:{},query:{},body:{model},requestId:randomUUID()};
 let writes=0;const expected={kind:'json' as const,status:200,body:{model}};
 expect(await first.execute(principal,call,()=>{writes++;return expected;})).toEqual(expected);
 first.close();const reopened=new RemoteReceipts(file);cleanup.push(()=>reopened.close());
 expect(await reopened.lookup(principal,call.requestId!)).toEqual(expected);
 expect(await reopened.execute(principal,call,()=>{writes++;throw Error('must not replay');})).toEqual(expected);
 expect(writes).toBe(1);
});

it('rejects invalid model locators and nested configuration payloads',()=>{
 const reference={version:1,operation:'core.settings',status:200,digest:'a'.repeat(64)};
 for(const model of ['', 'invalid\nmodel','x'.repeat(201)])expect(parseReceiptReference({...reference,locator:{kind:'model',model}}).success).toBe(false);
 expect(parseReceiptReference({...reference,locator:{kind:'model',model:'deepseek-flash',apiKey:'synthetic-credential'}}).success).toBe(false);
});
