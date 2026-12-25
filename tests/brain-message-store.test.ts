import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync,chmodSync,symlinkSync,mkdirSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {BrainMessageStore} from '../src/server/brain-messages/store';
import {sealBrainMessage} from '../src/shared/brain-message-crypto';
const cleanup:Array<()=>void>=[];afterEach(()=>{for(const f of cleanup.splice(0).reverse())f();});
function fixture():{dataDir:string;accountId:string;brainId:string}{const dataDir=mkdtempSync(join(tmpdir(),'cloustra-brain-msg-'));cleanup.push(()=>rmSync(dataDir,{recursive:true,force:true}));const accountId=randomUUID(),brainId=randomUUID();return {dataDir,accountId,brainId};}
function metadata(m:{text:string;seq:number;id:string;authorId:string;threadId:string;createdAt:number}){const {text,...rest}=m;return rest;}
function store(f:ReturnType<typeof fixture>){const s=new BrainMessageStore(f);cleanup.push(()=>s.close());return s;}
it('persists a private key and exactly one durable message across lost confirmations and restarts',async()=>{
 const f=fixture(),s=store(f),key=await s.key(),message={seq:1,id:randomUUID(),authorId:randomUUID(),threadId:randomUUID(),text:'durable',createdAt:123};
 const envelope=await sealBrainMessage(message,key,'epoch');
 const delivery={message:metadata(message),envelope};
 expect(await s.receive(delivery)).toEqual({seq:1,id:message.id,authorId:message.authorId,saved:true});
 expect(await s.receive(delivery)).toMatchObject({saved:true});
 expect(s.history(message.threadId).messages).toEqual([message]);
 const changed=await sealBrainMessage({...message,text:'different'},key,'epoch');
 await expect(s.receive({message:metadata(message),envelope:changed})).rejects.toThrow();
 s.read(message.threadId,1);s.read(message.threadId,0);expect(s.read(message.threadId,0)).toEqual({readSeq:1});
 s.close();const reopened=store(f);expect(await reopened.key()).toEqual(key);expect(reopened.history(message.threadId).messages).toEqual([message]);
 const other=store({...f,accountId:randomUUID()});expect(other.history(message.threadId).messages).toEqual([]);
 expect(statSync(join(f.dataDir,'account-messages',f.accountId,'messages.sqlite')).mode&0o077).toBe(0);
});
it('rejects recipient or brain substitution, path escape and unsafe private directories',async()=>{
 const f=fixture(),s=store(f),key=await s.key(),message={seq:1,id:randomUUID(),authorId:randomUUID(),threadId:randomUUID(),text:'private',createdAt:1};
 const other=store({...f,accountId:randomUUID()}),envelope=await sealBrainMessage(message,key,'epoch');
 await expect(other.receive({message:metadata(message),envelope})).rejects.toThrow();
 expect(()=>store({...f,brainId:randomUUID()})).toThrow();expect(()=>store({...f,accountId:'../../escape'})).toThrow();
 const g=fixture();mkdirSync(join(g.dataDir,'account-messages'),{mode:0o700});symlinkSync(f.dataDir,join(g.dataDir,'account-messages',g.accountId));expect(()=>store(g)).toThrow();
 const h=fixture();mkdirSync(join(h.dataDir,'account-messages'),{mode:0o755});expect(()=>store(h)).toThrow();
 chmodSync(join(f.dataDir,'account-messages',f.accountId,'messages.sqlite'),0o644);expect(()=>store(f)).toThrow();
});
it('imports verified history without losing order, and filters at group membership boundaries',()=>{
 const f=fixture(),s=store(f),threadId=randomUUID(),authorId=f.accountId;const rows=[1,2,3].map(seq=>({seq,id:randomUUID(),authorId,threadId,text:'m'+seq,createdAt:seq}));
 s.importHistory(rows);s.importHistory(rows);expect(s.verify(rows)).toMatchObject({count:3,matched:true});
 expect(s.history(threadId,{joinedSeq:2,limit:1})).toEqual({messages:[rows[2]],hasMore:true});
 expect(s.history(threadId,{joinedSeq:2,before:3}).messages).toEqual([rows[1]]);
 expect(()=>s.importHistory([{...rows[0],text:'changed'}])).toThrow();
 expect(s.summaries([{threadId,joinedSeq:2,readSeq:2}])[0]).toMatchObject({lastMessage:rows[2],unread:0});
});
