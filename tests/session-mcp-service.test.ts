import {afterEach,expect,it} from 'vitest';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {SessionDialogueSource} from '../src/server/session-dialogue';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store';
import {SessionMemoryHost} from '../src/server/session-memory-host';
import {nativePrompt} from '../src/server/uw-chatgpt/native-history';
import {SessionMcpService} from '../src/server/session-mcp/service';
import type {SessionDetail,SessionItem} from '../src/shared/types';

const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
const item=(id:string,text:string,fields:Partial<SessionItem>={}):SessionItem=>({id,turnId:'turn',role:'assistant',kind:'agentMessage',timestamp:null,text,...fields});
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'butler-mcp-')),workspace=new WorkspaceStore(join(dir,'workspace.sqlite')),store=new UwChatGptStore(join(dir,'uw-chatgpt.sqlite'));
 let items=[item('user','MAIN_QUESTION',{role:'user',kind:'userMessage'}),item('answer','MAIN_ANSWER'),item('tool','SECRET_TOOL_OUTPUT',{kind:'commandExecution'})];
 const perSession=new Map<string,SessionItem[]>(),unavailableSessions=new Set<string>(),partialSessions=new Set<string>(),reads:string[]=[];
 const detail=(nativeId:string):SessionDetail=>({session:{id:nativeId,provider:'codex',title:nativeId,cwd:'/project',model:null,updatedAt:'2026-10-18',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:false,interrupt:false}},items:perSession.get(nativeId)??items,coverage:partialSessions.has(nativeId)?'partial':'complete',coverageNote:'',totalItems:(perSession.get(nativeId)??items).length,observedAt:'2026-10-18',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'native',note:''}});
 const a=workspace.importSession(detail('a').session),b=workspace.importSession(detail('b').session);
 let unavailable=false;
 const source=new SessionDialogueSource({workspace,directory:join(dir,'workspace'),read:async id=>{reads.push(id);if(unavailable||unavailableSessions.has(id))throw Error('PRIVATE_ERROR');return detail(id);},readHistory:async()=>{throw Error('No pages');}});
 const service=new SessionMcpService({workspace,source,store});
 cleanup.push(async()=>{store.close();workspace.close();await rm(dir,{recursive:true,force:true});});
 const call=(name:string,args:unknown={})=>service.call(name,args) as Promise<any>;
 const read=(channel='main',extra:Record<string,unknown>={})=>call('butler_read_session',{sessionId:a.id,channel,...extra});
 return {dir,workspace,store,source,a,b,call,read,reads,partialSession:(id:string)=>partialSessions.add(id),setItems:(value:SessionItem[])=>{items=value;},setSessionItems:(id:string,value:SessionItem[])=>perSession.set(id,value),offlineSession:(id:string)=>unavailableSessions.add(id),offline:()=>{unavailable=true;}};
}

it('lists and reads host dialogue without creating a discussion or exposing tool records',async()=>{
 const f=await fixture();
 const listing=await f.call('butler_list_sessions',{limit:1});expect(listing.sessions).toHaveLength(1);expect(listing.nextOffset).toBe(1);
 expect((await f.call('butler_list_sessions',{offset:1})).sessions).toHaveLength(1);
 const page=await f.read();expect(page.messages.map((m:any)=>m.text)).toEqual(['MAIN_QUESTION','MAIN_ANSWER']);expect(page).toMatchObject({hasMore:false,reset:false,complete:true});
 expect(JSON.stringify(page)).not.toContain('SECRET_TOOL_OUTPUT');expect(JSON.stringify(listing)).not.toContain('/project');
 expect(f.store.conversation(f.a.id)).toBeNull();expect((await f.read('discussion')).messages).toEqual([]);expect(f.store.conversation(f.a.id)).toBeNull();
 f.offline();const cached=await f.read();expect(cached.complete).toBe(false);expect(cached.note).toContain('来源暂不可用');expect(JSON.stringify(cached)).not.toContain('PRIVATE_ERROR');
});

it('searches scoped source memory and reads full originals, rejecting stale or cross-channel references',async()=>{
 const f=await fixture(),text='普通背景。'.repeat(300)+'约束：禁止直接发布。\n更正：本次先完成验证。';
 f.setItems([item('user',text,{role:'user',kind:'userMessage'}),item('report','任务状态：尚未完成真机验证。')]);
 const found=await f.read('main',{query:'发布验证',maxChars:6000});
 expect(found.mode).toBe('memory');expect(found.matches.some((m:any)=>m.kind==='constraint'&&m.text.includes('禁止直接发布'))).toBe(true);
 expect(found.matches.some((m:any)=>m.kind==='correction')).toBe(true);
 const source=found.matches.find((m:any)=>m.kind==='constraint')!.source;
 let offset=0,original='';for(;;){const page=await f.read('main',{source,sourceOffset:offset,maxChars:256});original+=page.text;if(page.nextOffset===null)break;offset=page.nextOffset;}
 expect(original).toBe(text);expect(f.store.conversation(f.a.id)).toBeNull();
 await expect(f.call('butler_read_session',{sessionId:f.b.id,channel:'main',source})).rejects.toThrow(/其他会话/);
 await expect(f.read('discussion',{source})).rejects.toThrow(/通道/);
 await expect(f.read('main',{query:'发布',source})).rejects.toThrow();
 f.setItems([item('user','更正后的新内容',{role:'user',kind:'userMessage'})]);
 await expect(f.read('main',{source})).rejects.toThrow(/修改|不可用/);
 expect(JSON.stringify(await f.read('main',{query:'发布'}))).not.toContain('禁止直接发布');
});

it('recalls only indexed project rules across sessions, keeps task scope private, and rereads original evidence',async()=>{
 const f=await fixture(),rule='本项目禁止发布公网。\n本次禁止删除临时文件。';
 f.setItems([item('rules',rule,{role:'user',kind:'userMessage'})]);
 const initial=await f.read('main',{query:'约束',scope:'project'});
 expect(initial).toMatchObject({complete:false,indexedPeers:0,unindexedPeers:1});
 f.setItems([item('other','目标：检查界面。',{role:'user',kind:'userMessage'})]);
 const search=(extra:Record<string,unknown>={})=>f.call('butler_read_session',{sessionId:f.b.id,channel:'main',query:'界面',maxChars:12000,...extra});
 expect(JSON.stringify(await search())).not.toContain('禁止发布公网');
 const project=await search({scope:'project'});
 expect(project).toMatchObject({version:2,indexedPeers:1,complete:false});
 expect(JSON.stringify(project)).toContain('禁止发布公网');expect(JSON.stringify(project)).not.toContain('禁止删除临时文件');
 const found=project.matches.find((m:any)=>m.text.includes('禁止发布公网'));
 expect(found).toMatchObject({fresh:false,scope:{level:'project',projectId:f.a.projectId}});
 f.setItems([item('rules',rule,{role:'user',kind:'userMessage'})]);
 expect((await f.call('butler_read_session',{sessionId:found.source.sessionId,channel:'main',source:found.source})).text).toBe(rule);
 const c=f.workspace.importSession({...f.workspace.getSession(f.b.id)!.summary!,id:'foreign',cwd:'/different-project'});
 f.setItems([item('foreign','目标：别的项目。',{role:'user',kind:'userMessage'})]);
 const foreign=await f.call('butler_read_session',{sessionId:c.id,channel:'main',query:'发布',scope:'project'});
 expect(JSON.stringify(foreign)).not.toContain('禁止发布公网');
 f.workspace.importSession({...f.workspace.getSession(f.a.id)!.summary!,archived:true,updatedAt:'2026-11-02'});
 expect(JSON.stringify(await search({scope:'project'}))).not.toContain('禁止发布公网');
 await expect(f.read('discussion',{query:'约束',scope:'project'})).rejects.toThrow();
 await expect(f.read('main',{layer:'constraints'})).rejects.toThrow();
});

it('returns independent state, pattern and workflow layers without promoting reports to acceptance',async()=>{
 const f=await fixture();
 f.setItems([item('goal','目标：实现导出。',{role:'user',kind:'userMessage'}),
  ...[1,2,3].map(n=>item(`preference-${n}`,'偏好：完成修改后运行验证。',{role:'user',kind:'userMessage',turnId:`turn-${n}`})),
  item('experience','复盘：先检查边界能发现接口缺失。'),item('report','最新证据：单元测试通过，尚未真机验证。'),
  item('exception','这次只做分析，禁止修改源码。',{role:'user',kind:'userMessage'})]);
 const patterns=await f.read('main',{query:'偏好',layer:'patterns'});
 expect(patterns.matches).toHaveLength(1);expect(patterns.matches[0]).toMatchObject({inferred:true,supportCount:3,status:'active',verified:false});
 expect(patterns.matches[0].evidence).toHaveLength(3);
 const experience=await f.read('main',{query:'接口',layer:'experience'});
 expect(experience.matches[0]).toMatchObject({role:'assistant',verified:false,layer:'experience'});
 const constraints=await f.read('main',{query:'下一步',layer:'constraints'});
 expect(constraints.matches[0].text).toContain('禁止修改源码');
 const state=await f.read('main',{query:'当前进度',layer:'state'});
 expect(state.matches.some((m:any)=>m.stateField==='最新证据'&&m.verified===false)).toBe(true);
});

it('applies a timestamped project correction across indexed sessions in either query direction',async()=>{
 const f=await fixture(),original=item('rule','约束[发布]：本项目暂不发布公网。',{role:'user',kind:'userMessage',timestamp:'2026-11-01T00:00:00Z'});
 f.setSessionItems('a',[original]);await f.read('main',{query:'发布'});
 f.setSessionItems('b',[item('correction','更正[发布]：本项目允许发布测试站。',{role:'user',kind:'userMessage',timestamp:'2026-11-01T01:00:00Z'})]);
 const next=await f.call('butler_read_session',{sessionId:f.b.id,channel:'main',query:'发布',scope:'project',maxChars:14000});
 expect(next.matches.some((m:any)=>m.text.includes('暂不发布公网'))).toBe(false);
 expect(next.matches.find((m:any)=>m.text.includes('允许发布测试站'))?.relation.kind).toBe('replace');
 const reverse=await f.read('main',{query:'发布',scope:'project',maxChars:14000});
 expect(reverse.matches.some((m:any)=>m.text.includes('暂不发布公网'))).toBe(false);
 expect(reverse.matches.some((m:any)=>m.text.includes('允许发布测试站'))).toBe(true);
});

it('keeps superseded rules inactive when the main source is temporarily offline',async()=>{
 const f=await fixture();f.setItems([
  item('old','约束[发布]：本项目允许发布公网。',{role:'user',kind:'userMessage'}),
  item('new','更正[发布]：本项目禁止发布公网。',{role:'user',kind:'userMessage'}),
 ]);
 await f.read('main',{query:'发布'});f.offline();
 const result=await f.read('main',{query:'发布'});
 expect(result.complete).toBe(false);expect(result.matches.some((e:any)=>e.text.includes('本项目允许发布公网'))).toBe(false);
 expect(result.matches.some((e:any)=>e.text.includes('本项目禁止发布公网')&&e.fresh===false)).toBe(true);
});

it('refreshes a cached peer correction before applying it and keeps the rule when that source is deleted or offline',async()=>{
 const f=await fixture(),ban=item('ban','约束[发布]：本项目禁止发布公网。',{role:'user',kind:'userMessage',timestamp:'2026-11-02T00:00:00Z'}),
  revoke=item('revoke','撤回[发布]：本项目撤回这条限制。',{role:'user',kind:'userMessage',timestamp:'2026-11-02T00:01:00Z'});
 f.setSessionItems('a',[ban]);f.setSessionItems('b',[revoke]);await f.read('main',{query:'发布'});
 const peerQuery=()=>f.call('butler_read_session',{sessionId:f.b.id,channel:'main',query:'发布'});
 await peerQuery();f.setSessionItems('b',[]);
 const deleted=await f.read('main',{query:'发布',scope:'project'});
 expect(deleted.matches.some((e:any)=>e.text.includes('禁止发布公网'))).toBe(true);expect(f.reads.at(-1)).toBe('b');
 f.setSessionItems('b',[revoke]);await peerQuery();f.offlineSession('b');
 const offline=await f.read('main',{query:'发布',scope:'project'});
 expect(offline.unverifiedCorrectionPeers).toBe(1);expect(offline.matches.some((e:any)=>e.text.includes('禁止发布公网'))).toBe(true);
 expect(offline.matches.find((e:any)=>e.text.includes('撤回这条限制'))?.relation).toMatchObject({kind:'unresolved',reason:'source-unverified'});
});

it('bounds peer refreshes and leaves the unverified correction pending',async()=>{
 const f=await fixture();
 f.setSessionItems('a',Array.from({length:5},(_,i)=>item(`rule-${i}`,`约束[发布${i}]：本项目禁止发布站点 ${i}。`,{role:'user',kind:'userMessage',timestamp:'2026-11-02T00:00:00Z'})));
 await f.read('main',{query:'发布'});
 for(let i=0;i<5;i++){
  const id=`peer-${i}`,peer=f.workspace.importSession({...f.workspace.getSession(f.a.id)!.summary!,id});
  f.setSessionItems(id,[item('change',`撤回[发布${i}]：本项目撤回这条限制。`,{role:'user',kind:'userMessage',timestamp:'2026-11-02T00:01:00Z'})]);
  await f.call('butler_read_session',{sessionId:peer.id,channel:'main',query:'发布'});
 }
 f.reads.splice(0);
 const result=await f.read('main',{query:'发布',scope:'project',maxChars:24000});
 expect(f.reads).toHaveLength(5); // Current session plus at most four peer refreshes.
 expect(result.unverifiedCorrectionPeers).toBe(1);
 expect(result.matches.filter((e:any)=>e.source.sessionId===f.a.id&&e.status==='active')).toHaveLength(1);
});

it('saves a discussion atomically, deduplicates receipts and never writes main history',async()=>{
 const f=await fixture();await f.read();const filename=join(f.dir,'workspace','sessions',f.a.id,'main.json'),before=await readFile(filename,'utf8');
 const input={sessionId:f.a.id,requestId:'native-turn-1001',text:'UW_PRIVATE_QUESTION',reply:'UW_PRIVATE_REPLY'};
 const first=await f.call('butler_save_discussion',input),again=await f.call('butler_save_discussion',input);
 expect(first.id).toBe(again.id);expect(first).toMatchObject({source:'local-mcp',status:'completed',sessionId:f.a.id});expect(f.store.list(f.a.id)).toHaveLength(1);expect(f.store.conversation(f.a.id)?.sessionId).toBe(f.a.id);
 expect(f.store.conversation(f.b.id)).toBeNull();expect(f.store.list(f.b.id)).toEqual([]);
 await expect(f.call('butler_save_discussion',{...input,reply:'changed'})).rejects.toThrow(/编号/);
 expect(await readFile(filename,'utf8')).toBe(before);expect(JSON.stringify(await f.read())).not.toContain('UW_PRIVATE');
 expect((await f.read('discussion')).messages.map((m:any)=>m.text)).toEqual(['UW_PRIVATE_QUESTION','UW_PRIVATE_REPLY']);
 const restored=new UwChatGptStore(join(f.dir,'uw-chatgpt.sqlite'));try{expect(restored.list(f.a.id)[0].id).toBe(first.id);}finally{restored.close();}
});

it('does not interleave external writes with an active API reply and keeps request namespaces separate',async()=>{
 const f=await fixture(),requestId=randomUUID(),active=f.store.create(f.a.id,{requestId,text:'API_QUESTION'},'test');
 await expect(f.call('butler_save_discussion',{sessionId:f.a.id,requestId,text:'external',reply:'external'})).rejects.toThrow(/回复/);
 expect(f.store.conversation(f.a.id)).toBeNull();expect(f.store.list(f.a.id)).toHaveLength(1);
 f.store.update(f.a.id,active.id,{status:'completed',reply:'API_REPLY'});
 await f.call('butler_save_discussion',{sessionId:f.a.id,requestId,text:'external',reply:'external'});
 expect(f.store.list(f.a.id)).toHaveLength(2);expect(f.store.find(f.a.id,requestId)?.text).toBe('API_QUESTION');
});

it('continues only appended messages, resets after edits and rejects cross-session/channel cursors',async()=>{
 const f=await fixture(),first=await f.read();expect((await f.read('main',{cursor:first.cursor})).messages).toEqual([]);
 f.setItems([item('user','MAIN_QUESTION',{role:'user',kind:'userMessage'}),item('answer','MAIN_ANSWER'),item('new','NEW_ONLY')]);
 const delta=await f.read('main',{cursor:first.cursor});expect(delta.reset).toBe(false);expect(delta.messages.map((m:any)=>m.text)).toEqual(['NEW_ONLY']);
 f.setItems([item('user','EDITED',{role:'user',kind:'userMessage'}),item('answer','MAIN_ANSWER'),item('new','NEW_ONLY')]);
 const reset=await f.read('main',{cursor:delta.cursor});expect(reset.reset).toBe(true);expect(reset.messages[0].text).toBe('EDITED');
 await expect(f.call('butler_read_session',{sessionId:f.b.id,channel:'main',cursor:first.cursor})).rejects.toThrow(/游标/);
 await expect(f.read('discussion',{cursor:first.cursor})).rejects.toThrow(/游标/);
});

it('paginates long messages without losing Unicode text or generating unbounded responses',async()=>{
 const f=await fixture(),text='🐱长记录'.repeat(13000);f.setItems([item('long',text)]);
 let cursor:string|undefined,joined='',pages=0;
 do{const page=await f.read('main',{cursor,maxChars:1001});expect(page.messages.length).toBeLessThanOrEqual(200);expect(page.messages.reduce((n:number,m:any)=>n+m.text.length,0)).toBeLessThanOrEqual(1001);joined+=page.messages.map((m:any)=>m.text).join('');cursor=page.cursor;pages++;if(!page.hasMore)break;expect(pages).toBeLessThan(100);}while(true);
 expect(joined).toBe(text);expect(pages).toBeGreaterThan(1);expect((await f.read('main',{cursor})).messages).toEqual([]);
});

it('rejects malformed inputs, missing or archived Sessions and changed bindings',async()=>{
 const f=await fixture();for(const args of [{sessionId:'../private',channel:'main'},{sessionId:f.a.id,channel:'main',maxChars:24001},{sessionId:f.a.id,channel:'main',cursor:'not-json'},{sessionId:f.a.id,channel:'main',file:'/private'}])await expect(f.call('butler_read_session',args)).rejects.toThrow();
 await expect(f.call('arbitrary_tool',{file:'/private'})).rejects.toThrow(/工具/);
 await expect(f.call('butler_save_discussion',{sessionId:randomUUID(),requestId:'r',text:'x',reply:'y'})).rejects.toThrow(/会话/);
 const first=await f.read();f.workspace.importSession({...f.workspace.getSession(f.a.id)!.summary!,archived:true,updatedAt:'2026-10-19'});
 await expect(f.read()).rejects.toThrow(/归档/);await expect(f.call('butler_save_discussion',{sessionId:f.a.id,requestId:'r',text:'x',reply:'y'})).rejects.toThrow(/归档/);
 // A cursor must not be usable with another binding, even if the rendered rows match.
 const decoded=JSON.parse(Buffer.from(first.cursor,'base64url').toString());decoded.binding='different';
 f.workspace.importSession({...f.workspace.getSession(f.a.id)!.summary!,archived:false,updatedAt:'2026-10-20'});
 expect((await f.read('main',{cursor:Buffer.from(JSON.stringify(decoded)).toString('base64url')})).reset).toBe(true);
});

it('drains history beyond the native sync window and refreshes append/edit changes without reset loops',async()=>{
 const f=await fixture();let head=33,edited=false;
 const row=(n:number)=>item(String(n),`${n===0&&edited?'EDITED':n}:${'x'.repeat(280)}`);
 const source=new SessionDialogueSource({workspace:f.workspace,directory:join(f.dir,'large'),
  read:async()=>({session:f.workspace.getSession(f.a.id)!.summary!,items:[row(head)],coverage:'partial',coverageNote:'',totalItems:head+1,observedAt:'2026-10-18',historyPage:{before:String(head),hasMore:true},usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'native',note:''}}),
  readHistory:async(_id,before)=>{const n=Number(before)-1;return {threadId:'a',items:[row(n)],nextCursor:n>0?String(n):null,hasMore:n>0,observedAt:'2026-10-18'};},
 });
 const service=new SessionMcpService({workspace:f.workspace,source,store:f.store});
 let cursor:string|undefined,combined='',resets=0,complete=false;
 const next=async()=>{const p=await service.call('butler_read_session',{sessionId:f.a.id,channel:'main',maxChars:256,cursor}) as any;cursor=p.cursor;return p;};
 for(let i=0;i<100;i++){
  const p=await next();if(p.reset){resets++;combined='';}expect(resets).toBeLessThanOrEqual(1);combined+=p.messages.map((m:any)=>m.text).join('');
  if(!p.hasMore&&p.complete){complete=true;break;}
 }
 expect(complete).toBe(true);expect(resets).toBeLessThanOrEqual(1);expect(combined).toBe(Array.from({length:34},(_,n)=>row(n).text).join(''));
 head=34;let appended='';for(let i=0;i<5;i++){const p=await next();expect(p.reset).toBe(false);appended+=p.messages.map((m:any)=>m.text).join('');if(!p.hasMore&&p.complete)break;}
 expect(appended).toBe(row(34).text);
 edited=true;let changed:any;for(let i=0;i<3;i++){const p=await next();if(p.reset){changed=p;break;}}
 expect(changed?.messages[0].text).toContain('EDITED:');
},30000);


it('merges original project evidence before computing status in either query direction',async()=>{
 const f=await fixture(),rule=(id:string,text:string,minute:number)=>item(id,text,{role:'user',kind:'userMessage',turnId:'t-'+id,timestamp:'2026-11-02T00:0'+minute+':00Z'});
 const original=rule('original','约束[发布]：本项目禁止发布公网。',0),supplement=rule('supplement','补充[发布]：本项目必须保留备份。',1),correction=rule('correction','更正[发布]：本项目允许发布测试站。',2);
 f.setSessionItems('a',[original,supplement,correction]);
 const combined=await f.read('main',{query:'发布备份',maxChars:24000});
 const texts=(result:any)=>result.matches.filter((e:any)=>e.layer==='constraints').map((e:any)=>e.text).sort();
 f.setSessionItems('a',[original,correction]);f.setSessionItems('b',[supplement]);
 await f.call('butler_read_session',{sessionId:f.b.id,channel:'main',query:'备份'});
 expect(texts(await f.read('main',{query:'发布备份',scope:'project',maxChars:24000}))).toEqual(texts(combined));
 expect(texts(await f.call('butler_read_session',{sessionId:f.b.id,channel:'main',query:'发布备份',scope:'project',maxChars:24000}))).toEqual(texts(combined));
});

it('reconciles a new partial-window correction with persisted older evidence',async()=>{
 const f=await fixture(),fields={role:'user' as const,kind:'userMessage' as const};
 f.setSessionItems('a',[item('old','约束[发布]：本项目允许发布公网。',{...fields,timestamp:'2026-11-02T00:00:00Z'})]);
 await f.read('main',{query:'发布'});
 f.partialSession('a');f.setSessionItems('a',[item('new','更正[发布]：本项目禁止发布公网。',{...fields,timestamp:'2026-11-02T00:01:00Z'})]);
 const result=await f.read('main',{query:'发布',maxChars:14000});
 expect(result.complete).toBe(false);expect(result.matches.some((e:any)=>e.text.includes('允许发布公网'))).toBe(false);
 expect(result.matches.find((e:any)=>e.text.includes('禁止发布公网'))?.relation.kind).toBe('replace');
});

it('deduplicates original events while preserving readback and stale-peer boundaries',async()=>{
 const f=await fixture(),fields={role:'user' as const,kind:'userMessage' as const};
 const ban=item('ban','约束[发布]：本项目禁止发布公网。',{...fields,timestamp:'2026-11-02T00:00:00Z'});
 const revoke=item('revoke','撤回[发布]：本项目撤回这条限制。',{...fields,timestamp:'2026-11-02T00:01:00Z'});
 f.setSessionItems('a',[ban]);f.setSessionItems('b',[ban,revoke]);
 await f.call('butler_read_session',{sessionId:f.b.id,channel:'main',query:'发布'});
 const live=await f.read('main',{query:'发布',scope:'project',includeInactive:true,maxChars:24000});
 const target=live.matches.find((e:any)=>e.text===ban.text);
 expect(target).toMatchObject({status:'withdrawn'});expect(target.evidence).toHaveLength(2);
 for(const source of target.evidence)expect((await f.call('butler_read_session',{sessionId:source.sessionId,channel:'main',source})).text).toBe(ban.text);
 f.offlineSession('b');
 const stale=await f.read('main',{query:'发布',scope:'project',maxChars:24000});
 expect(stale.matches.find((e:any)=>e.text===ban.text)?.status).toBe('active');
 expect(stale.matches.find((e:any)=>e.text===revoke.text)?.relation).toMatchObject({kind:'unresolved',reason:'source-unverified'});
});

it('recalls project list scope through the host and keeps explicit task exceptions local',async()=>{
 const f=await fixture();f.setSessionItems('a',[item('list','本项目的约束如下：\n禁止发布公网。\n必须保留备份。\n这次必须只分析。',{role:'user',kind:'userMessage'})]);
 await f.read('main',{query:'约束'});f.setSessionItems('b',[]);
 const result=await f.call('butler_read_session',{sessionId:f.b.id,channel:'main',query:'界面',scope:'project',layer:'constraints',maxChars:16000});
 expect(result.matches).toHaveLength(2);expect(result.matches.every((e:any)=>e.scope.level==='project')).toBe(true);
 expect(result.matches.some((e:any)=>e.text.includes('只分析'))).toBe(false);
});

it('exposes empty project coverage and propagates it to the native prompt partial flag',async()=>{
 const f=await fixture();f.setItems([]);
 const main=await f.source.sync(f.a.id),host=new SessionMemoryHost({workspace:f.workspace,source:f.source,store:f.store.sourcedMemory});
 const renderer=await host.context(main,'项目有什么限制？');
 const result=nativePrompt(main,[],'synthetic','项目有什么限制？',null,undefined,'sourced-v1',renderer);
 expect(result.prompt).toContain('"unindexedPeers":1');expect(result.prompt).toContain('"matches":[]');
 expect(result.partial).toBe(true);expect(result.memoryBytes).toBeLessThanOrEqual(7000);
 expect(nativePrompt(main,[],'baseline','项目有什么限制？',null,undefined,'baseline',renderer).partial).toBe(false);
});

it('keeps cached project prohibitions when a source row is present but unreadable',async()=>{
 const f=await fixture(),ban=item('ban','本项目禁止发布公网。',{role:'user',kind:'userMessage'});
 f.setSessionItems('a',[ban]);await f.read('main',{query:'发布'});
 f.setSessionItems('a',[{...ban,text:'内容暂不可读',readWarning:'unreadable'}]);
 const current=await f.read('main',{query:'发布'});
 expect(current.complete).toBe(false);expect(current.matches[0]).toMatchObject({text:ban.text,fresh:false});
 f.setSessionItems('b',[]);
 const peer=await f.call('butler_read_session',{sessionId:f.b.id,channel:'main',query:'发布',scope:'project'});
 expect(peer.matches.some((e:any)=>e.text===ban.text&&e.fresh===false)).toBe(true);
 await expect(f.call('butler_read_session',{sessionId:f.a.id,channel:'main',source:current.matches[0].source})).rejects.toThrow(/修改|不可用/);
});
