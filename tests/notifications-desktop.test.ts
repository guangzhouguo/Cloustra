import {createECDH,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {NotificationService} from '../src/server/notifications/service';
import type {NotificationPayload} from '../src/shared/notifications';
import {EMPTY_SESSION_USAGE,type SessionTurn} from '../src/shared/types';
import {NotificationSources} from '../src/server/notifications/sources';
import {SessionAttentionStore} from '../src/client/session-attention';
import {syncSessionAttention} from '../src/client/session-attention-sync';
import {workspaceSessionIndicator,workspaceSessionSummary} from '../src/client/workspace-session-summary';

const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();vi.useRealTimers();});

const providers=['antigravity','zcode'] as const;
async function fixture(agent:typeof providers[number]='antigravity'){
 const root=mkdtempSync(join(tmpdir(),'notify-desktop-'));
 cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 cleanup.push(()=>workspace.close());
 const project=workspace.createProjectDraft(randomUUID(),'fixture',[root]);
 workspace.publishProject(project.id);
 const nativeId=(agent==='zcode'?'sess_':'')+randomUUID();
 const id=workspace.linkDesktopSession(randomUUID(),project.id,'private title',root,nativeId,agent);
 const sent:NotificationPayload[]=[];
 const open=()=>new NotificationService({dataDir:root,isOwnerActive:()=>true,send:async(_,payload)=>{sent.push(payload);}});
 let service=open();
 cleanup.push(()=>service.close());
 const owner='public:fixture',device=randomUUID(),key=createECDH('prime256v1'),base='/computers/'+randomUUID();
 key.generateKeys();
 await service.subscribe(owner,device,{endpoint:'https://web.push.apple.com/'+device,keys:{p256dh:key.getPublicKey().toString('base64url'),auth:Buffer.alloc(16,1).toString('base64url')}},base);
 await service.scan();
 const changed=()=>service.workspaceChanged(()=>workspace.getSession(id),()=>workspace.desktopBinding(id,'zcode').id);
 const completed=(ordinal:number):SessionTurn=>({id:nativeId+':'+ordinal,ordinal,status:'completed',completedAt:new Date().toISOString()});
 function update(latestTurn?:SessionTurn,state='idle'){
  workspace.updateManagedSummary(id,{id,provider:agent,title:'private title',cwd:root,model:null,updatedAt:new Date().toISOString(),archived:false,state,stateSource:agent,latestTurn,capabilities:{read:true,send:true,interrupt:false}});
  changed();
 }
 return {base,id,nativeId,sent,owner,device,service,workspace,changed,completed,update,restart:async()=>{await service.close();service=open();return service;}};
}

it.each(providers)('pushes only verified %s completions, once per turn, with a scoped room link and no native identity',async agent=>{
 const {id,base,nativeId,sent,service,update,completed,changed}=await fixture(agent);
 const running=()=>update(undefined,'running');
 update(completed(1)); // Initial import, with no running transition.
 running();update();update(completed(2)); // An idle snapshot and a reconnect.
 running();update({...completed(2),status:'failed'},'failed');
 running();update({...completed(3),completedAt:undefined});
 running();update({...completed(3),ordinal:undefined});
 update({...completed(4),status:'inProgress'},'running');update(completed(3)); // Stale previous reply.
 expect(service.store.pending(Date.now())).toEqual([]);
 running();update(completed(5));changed();running();update(completed(4));
 const jobs=service.store.pending(Date.now());
 expect(jobs).toHaveLength(1);
 expect(JSON.stringify(jobs)).not.toContain(nativeId);
 expect(JSON.stringify(jobs)).not.toContain('private title');
 await service.scan();
 expect(sent).toMatchObject([{kind:'completed',url:base+'/?notificationSession='+id+'&notificationSource='+(agent==='zcode'?'zcode-room':agent)}]);
 expect(sent[0].body).toContain(agent==='zcode'?'ZCode':'Antigravity');
 running();update(completed(6));await service.scan();
 expect(sent).toHaveLength(2);
});

it.each(providers)('does not replay %s pre-startup replies or notify muted or opted-out devices',async agent=>{
 vi.useFakeTimers({toFake:['Date']});
 const {sent,id,owner,device,completed,update,restart}=await fixture(agent);
 const running=()=>update(undefined,'running');
 running();const previous=completed(7);
 vi.setSystemTime(Date.now()+2000);
 const service=await restart();
 update(completed(7));running();update(previous);await service.scan();
 expect(sent).toHaveLength(0);
 service.store.preferences(owner,device,{mutedSessions:[id]});
 running();update(completed(8));
 service.store.preferences(owner,device,{mutedSessions:[],completed:false});
 running();update(completed(9));
 service.store.preferences(owner,device,{completed:true});
 running();update(completed(9));await service.scan();
 expect(sent).toHaveLength(0);
 running();update(completed(10));await service.scan();
 expect(sent).toHaveLength(1);
});

it('skips workspace reads with no active subscriber and ignores an archive or disconnect during a run',async()=>{
 const {id,device,service,owner,workspace,update,completed,sent}=await fixture();
 update(undefined,'running');update(undefined,'unknown');update(completed(1));
 update(undefined,'running');
 service.workspaceChanged(()=>({...workspace.getSession(id)!,archived:true}));
 update(completed(2));
 await service.scan();
 expect(sent).toHaveLength(0);
 service.store.unsubscribe(owner,device);
 const read=vi.fn(()=>null);
 service.workspaceChanged(read);
 expect(read).not.toHaveBeenCalled();
});


function zcodeCatalog(f:Awaited<ReturnType<typeof fixture>>,turn:SessionTurn|undefined,otherFolder=false){
 const workspace=f.workspace.getSession(f.id)!;
 const item={...workspace.summary!,id:f.nativeId+'::1234567890abcdef',sourceId:f.nativeId,state:'completed',
  cwd:workspace.cwd+(otherFolder?'-other':''),latestTurn:turn};
 const empty={available:()=>true,list:async()=>({items:[],total:0,offset:0,limit:1,scope:'',observedAt:item.updatedAt}),
  read:async()=>{throw Error('No native Codex session');}};
 return new NotificationSources({codex:empty,zcode:{available:()=>true,
  list:async()=>({...await empty.list(),items:[item],total:1}),
  read:async()=>({session:item,latestTurn:turn,totalItems:1,coverage:'visible',coverageNote:'',observedAt:item.updatedAt,usage:EMPTY_SESSION_USAGE,
   items:[{role:'assistant',id:'part-1',kind:'text',text:'native text',timestamp:item.updatedAt}]})},
  tasks:()=>[],uw:()=>[],discussions:()=>[]});
}
it.each(['native first','workspace first','muted'])('deduplicates the verified ZCode reply across both paths (%s)',async order=>{
 const f=await fixture('zcode'),turn=f.completed(3);
 f.update({...f.completed(2),status:'inProgress'},'running');
 const sources=zcodeCatalog(f,turn);
 f.service.start(()=>sources.read());
 if(order==='muted')f.service.store.preferences(f.owner,f.device,{mutedSessions:[f.id]});
 if(order!=='workspace first')await f.service.scan();
 f.update(turn);
 await f.service.scan();await f.service.scan();
 expect(f.sent).toHaveLength(order==='muted'?0:1);
 if(order!=='muted')expect(f.sent[0].url).toBe(f.base+'/?notificationSession='+f.id+'&notificationSource=zcode-room');
 expect(JSON.stringify(f.sent)).not.toContain(f.nativeId);
 expect(JSON.stringify(f.sent)).not.toContain('private title');
});
it('does not replay a newly recognized ZCode completion from before an upgrade',async()=>{
 vi.useFakeTimers({toFake:['Date']});
 const f=await fixture('zcode'),turn=f.completed(2);
 f.update(turn);
 vi.setSystemTime(Date.now()+2000);
 const service=await f.restart(),sources=zcodeCatalog(f,turn);
 service.start(()=>sources.read());await service.scan();
 expect(f.sent).toEqual([]);
});
it.each(['legacy','other folder','not observed'])('keeps standalone ZCode notifications for %s',async mode=>{
 const f=await fixture('zcode');
 f.update(undefined,mode==='not observed'?'idle':'running');
 const sources=zcodeCatalog(f,mode==='legacy'?undefined:f.completed(3),mode==='other folder');
 f.service.start(()=>sources.read());await f.service.scan();
 expect(f.sent).toHaveLength(1);
 expect(f.sent[0].url).toBe(f.base+'/?notificationSession='+encodeURIComponent(f.nativeId+'::1234567890abcdef')+'&notificationSource=zcode');
});
it.each(providers)('syncs %s receipts by workspace ID only after the reply is seen',async agent=>{
 const {workspace,id,update,completed}=await fixture(agent);
 const phone=new SessionAttentionStore(),desktop=new SessionAttentionStore();
 const io={read:async()=>workspace.sessionReads(),write:async(receipts:unknown)=>workspace.mergeSessionReads({receipts})};
 const current=()=>workspace.getSession(id)!;
 const observe=()=>{for(const device of [phone,desktop])device.observe([workspaceSessionSummary(current())],new Date().toISOString());};
 update({...completed(1),status:'inProgress'},'running');observe();
 const staleRunning=current();
 expect(workspaceSessionIndicator(staleRunning,phone)).toBe('running');
 update(completed(2));observe();
 const detail={session:current().summary!,coverage:'visible' as const,latestTurn:current().summary!.latestTurn};
 phone.markViewed(detail,false);await syncSessionAttention(phone,io);
 expect(workspace.sessionReads().receipts).toEqual([]);
 expect(workspaceSessionIndicator(current(),desktop)).toBe('unread');
 expect(workspaceSessionIndicator(staleRunning,desktop)).toBe('unread');
 phone.markViewed(detail,true);await syncSessionAttention(phone,io);await syncSessionAttention(desktop,io);
 expect(workspace.sessionReads().receipts).toMatchObject([{sessionId:agent+':'+id,ordinal:2}]);
 expect(workspaceSessionIndicator(current(),desktop)).toBeUndefined();
 expect(workspaceSessionIndicator(staleRunning,desktop)).toBeUndefined();
 update({...completed(3),status:'inProgress'},'running');observe();
 expect(workspaceSessionIndicator(current(),desktop)).toBe('running');
 update(completed(4));observe();
 expect(workspaceSessionIndicator(current(),desktop)).toBe('unread');
});
