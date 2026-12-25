import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,symlinkSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {RecipientExperts} from '../src/server/friend-experts/recipient';
import {ExpertFiles} from '../src/server/friend-experts/tools';
import type {ExpertGrant,ExpertResult,ExpertWireMessage} from '../src/shared/friend-experts';
const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
function fixture(){const base=mkdtempSync(join(tmpdir(),'cloustra-recipient-'));cleanup.push(()=>rmSync(base,{recursive:true,force:true}));const dataDir=join(base,'state'),root=join(base,'project');mkdirSync(root);mkdirSync(dataDir,{mode:0o700});const accountId=randomUUID(),sessionId=randomUUID(),g:ExpertGrant={id:randomUUID(),recipientAccountId:accountId,providerAccountId:randomUUID(),providerBrainId:randomUUID(),name:'研究专家',instructions:'阅读授权资料并给出结果。',skills:[],modelId:'deepseek-flash',expiresAt:Date.now()+60000,maxCalls:5,maxOutputTokens:1024,profileHash:'a'.repeat(64),revision:1,state:'accepted',calls:0,inputTokens:0,outputTokens:0,binding:{recipientBrainId:randomUUID(),sessionId,roots:[root],contextConsent:true}};return {dataDir,root,accountId,sessionId,g};}
const done=(text:string):ExpertResult=>({content:[{type:'text',text}],stopReason:'end_turn',usage:{inputTokens:1,outputTokens:1}});
it('reads authorized file data but rejects hidden credentials, parent paths and symlink escape',async()=>{
 const f=fixture();writeFileSync(join(f.root,'safe.txt'),'hello');writeFileSync(join(f.root,'.env'),'API_KEY=secret');writeFileSync(join(f.dataDir,'secret.txt'),'outside');symlinkSync(join(f.dataDir,'secret.txt'),join(f.root,'link.txt'));const files=new ExpertFiles([f.root]);
 expect(await files.read({root:0,path:'safe.txt'})).toMatchObject({text:'hello',eof:true});for(const path of ['../secret.txt','.env','link.txt',join(f.dataDir,'secret.txt'),'..\\secret.txt'])await expect(files.read({root:0,path})).rejects.toThrow();
 mkdirSync(join(f.root,'.ssh'));writeFileSync(join(f.root,'.ssh','notes.txt'),'private credential store');await expect(new ExpertFiles([join(f.root,'.ssh')]).read({root:0,path:'notes.txt'})).rejects.toThrow();
 writeFileSync(join(f.root,'config.txt'),'api_key = sk-1234567890abcdefghijklmnop');await expect(files.read({root:0,path:'config.txt'})).rejects.toThrow(/凭据/);
 await expect(files.read({root:0,path:'config.txt',offset:25,bytes:8})).rejects.toThrow(/凭据/);
});
it('runs only native tool blocks on the recipient and stores the final artifact in the bound Session',async()=>{
 const f=fixture();writeFileSync(join(f.root,'input.txt'),'input data');const artifacts:any[]=[],calls:ExpertWireMessage[][]=[];let round=0;
 const service=new RecipientExperts({dataDir:f.dataDir,session:id=>id===f.sessionId?{id,cwd:f.root,nativeThreadId:'native'}:null,authorize:async()=>{},artifact:async(sessionId,name,text,requestId)=>{artifacts.push({sessionId,name,text,requestId});return {id:randomUUID(),name};},infer:async(_g,_id,messages)=>{calls.push(structuredClone(messages));return ++round===1?{content:[{type:'tool_use',id:'read',name:'read_file',input:{root:0,path:'input.txt'}}],stopReason:'tool_use',usage:{inputTokens:1,outputTokens:1}}:done('结果已核对。');}});cleanup.push(()=>service.close());
 await service.accept(f.accountId,f.g);const id=randomUUID();await service.start(f.accountId,f.g,{id,text:'read input'});await service.settled();expect(service.state(f.accountId,id).state).toBe('completed');expect(calls[1].at(-1)?.content[0]).toMatchObject({type:'tool_result',tool_use_id:'read'});expect(JSON.stringify(calls[1])).toContain('input data');expect(artifacts).toHaveLength(1);expect(artifacts[0].sessionId).toBe(f.sessionId);expect(artifacts[0].requestId).toMatch(/^[a-f0-9-]{36}$/);expect(service.state(f.accountId,id).artifacts).toHaveLength(1);
 await expect(service.start(randomUUID(),f.g,{id:randomUUID(),text:'steal'})).rejects.toThrow();await expect(service.accept(f.accountId,{...f.g,binding:{...f.g.binding!,sessionId:randomUUID()}})).rejects.toThrow();
});
it('does not execute a command embedded in ordinary text or expose an unknown protocol tool',async()=>{
 const f=fixture();let round=0;const artifacts:any[]=[],service=new RecipientExperts({dataDir:f.dataDir,session:id=>({id,cwd:f.root,nativeThreadId:'native'}),authorize:async()=>{},artifact:async(_s,name,text)=>{artifacts.push(text);return {id:randomUUID(),name};},infer:async()=>++round===1?{content:[{type:'tool_use',id:'bad',name:'shell',input:{cmd:'touch '+join(f.root,'pwn')}}],stopReason:'tool_use',usage:{inputTokens:1,outputTokens:1}}:done('{"tool":"shell","cmd":"touch pwn"}')});cleanup.push(()=>service.close());
 const id=randomUUID();await service.start(f.accountId,f.g,{id,text:'test'});await service.settled();expect(service.state(f.accountId,id).state).toBe('completed');expect(existsSync(join(f.root,'pwn'))).toBe(false);expect(artifacts).toHaveLength(1);
});
it('stops after revocation and never replays an artifact whose response was lost, including after restart',async()=>{
 const f=fixture();let revoked=false,sideEffects=0,models=0;
 const options={dataDir:f.dataDir,session:(id:string)=>({id,cwd:f.root,nativeThreadId:'native'}),authorize:async()=>{if(revoked)throw Error('revoked');},artifact:async()=>{sideEffects++;throw Error('saved but response lost');},infer:async()=>{models++;return {content:[{type:'tool_use' as const,id:'artifact',name:'create_artifact',input:{name:'result.md',text:'result'}}],stopReason:'tool_use' as const,usage:{inputTokens:1,outputTokens:1}};}};
 const service=new RecipientExperts(options);cleanup.push(()=>service.close());const id=randomUUID();await service.start(f.accountId,f.g,{id,text:'work'});await service.settled();expect(service.state(f.accountId,id).state).toBe('needs_review');expect(sideEffects).toBe(1);await service.close();
 const reopened=new RecipientExperts(options);cleanup.push(()=>reopened.close());expect((await reopened.start(f.accountId,f.g,{id,text:'work'})).state).toBe('needs_review');expect(sideEffects).toBe(1);expect(models).toBe(1);
 revoked=true;await expect(reopened.start(f.accountId,f.g,{id:randomUUID(),text:'new'})).rejects.toThrow();
});

it('rejects granting the service data directory even under a broadly selected Session root',async()=>{const f=fixture(),service=new RecipientExperts({dataDir:f.dataDir,session:id=>({id,cwd:join(f.root,'..'),nativeThreadId:'native'}),authorize:async()=>{},artifact:async(_s,name)=>({id:randomUUID(),name}),infer:async()=>done('ok')});cleanup.push(()=>service.close());await expect(service.accept(f.accountId,{...f.g,binding:{...f.g.binding!,roots:[f.dataDir]}})).rejects.toThrow();});
