import {afterEach,expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {UwChatGptStore} from '../src/server/uw-chatgpt/store';
import {SessionDialogueSource} from '../src/server/session-dialogue';
import {SessionMcpService} from '../src/server/session-mcp/service';
import {SessionMemoryHost} from '../src/server/session-memory-host';
import {nativePrompt} from '../src/server/uw-chatgpt/native-history';
import {buildLayeredEvidence,type LayeredEntry,type LayeredMemory} from '../src/server/session-memory-layers';
import type {SessionDetail,SessionItem} from '../src/shared/types';
const item=(id:string,text:string,minute:number|null=0,extra:Partial<SessionItem>={}):SessionItem=>({id,text,role:'user',kind:'userMessage',turnId:'turn-'+id,timestamp:minute===null?null:'2026-11-02T00:'+String(minute).padStart(2,'0')+':00Z',...extra});
const close:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const fn of close.splice(0).reverse())await fn();});
type Recall={matches:LayeredEntry[];complete:boolean;unverifiedCorrectionPeers:number};
const has=(result:Recall,text:string)=>result.matches.some(e=>e.text.trim()===text&&e.status==='active');
async function fixture(){
 const dir=await mkdtemp(join(tmpdir(),'memory-host-boundaries-')),workspace=new WorkspaceStore(join(dir,'workspace.sqlite')),filename=join(dir,'uw.sqlite'),store=new UwChatGptStore(filename);
 const items=new Map<string,SessionItem[]>(),partial=new Set<string>();let hook:(id:string)=>void=()=>{};
 const detail=(id:string):SessionDetail=>({session:{id,provider:'codex',title:id,cwd:id==='foreign'?'/other':'/synthetic',model:null,updatedAt:({a:'2026-11-05',b:'2026-11-04',c:'2026-11-06'} as Record<string,string>)[id]??'2026-11-01',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:false,interrupt:false}},items:items.get(id)??[],coverage:partial.has(id)?'partial':'complete',coverageNote:'',totalItems:(items.get(id)??[]).length,observedAt:'2026-11-02',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'native',note:''}});
 const a=workspace.importSession(detail('a').session),b=workspace.importSession(detail('b').session),c=workspace.importSession(detail('c').session),foreign=workspace.importSession(detail('foreign').session);
 const source=new SessionDialogueSource({workspace,directory:join(dir,'history'),read:async id=>{hook(id);return detail(id);},readHistory:async()=>{throw Error('No further page');}});
 const service=new SessionMcpService({workspace,source,store}),host=new SessionMemoryHost({workspace,source,store:store.sourcedMemory});
 const query=(id:string,extra:Record<string,unknown>={})=>service.call('butler_read_session',{sessionId:id,channel:'main',query:'项目发布状态',maxChars:24000,...extra}) as Promise<Recall>;
 close.push(async()=>{store.close();workspace.close();await rm(dir,{recursive:true,force:true});});
 return {workspace,store,source,service,host,filename,a,b,c,foreign,items,partial,query,detail,onRead:(fn:typeof hook)=>{hook=fn;}};
}

it.each(['目标：检查界面。','普通记录。',''])('uses raw timestamp anchors independently of query direction and anchor label: %s',text=>testProjectAnchor(text));

it.each([false,true])('allocates four refreshes by original correction identity (independent events: %s)',async independent=>{
 const f=await fixture(),rule=item('rule','约束[发布]：本项目允许发布公网。',0),change=item('change','更正[发布]：本项目禁止发布公网。',1),noise=item('noise','更正[端口]：本项目端口改为 4330。',0);
 f.items.set('a',[rule]);f.items.set('b',[change]);f.items.set('c',[noise]);
 f.workspace.importSession({...f.detail('c').session,updatedAt:'2026-12-20'},f.a.projectId);
 await f.query(f.a.id);await f.query(f.b.id);await f.query(f.c.id);
 for(let i=0;i<3;i++){
  const id='copy-'+i,peer=f.workspace.importSession({...f.detail(id).session,updatedAt:'2026-12-'+(19-i)},f.a.projectId);
  f.items.set(id,[independent?item(id,noise.text):noise]);await f.query(peer.id);
 }
 const reads:string[]=[];f.onRead(id=>reads.push(id));
 const found=await f.query(f.a.id,{scope:'project',includeInactive:true});
 expect(found.matches.find(e=>e.text===rule.text)?.status).toBe(independent?'active':'superseded');
 expect(reads.filter(id=>id!=='a')).toHaveLength(4);expect(reads.includes('b')).toBe(!independent);
});

it('uses spare-budget aliases after a refresh failure without borrowing incomplete verification',async()=>{
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0),change=item('change','撤回[发布]：本项目撤回这条限制。',2);
 f.items.set('a',[rule]);f.items.set('b',[change]);f.items.set('c',[change]);
 await f.query(f.a.id);await f.query(f.b.id);await f.query(f.c.id);
 f.workspace.importSession({...f.detail('b').session,updatedAt:'2026-12-20'},f.a.projectId);
 let calls=0;f.onRead(id=>{if(id!=='a')calls++;if(id==='b')throw Error('Synthetic source unavailable');});
 const found=await f.query(f.a.id,{scope:'project',includeInactive:true});
 expect(found.matches.find(e=>e.text===rule.text)?.status).toBe('withdrawn');expect(calls).toBe(2);
 f.partial.add('c');calls=0;
 const partial=await f.query(f.a.id,{scope:'project',includeInactive:true});
 expect(partial.matches.find(e=>e.text===rule.text)?.status).toBe('active');expect(calls).toBe(2);
 expect(partial.matches.find(e=>e.text===change.text)?.relation?.reason).toBe('source-unverified');
});
async function testProjectAnchor(text:string){
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0),anchor=item('anchor',text,1),change=item('change','更正[发布]：本项目允许发布公网。',null);
 f.items.set('a',[rule]);f.items.set('b',[anchor,change]);await f.query(f.a.id);
 for(const id of [f.b.id,f.a.id,f.c.id]){
  const result=await f.query(id,{scope:'project',includeInactive:true});
  expect(result.matches.find(e=>e.text===rule.text)?.status).toBe('superseded');
  expect(result.matches.find(e=>e.text===change.text)?.relation?.kind).toBe('replace');
  expect(result.unverifiedCorrectionPeers).toBe(0);
  if(id!==f.b.id)expect(result.matches.some(e=>e.layer==='state'&&e.source.sessionId===f.b.id)).toBe(false);
 }
 const renderer=await f.host.context(await f.source.sync(f.a.id),'项目发布规则');
 expect(renderer(24000)).not.toContain(rule.text);
}

it.each([0,null])('does not infer cross-session order from equal or missing anchor times: %s',minute=>testUnknownAnchor(minute));
async function testUnknownAnchor(minute:number|null){
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0),anchor=item('anchor','目标：检查。',minute),change=item('change','更正[发布]：本项目允许发布公网。',null);
 f.items.set('a',[rule]);f.items.set('b',[anchor,change]);await f.query(f.a.id);
 for(const id of [f.b.id,f.a.id,f.c.id]){
  const found=await f.query(id,{scope:'project'});expect(has(found,rule.text)).toBe(true);
  expect(found.matches.find(e=>e.text===change.text)?.relation?.reason).toBe('order-unknown');
 }
}

it('keeps a proven local correction effective when a project peer contains a copy of its target',async()=>{
 const f=await fixture(),allow=item('allow','约束[发布]：本项目允许发布公网。',null),ban=item('ban','更正[发布]：本项目禁止发布公网。',null);
 f.items.set('a',[allow,ban]);f.partial.add('a');
 expect(has(await f.query(f.a.id),allow.text)).toBe(false);
 f.items.set('b',[allow]);await f.query(f.b.id);
 for(const rows of [[allow,ban],[item('anchor','普通记录。',null)],[]]){
  f.items.set('a',rows);const result=await f.query(f.a.id,{scope:'project',includeInactive:true});
  expect(result.matches.find(e=>e.text===allow.text)?.status).toBe('superseded');
  expect(result.matches.find(e=>e.text===ban.text)?.relation?.kind).toBe('replace');
 }
 // The same partial source does not gain cross-session authority from a copy.
 const other=await f.query(f.c.id,{scope:'project'});
 expect(has(other,allow.text)).toBe(true);
 expect(other.matches.find(e=>e.text===ban.text)?.relation?.reason).toBe('source-unverified');
});

it.each([true,false])('ignores UUID order when a cached target has complete and truncated copies: %s',goodFirst=>testTargetCopies(goodFirst));
async function testTargetCopies(goodFirst:boolean){
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0),revoke=item('revoke','撤回[发布]：本项目撤回这条限制。',2);
 const first=f.a.id.localeCompare(f.b.id)<0?'a':'b',last=first==='a'?'b':'a';
 f.items.set(goodFirst?first:last,[rule]);f.items.set(goodFirst?last:first,[{...rule,readWarning:'truncated'}]);f.items.set('c',[revoke]);
 await f.query(f.a.id);await f.query(f.b.id);
 const target=(await f.query(f.c.id,{scope:'project',includeInactive:true})).matches.find(e=>e.text===rule.text)!;
 expect(target.status).toBe('withdrawn');expect(target.evidence).toHaveLength(2);
}

it.each(['目标：检查界面。','收到样本了。',''])('keeps a partial-window correction effective after rereading an anchor through MCP: %s',text=>testAnchor(text));
async function testAnchor(text:string){
 const f=await fixture(),allow=item('allow','约束[发布]：本项目允许发布公网。',null),anchor=item('anchor',text,null),ban=item('ban','更正[发布]：本项目禁止发布公网。',null);
 f.items.set('a',[allow,anchor]);await f.query(f.a.id);
 f.items.set('a',[anchor,ban]);f.partial.add('a');
 expect(has(await f.query(f.a.id),allow.text)).toBe(false);
 for(const rows of [[anchor],[],[allow]]){
  f.items.set('a',rows);const next=await f.query(f.a.id);
  expect(next.complete).toBe(false);expect(has(next,allow.text)).toBe(false);expect(has(next,ban.text)).toBe(true);
 }
}

it('applies identical verification in both query directions and in host-assembled native context',async()=>{
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0),change=item('change','更正[发布]：本项目允许发布公网。',1);
 f.items.set('a',[rule]);f.items.set('b',[change]);f.partial.add('b');await f.query(f.a.id);
 for(const id of [f.b.id,f.a.id]){
  const found=await f.query(id,{scope:'project'});
  expect(has(found,rule.text)).toBe(true);
  expect(found.matches.find(e=>e.text===change.text)).toMatchObject({sourceComplete:false,relation:{kind:'unresolved',reason:'source-unverified'}});
 }
 const main=await f.source.sync(f.b.id),renderer=await f.host.context(main,'项目发布限制');
 const prompt=nativePrompt(main,[],'synthetic','项目发布限制',null,undefined,'sourced-v1',renderer);
 expect(prompt.prompt).toContain(rule.text);expect(prompt.partial).toBe(true);
 f.partial.delete('b');
 for(const id of [f.b.id,f.a.id]){
  const found=await f.query(id,{scope:'project'});
  expect(has(found,rule.text)).toBe(false);
  expect(found.matches.find(e=>e.text===change.text)).toMatchObject({sourceComplete:true,relation:{kind:'replace'}});
 }
});

it('discards project recall when the host removes the project during a source refresh',async()=>{
 const f=await fixture(),correction=item('change','更正[端口]：本项目端口改为 4330。',1);
 f.items.set('b',[correction]);
 await f.query(f.b.id);
 let removed=false;
 f.onRead(id=>{
  if(id==='b'&&!removed){removed=true;f.workspace.removeProject(f.a.projectId);}
 });
 await expect(f.query(f.a.id,{scope:'project'})).rejects.toThrow(/映射已变化/);
 expect(removed).toBe(true);
 const detached=await f.query(f.a.id,{scope:'project'});
 expect(detached.matches.some(e=>e.source.sessionId===f.b.id)).toBe(false);
});

it.each(['project','archive'] as const)('rejects a collected peer whose %s changes while another peer is being refreshed',async mode=>{
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0);
 f.items.set('a',[rule]);f.items.set('b',[item('change','更正[端口]：本项目端口改为 4330。',1)]);
 await f.query(f.a.id);await f.query(f.b.id);
 let changed=false;f.onRead(id=>{
  if(id!=='b'||changed)return;changed=true;
  f.workspace.importSession({...f.detail('a').session,archived:mode==='archive',updatedAt:'2026-12-01'},mode==='project'?f.foreign.projectId:undefined);
 });
 await expect(f.query(f.c.id,{scope:'project'})).rejects.toThrow(/映射已变化/);
 expect(changed).toBe(true);
 expect(has(await f.query(f.c.id,{scope:'project'}),rule.text)).toBe(false);
});

it('fails closed on a legacy partial index and recovers after original text is refreshed',async()=>{
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0),long=item('long','更正[发布]：本项目允许发布公网，'+'说明'.repeat(530)+'，如果人工确认才生效。',1);
 f.items.set('a',[rule,long]);const snapshot=await f.source.sync(f.a.id);
 const previous=buildLayeredEvidence(snapshot,{projectId:f.a.projectId,binding:'codex:a'}),{layers,chronology,representation,...metadata}=previous;
 const legacy=Object.fromEntries(Object.entries(layers).map(([layer,entries])=>[layer,entries.map(entry=>{
  const {intentComplete,sourceComplete,occurrence,originId,...old}=entry;return old;
 })])) as LayeredMemory['layers'];
 const db=new DatabaseSync(f.filename);
 try{db.prepare('INSERT INTO sourced_session_memory VALUES(?,?,?,?,?,?,?,?)').run(f.a.id,'main',JSON.stringify(metadata),...(['state','constraints','patterns','experience','reference'] as const).map(layer=>JSON.stringify(legacy[layer])));}finally{db.close();}
 f.items.set('a',[item('unrelated','目标：检查界面。',2)]);f.partial.add('a');
 const partial=await f.query(f.a.id);expect(has(partial,rule.text)).toBe(true);
 expect(partial.matches.find(e=>e.text.includes('允许发布公网'))?.relation?.reason).toBe('source-unverified');
 f.partial.delete('a');f.items.set('a',[rule,long]);
 expect(has(await f.query(f.a.id),rule.text)).toBe(true);
 f.items.set('a',[rule,{...long,text:'更正[发布]：本项目允许发布测试站。'}]);
 expect(has(await f.query(f.a.id),rule.text)).toBe(false);
});

it('does not turn a multiline example into permission through source projection',async()=>{
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0);
 f.items.set('a',[rule,item('example','以下仅是示例，不是本次指令：\n更正[发布]：本项目允许发布公网。',1)]);
 const result=await f.query(f.a.id);
 expect(has(result,rule.text)).toBe(true);expect(result.matches.some(e=>e.layer==='constraints'&&e.text.includes('允许发布公网'))).toBe(false);
});

it('keeps a complete state alongside an explicitly incomplete candidate',async()=>{
 const f=await fixture(),old=item('old','状态：未完成验收，禁止发布。',0,{role:'assistant',kind:'agentMessage'}),current=item('new','状态：已完成',1,{role:'assistant',kind:'agentMessage',readWarning:'truncated'});
 f.items.set('a',[old,current]);const result=await f.query(f.a.id,{layer:'state'});
 expect(result.complete).toBe(false);expect(has(result,old.text)).toBe(true);
 expect(result.matches.find(e=>e.text===current.text)).toMatchObject({status:'candidate',intentComplete:false,verified:false});
});

it('deduplicates revised offsets through project recall without losing original references',async()=>{
 const f=await fixture(),rule=item('rule','约束[发布]：本项目禁止发布公网。',0),shifted={...rule,text:'备注：无关说明。\n'+rule.text},withdraw=item('withdraw','撤回[发布]：本项目撤回这条限制。',2);
 f.items.set('a',[rule]);f.items.set('b',[shifted]);f.items.set('c',[withdraw]);
 await f.query(f.a.id);await f.query(f.b.id);
 const result=await f.query(f.c.id,{scope:'project',includeInactive:true});
 const target=result.matches.find(e=>e.text.trim()===rule.text)!;expect(target.status).toBe('withdrawn');expect(target.evidence).toHaveLength(2);
 for(const source of target.evidence){
  const original=await f.service.call('butler_read_session',{sessionId:source.sessionId,channel:'main',source}) as {text:string};
  expect(original.text).toContain(rule.text);
 }
});
