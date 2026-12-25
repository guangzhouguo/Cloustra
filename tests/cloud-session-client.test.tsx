import {IDBFactory} from 'fake-indexeddb';
import {randomUUID} from 'node:crypto';
import {beforeEach,afterEach,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexDrafts} from '../src/client/codex-sync';
import {dispatchCloudSessionMessage,cloudReceipt,visibleCloudMessages,offlineSession,rememberOfflineSession,readOfflineSessions,mergeCloudMessages,type CloudMessage} from '../src/client/cloud-session';
import {CloudPendingMessages} from '../src/client/CloudSession';

let scope=0;beforeEach(()=>{vi.stubGlobal('indexedDB',new IDBFactory());const values=new Map<string,string>();vi.stubGlobal('window',{location:{origin:`https://cloud-client-${scope++}.invalid`,pathname:'/'},localStorage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)}});vi.stubGlobal('navigator',{locks:{request:async(_name:string,run:()=>unknown)=>run()}});});afterEach(()=>vi.unstubAllGlobals());
const threadId=randomUUID();
const message=(status='waiting'):CloudMessage=>({requestId:randomUUID(),threadId,text:'请接着完成这个任务',status,createdAt:100000,updatedAt:100000,detail:null});
it('uses the same session and send ID for cloud text, clears the ordinary composer after durable acceptance',async()=>{
 const drafts=new CodexDrafts();drafts.edit(threadId,'请接着完成这个任务');const input=drafts.begin(threadId,randomUUID());
 const queued={...message(),requestId:input.requestId};
 const send=vi.fn(async(path:string,body:unknown)=>{expect(path).toBe('/api/cloud/messages');expect(body).toEqual({requestId:input.requestId,threadId,text:input.text});return queued;});
 const result=await dispatchCloudSessionMessage(input,send);drafts.accept(input,result);
 expect(drafts.get(threadId).text).toBe('');expect(result.status).toBe('queued');
});
it('preserves the original ID on retry and never silently drops images',async()=>{
 const drafts=new CodexDrafts();drafts.edit(threadId,'x');const first=drafts.begin(threadId,randomUUID());drafts.fail(first,'offline',true);
 const retry=drafts.begin(threadId,randomUUID());expect(retry.requestId).toBe(first.requestId);
 const send=vi.fn();await expect(dispatchCloudSessionMessage({...retry,attachmentIds:['image']},send)).rejects.toThrow(/图片/);expect(send).not.toHaveBeenCalled();
});
it('rejects a cloud acknowledgement for another session or body',async()=>{
 const input={requestId:randomUUID(),threadId,text:'x',revision:0};
 await expect(dispatchCloudSessionMessage(input,async()=>({...message(),requestId:input.requestId}))).rejects.toThrow(/不匹配/);
});
it('shows pending messages in the original conversation with an offline status and replaces only matched native receipts',()=>{
 const a=message(),b={...message('delivered'),text:a.text},other={...message(),threadId:randomUUID()};
 const native={...cloudReceipt(b),id:'native-receipt',turnId:'native-turn',status:'accepted' as const};
 const shown=visibleCloudMessages([a,b,other],threadId,[native]);
 expect(shown.map(m=>m.requestId)).toEqual([a.requestId]);
 const html=renderToStaticMarkup(<CloudPendingMessages messages={shown} offline onCancel={()=>{}}/>);
 expect(html).toContain('请接着完成这个任务');expect(html).toContain('等待主机上线接收');expect(html).not.toContain('云端留言');
});
it('restores recent conversation history after an offline refresh without storing credentials',()=>{
 const data=new Map<string,string>();const storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);}};
 const detail=offlineSession({id:threadId,title:'原会话'});detail.session.stateSource='persisted';detail.items=[{id:'one',role:'user',kind:'message',text:'旧内容',timestamp:null}];
 rememberOfflineSession(detail,storage);
 expect(readOfflineSessions(storage)[threadId]?.items[0].text).toBe('旧内容');
 expect(offlineSession({id:threadId,title:'原会话'}).session.id).toBe(threadId);
 expect(readOfflineSessions({getItem:()=>'{broken'})).toEqual({});
});

it('does not replace a newer send or cancellation with a stale polling response',()=>{
 const sent=message(),cancelled={...sent,status:'cancelled',updatedAt:sent.updatedAt+10};
 expect(mergeCloudMessages([cancelled],[sent])).toEqual([cancelled]);
 const another=message();expect(mergeCloudMessages([sent],[another]).map(m=>m.requestId)).toContain(sent.requestId);
});
it('ends pending status from native acceptance even before partial history catches up',()=>{
 const sent=message('delivered'),receipt={...cloudReceipt(sent),id:'native-receipt',turnId:'native-turn'};
 const detail=offlineSession({id:threadId,title:'original'});detail.session.stateSource='persisted';
 expect(visibleCloudMessages([sent],threadId,[receipt],detail)).toHaveLength(0);
 detail.items=[{id:'native',turnId:'native-turn',role:'user',kind:'message',text:sent.text,timestamp:new Date(sent.createdAt).toISOString()}];
 expect(visibleCloudMessages([sent],threadId,[receipt],detail)).toHaveLength(0);
 const old={...message('delivered'),createdAt:1,updatedAt:1};
 expect(visibleCloudMessages([old,{...old,requestId:'still-waiting',status:'waiting'}],threadId,[],detail).map(m=>m.requestId)).toEqual(['still-waiting']);
});

it('leaves native queued messages only in the actionable queue, including after their text is edited',()=>{
 const sent=message('delivered');
 const queued={...cloudReceipt(sent),id:'native-receipt',status:'queued' as const,queueId:'queue-one',turnId:null};
 const detail=offlineSession({id:threadId,title:'original'});
 expect(visibleCloudMessages([sent],threadId,[queued],detail)).toEqual([]);
 expect(visibleCloudMessages([sent],threadId,[{...queued,text:'修改后的要求'}],detail)).toEqual([]);
 expect(visibleCloudMessages([sent],threadId,[{...queued,threadId:'another-thread'}],detail)).toEqual([sent]);
});

it('removes withdrawn cloud and native messages instead of leaving their old content in the conversation',()=>{
 const sent=message('delivered');
 const cancelled={...cloudReceipt(sent),id:'native-receipt',status:'cancelled' as const,queueId:'queue-one',turnId:null,text:'修改后撤回'};
 expect(visibleCloudMessages([sent],threadId,[cancelled])).toEqual([]);
 expect(visibleCloudMessages([{...sent,status:'cancelled'}],threadId,[])).toEqual([]);
});

it('renders cloud handoff receipts as pending controls, never as confirmed user bubbles',()=>{
 for(const status of ['waiting','delivering','delivered','needs_review','failed']){
   const html=renderToStaticMarkup(<CloudPendingMessages messages={[message(status)]} offline onCancel={()=>{}}/>);
   expect(html).toContain('请接着完成这个任务');
   expect(html).not.toMatch(/class="message user(?:\s[^"]*)?"/);
   expect(html).not.toContain('user-avatar');
   if(status==='delivering'||status==='delivered')expect(html).not.toContain('role="status"');
   else expect(html).toContain('role="status"');
 }
});

it('reconciles edited steering by receipt identity without requiring the edited text in partial history',()=>{
 const sent=message('delivered'),receipt={...cloudReceipt(sent),id:'native-receipt',text:'新的要求',turnId:'active-turn'};
 const detail=offlineSession({id:threadId,title:'original'});
 detail.items=[{id:'first',role:'user',kind:'message',text:'这回合最初的问题',turnId:'active-turn',timestamp:null}];
 const waiting=visibleCloudMessages([sent],threadId,[receipt],detail);
 expect(waiting).toEqual([]);
 detail.items.push({id:'steered',role:'user',kind:'message',text:'新的要求',turnId:'active-turn',timestamp:null});
 expect(visibleCloudMessages([sent],threadId,[receipt],detail)).toEqual([]);
});

it.each(['accepted','running','completed','interrupted','failed'] as const)('does not resurrect a confirmed %s message from old cloud receipts or incomplete history',status=>{
 const sent=message('delivering'),receipt={...cloudReceipt(sent),id:'native-receipt',status,turnId:'active-turn'};
 const detail=offlineSession({id:threadId,title:'original'});
 detail.items=[{id:'first',role:'user',kind:'message',text:'a different earlier message',turnId:'active-turn',timestamp:new Date(1).toISOString()}];
 expect(visibleCloudMessages([sent],threadId,[receipt],detail)).toEqual([]);
 expect(visibleCloudMessages([sent],threadId,[{...receipt,requestId:'other'}],detail)).toEqual([sent]);
 expect(visibleCloudMessages([sent],threadId,[{...receipt,id:'cloud:fake'}],detail)).toEqual([sent]);
});

it('reconciles cloud rows using exact cached history IDs before receipt polling recovers',()=>{
 const sent=message('delivered');const other={...sent,requestId:'another',text:sent.text};
 const detail=offlineSession({id:threadId,title:'original'});
 detail.items=[{id:'native',clientRequestId:sent.requestId,role:'user',kind:'userMessage',text:sent.text,timestamp:null}];
 expect(visibleCloudMessages([sent,other],threadId,[],detail)).toEqual([other]);
 expect(visibleCloudMessages([sent],threadId,[],{...detail,session:{...detail.session,id:'other'}})).toEqual([sent]);
});
it('keeps transient cloud delivery quiet and keeps failure inspectable',()=>{
 const html=renderToStaticMarkup(<CloudPendingMessages messages={[message('delivering')]} offline={false} onCancel={()=>{}}/>);
 expect(html).not.toContain('send-progress');expect(html).not.toMatch(/<span>正在交给 Codex/);
 const failed=renderToStaticMarkup(<CloudPendingMessages messages={[{...message('failed'),detail:'declined'}]} offline={false} onCancel={()=>{}}/>);
 expect(failed).toContain('未发送');expect(failed).toContain('declined');expect(failed).not.toContain('send-progress');
});
