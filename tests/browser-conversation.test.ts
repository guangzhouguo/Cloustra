import {mkdtempSync,rmSync,mkdirSync,writeFileSync,existsSync,utimesSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {BrowserStore} from '../src/server/browser/store';
import {BrowserService} from '../src/server/browser/service';
import type {BrowserDecision,BrowserDecisionInput} from '../src/shared/browser';
import {removeBrowserRecordFiles,pruneBrowserOrphans} from '../src/server/browser/retention';

const clean:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const fn of clean.splice(0))await fn();vi.useRealTimers();});
const start=(text='比较 Astrox 100ZZ 和 99 Pro')=>({requestId:randomUUID(),text,model:'deepseek-v4-flash' as const});
function fixture(){const dir=mkdtempSync(join(tmpdir(),'browser-conversation-'));const store=new BrowserStore(join(dir,'browser.sqlite'));clean.push(async()=>{store.close();rmSync(dir,{recursive:true,force:true});});return {dir,store};}
it('keeps durable turns, recovers a duplicate message and rejects stale concurrent followups',()=>{
 const {store}=fixture();const job=store.create(start());store.update(job.id,{status:'completed'});
 const body={...start('找找它们的最低价'),expectedTurnId:job.currentTurnId!};
 const next=store.acceptMessage(job.id,body);
 expect(next.id).toBe(job.id);expect(next.messages?.map(m=>m.text)).toEqual([job.request,body.text]);
 expect(store.acceptMessage(job.id,body).messages).toHaveLength(2);
 expect(()=>store.acceptMessage(job.id,{...body,text:'changed'})).toThrow();
 store.update(job.id,{status:'completed'});
 expect(()=>store.acceptMessage(job.id,{...body,requestId:randomUUID()})).toThrow(/更新/);
 expect(store.get(job.id)?.messages).toHaveLength(2);
});
it('lists exactly the 10 most recently interacted sessions and retains older records locally',()=>{
 vi.useFakeTimers();const {store}=fixture();const ids:string[]=[];
 for(let n=0;n<12;n++){vi.setSystemTime(new Date(2026,9,14,10,n));const j=store.create(start('研究 '+n));store.update(j.id,{status:'completed'});ids.push(j.id);}
 vi.setSystemTime(new Date(2026,9,14,11));store.update(ids[0],{progress:'poll/system change'});
 expect(store.recent().map(j=>j.id)).toEqual(ids.slice(2).reverse());expect(store.get(ids[0])).not.toBeNull();
 store.acceptMessage(ids[0],{...start('继续'),expectedTurnId:store.get(ids[0])!.currentTurnId!});
 expect(store.recent()[0].id).toBe(ids[0]);expect(store.archive(10,10)).toHaveLength(2);
 expect(store.recent().every(j=>j.messages===undefined)).toBe(true);
});
it('expires by last explicit interaction, protects active work and removes receipts',()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-09-14T08:00:00Z'));const {store}=fixture();
 const old=store.create(start()),active=store.create(start()),recent=store.create(start());
 store.update(old.id,{status:'waiting'});store.reserve('old-receipt',old.id,'fixture');
 vi.setSystemTime(new Date('2026-09-15T08:00:00Z'));store.update(recent.id,{status:'completed'});store.acceptMessage(recent.id,{...start('继续'),expectedTurnId:recent.currentTurnId!});store.update(recent.id,{status:'completed'});
 vi.setSystemTime(new Date('2026-10-14T08:00:00Z'));store.update(old.id,{progress:'后台刷新'});
 expect(store.pruneExpired().map(r=>r.job.id)).toEqual([old.id]);
 expect(store.get(old.id)).toBeNull();expect(store.get(active.id)).not.toBeNull();expect(store.get(recent.id)).not.toBeNull();expect(store.receipt('old-receipt',old.id,'fixture')).toBe(false);
});
it('continues product research in one session with dialogue and evidence after reload',async()=>{
 const {store,dir}=fixture();const inputs:BrowserDecisionInput[]=[];
 const decisions:BrowserDecision[]=[{kind:'navigate',url:'https://example.org/rackets'},{kind:'present',title:'两款球拍',summary:'100ZZ 和 99 Pro 的比较',cards:[]},{kind:'present',title:'价格核对',summary:'继续查这两款',cards:[]}];
 const engine={navigate:vi.fn(async()=>({id:'rackets',url:'https://example.org/rackets',title:'Rackets',text:'100ZZ; 99 Pro',elements:[],observedAt:new Date().toISOString(),truncated:false})),read:vi.fn(),act:vi.fn(),download:vi.fn(),closePage:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
 const service=new BrowserService({store,engine,driverFactory:async()=>({decide:async(input)=>{inputs.push(structuredClone(input));return decisions.shift()!;},close:async()=>{}}),dataDir:dir,projectRoot:dir,isConfigured:()=>true});
 clean.unshift(()=>service.close());const job=service.start(start());await service.idle();
 const first=service.get(job.id);expect(first.messages?.map(m=>m.role)).toEqual(['user','assistant']);
 const body={...start('找找它们的最低价'),expectedTurnId:first.currentTurnId!};service.message(job.id,body);service.message(job.id,body);await service.idle();
 expect(inputs.at(-1)?.request).toBe(body.text);expect(JSON.stringify(inputs.at(-1))).toContain('100ZZ');
 const result=service.get(job.id);expect(result.messages?.map(m=>m.role)).toEqual(['user','assistant','user','assistant']);
 expect(result.messages?.[1].view?.title).toBe('两款球拍');expect(result.messages?.[3].view?.title).toBe('价格核对');
 expect(service.list().jobs).toHaveLength(1);
});
it('does not attach the previous result to an interrupted or failed turn',()=>{
 const {store}=fixture();const job=store.create(start());
 store.update(job.id,{status:'failed',view:{title:'旧结果',summary:'旧摘要',cards:[]},error:'本轮失败'});
 store.finishTurn(job.id,'本轮失败');
 expect(store.get(job.id)?.messages?.at(-1)?.view).toBeUndefined();
});
it('keeps source ordinals stable across rereads and scopes old citations to their original answer',async()=>{
 const {store,dir}=fixture();const inputs:BrowserDecisionInput[]=[];
 const decisions:BrowserDecision[]=[{kind:'navigate',url:'https://example.org/A'},{kind:'navigate',url:'https://example.org/B'},{kind:'present',title:'A',summary:'A costs 10 [page-A]',cards:[]},{kind:'navigate',url:'https://example.org/A'},{kind:'present',title:'A again',summary:'A costs 10 [page-A]',cards:[]}];
 const engine={navigate:vi.fn(async(_id:string,url:string)=>({id:'page-'+url.at(-1),url,title:url.at(-1)!,text:'Price 10',elements:[],observedAt:new Date().toISOString(),truncated:false})),read:vi.fn(),act:vi.fn(),download:vi.fn(),closePage:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
 const service=new BrowserService({store,engine,driverFactory:async()=>({decide:async(input)=>{inputs.push(structuredClone(input));return decisions.shift()!;},close:async()=>{}}),dataDir:dir,projectRoot:dir,isConfigured:()=>true});clean.unshift(()=>service.close());
 const first=service.start(start());await service.idle();
 service.message(first.id,{...start('再核对A'),expectedTurnId:first.currentTurnId!});await service.idle();
 expect(service.get(first.id).sources.map(s=>s.url)).toEqual(['https://example.org/A','https://example.org/B']);
 expect(inputs.at(-1)?.history.find(m=>m.role==='assistant')?.text).toContain('[page-A] (https://example.org/A)');
 await expect(service.stop(first.id,first.currentTurnId)).rejects.toThrow(/更新/);
 expect(()=>service.refresh(first.id,randomUUID(),first.currentTurnId)).toThrow(/更新/);
 expect(service.get(first.id).status).toBe('completed');
});
it('recovers from a failed read by selecting a different source in the same turn',async()=>{
 const {store,dir}=fixture();const inputs:BrowserDecisionInput[]=[];
 const decisions:BrowserDecision[]=[{kind:'plan',steps:['查找官方来源','核对结果']},{kind:'navigate',url:'https://example.org/broken'},{kind:'navigate',url:'https://example.org/working'},{kind:'present',title:'核对结果',summary:'已读取备用官方来源',cards:[]}];
 const engine={navigate:vi.fn(async(_id:string,url:string)=>{if(url.endsWith('broken'))throw Error('网络超时');return {id:'working',url,title:'Official',text:'Facts',elements:[],observedAt:new Date().toISOString(),truncated:false};}),read:vi.fn(),act:vi.fn(),download:vi.fn(),closePage:vi.fn(async()=>{}),close:vi.fn(async()=>{})};
 const service=new BrowserService({store,engine,driverFactory:async()=>({decide:async(input)=>{inputs.push(structuredClone(input));return decisions.shift()!;},close:async()=>{}}),dataDir:dir,projectRoot:dir,isConfigured:()=>true});clean.unshift(()=>service.close());
 const first=service.start(start());await service.idle();
 expect(service.get(first.id).status).toBe('completed');expect(service.get(first.id).activity?.some(a=>a.kind==='error'&&a.text==='网络超时')).toBe(true);expect(inputs[3].activity?.some(a=>a.kind==='error')).toBe(true);
});
it('migrates known legacy history and preserves it across restart without fabricating missing cards',()=>{
 const {dir,store}=fixture();const first=store.create(start());const record=store.record(first.id)!;
 delete record.job.messages;delete record.job.currentTurnId;delete record.job.lastInteractedAt;
 record.history=[{role:'assistant',text:'旧文本'},{role:'user',text:'仅看京东'}];record.job.status='completed';record.job.view={title:'最新旧结果',summary:'已核对',cards:[]};
 const db=new DatabaseSync(join(dir,'browser.sqlite'));db.prepare('UPDATE browser_jobs SET record=? WHERE id=?').run(JSON.stringify(record),first.id);db.close();
 const migrated=store.get(first.id)!;expect(migrated.messages?.map(m=>m.text)).toEqual([first.request,'旧文本','仅看京东','已核对']);
 store.acceptMessage(first.id,{...start('再比较'),expectedTurnId:migrated.currentTurnId!});store.update(first.id,{status:'completed'});store.recover();
 expect(store.get(first.id)?.messages).toHaveLength(5);expect(store.get(first.id)?.messages?.[1].view).toBeUndefined();
});
it('deletes only owned artifacts while preserving login profile and unrelated paths',async()=>{
 const {dir,store}=fixture();const job=store.create(start()),record=store.record(job.id)!;const fileId=randomUUID();
 mkdirSync(join(dir,'browser','downloads'),{recursive:true});mkdirSync(join(dir,'browser','profile'),{recursive:true});
 const owned=join(dir,'browser','downloads',fileId),profile=join(dir,'browser','profile','Cookies'),outside=join(dir,'other-file');
 for(const path of [owned,profile,outside])writeFileSync(path,'keep');
 record.files=[{id:fileId,path:owned,name:'owned',size:4,mimeType:'text/plain'},{id:randomUUID(),path:profile,name:'profile',size:4,mimeType:'text/plain'},{id:'../../other-file',path:outside,name:'outside',size:4,mimeType:'text/plain'}];
 await removeBrowserRecordFiles(dir,record);expect(existsSync(owned)).toBe(false);expect(existsSync(profile)).toBe(true);expect(existsSync(outside)).toBe(true);
});
it('expires old legacy harness runs without deleting current sessions or unrelated directories',async()=>{
 const {dir}=fixture();const old=randomUUID(),active=randomUUID(),recent=randomUUID();
 for(const name of [old,active,recent,'unrelated']){const path=join(dir,'browser-harness',name);mkdirSync(path,{recursive:true});writeFileSync(join(path,'browser.patch.json'),'{}');if(name!==recent){const time=new Date(Date.now()-31*86400000);utimesSync(path,time,time);}}
 await pruneBrowserOrphans(dir,new Set([active]),new Set());
 expect(existsSync(join(dir,'browser-harness',old))).toBe(false);for(const name of [active,recent,'unrelated'])expect(existsSync(join(dir,'browser-harness',name))).toBe(true);
});
it('persists an interrupted turn outcome on restart without replaying website actions',()=>{
 const {store}=fixture();const first=store.create(start());store.recover();
 const job=store.get(first.id)!;expect(job.status).toBe('failed');expect(job.messages?.map(m=>m.role)).toEqual(['user','assistant']);expect(job.messages?.at(-1)?.text).toContain('重新启动');
 store.recover();expect(store.get(first.id)?.messages).toHaveLength(2);
});
