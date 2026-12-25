import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {MailStore} from '../src/server/mail/store';
import type {StoredMailAccount} from '../src/server/mail/types';
let home:string,store:MailStore;
const id='11111111-1111-4111-8111-111111111111';
const account=():StoredMailAccount=>({id,provider:'custom',address:'owner@example.test',label:'School',username:'owner',imap:{host:'imap.example.test',port:993,security:'tls'},smtp:{host:'smtp.example.test',port:465,security:'tls'},agentEnabled:false,authMethod:'password',credentialId:randomUUID(),revision:1,status:'ready',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
beforeEach(async()=>{home=await mkdtemp(join(tmpdir(),'mail-store-'));store=new MailStore(home);store.putAccount(account());});
afterEach(async()=>{store.close();await rm(home,{recursive:true,force:true});});
it('keeps mailbox identities and draft revisions isolated',()=>{
 const draft=store.saveDraft({accountId:id,to:'reader@example.test',subject:'hello',text:'first'});
 expect(store.saveDraft({...draft,text:'second'}).revision).toBe(2);
 expect(()=>store.saveDraft({...draft,text:'stale'})).toThrow(/变化/);
 const other=account();other.id=randomUUID();other.address='other@example.test';store.putAccount(other);
 expect(()=>store.saveDraft({...draft,accountId:other.id,revision:2})).toThrow(/所属/);
 expect(store.drafts(other.id).items).toEqual([]);
});
it('reserves a send once, rejects changed retries and retains uncertain receipts across restart',()=>{
 const draft=store.saveDraft({accountId:id,to:'reader@example.test',subject:'hello',text:'body'}),requestId=randomUUID();
 const receipt={requestId,draftId:draft.id,accountId:id,status:'sending' as const,messageId:'<fixed@example.test>',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 expect(store.reserveSend(receipt,'fingerprint',draft,1).created).toBe(true);
 expect(store.reserveSend(receipt,'fingerprint',draft,1).created).toBe(false);
 expect(()=>store.reserveSend(receipt,'different',draft,1)).toThrow(/请求/);
 store.close();store=new MailStore(home);
 expect(store.send(requestId)?.status).toBe('uncertain');
 expect(store.reserveSend(receipt,'fingerprint',draft,1).created).toBe(false);
});
it('checks the current draft and account before reserving a network side effect',()=>{
 const draft=store.saveDraft({accountId:id,to:'a@example.test',subject:'x',text:'x'});
 store.saveDraft({...draft,text:'new'});
 const receipt={requestId:randomUUID(),draftId:draft.id,accountId:id,status:'sending' as const,messageId:'<one@example.test>',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 expect(()=>store.reserveSend(receipt,'one',draft,1)).toThrow(/变化/);
 expect(store.send(receipt.requestId)).toBeNull();
});
it('blocks reads and saves during account removal and cleans only local state',()=>{
 const draft=store.saveDraft({accountId:id,to:'a@example.test',subject:'x',text:'x'});store.putCache(id,'inbox',{items:['cached']});
 store.markRemoving(id);
 expect(()=>store.assertAccount(id)).toThrow(/移除/);
 expect(()=>store.saveDraft({...draft,text:'new'})).toThrow(/移除/);
 store.removeAccount(id);expect(store.account(id)).toBeNull();expect(store.cache(id,'inbox')).toBeUndefined();
});
