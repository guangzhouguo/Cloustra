import {afterEach,expect,it,vi} from 'vitest';
import type {CodexDelivery} from '../src/shared/codex-sync';
import {createToolWindowStore} from '../src/client/tool-window-state';
import {workspaceSessionDrafts} from '../src/client/workspace-session-drafts';
import {captureWorkspace} from '../src/client/update-workspace';

const watch=vi.hoisted(()=>vi.fn());
vi.mock('../src/client/workspace-live-client',()=>({watchWorkspaceLive:watch}));
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();watch.mockReset();});

function fixture(){
 vi.stubGlobal('window',{location:new URL('http://127.0.0.1/')});
 vi.stubGlobal('document',{querySelector:()=>null,querySelectorAll:()=>[]});
 const drafts=workspaceSessionDrafts().current,store=createToolWindowStore();
 const threadId=crypto.randomUUID(),requestId=crypto.randomUUID(),time='2026-12-10T01:00:00Z';
 const receipt:CodexDelivery={id:crypto.randomUUID(),threadId,requestId,text:'submitted',turnId:'one',
  status:'running',createdAt:time,updatedAt:time,error:null};
 drafts.edit(threadId,receipt.text);
 const sent=drafts.begin(threadId,requestId);drafts.present(sent);drafts.accept(sent,receipt);
 drafts.edit('foreground','keep this');
 const stop=vi.fn(),completed:CodexDelivery={...receipt,status:'completed',updatedAt:'2026-12-10T01:00:01Z'};
 const reply=(rows:CodexDelivery[])=>watch.mockImplementationOnce((_target,_cursor,receive)=>{
  queueMicrotask(()=>receive({cursor:'next',value:rows}));return stop;
 });
 return {drafts,threadId,requestId,completed,reply,stop,capture:()=>captureWorkspace(store)};
}

it('uses only the exact completed local receipt of a background session and preserves newer unsent text',async()=>{
 const {drafts,threadId,requestId,completed,reply,stop,capture}=fixture();
 drafts.edit(threadId,'next message');
 reply([completed]);
 const saved=await capture();
 expect(saved.texts).toEqual([[threadId,'next message'],['foreground','keep this']]);
 expect(JSON.stringify(saved)).not.toContain('submitted');
 expect(watch).toHaveBeenCalledOnce();
 expect(watch.mock.calls[0][0]).toEqual({kind:'deliveries',id:threadId,requestIds:[requestId]});
 expect(stop).toHaveBeenCalledOnce();
 // The check did not consume the application's normal reconciliation state.
 expect(drafts.updateTexts()).toBeNull();
 drafts.reconcile(threadId,[completed]);
 expect(drafts.updateTexts()).toEqual(saved.texts);
});

it('rejects missing, mismatched, stale, unconfirmed or failed receipts and retains pending work',async()=>{
 const {drafts,completed,reply,capture}=fixture();
 for(const change of [{id:'cloud:other'},{id:'other'},{threadId:'other'},{requestId:'other'},{turnId:'other'},
  {turnId:null},{updatedAt:'2026-12-09T00:00:00Z'},{text:'other'},{attachmentIds:['different']},
  {status:'running'},{status:'failed'},{status:'delivery_unknown'},{status:'cancelled'}] satisfies Partial<CodexDelivery>[]){
  reply([{...completed,...change}]);
  await expect(capture()).rejects.toThrow();
 }
 await expect(capture()).rejects.toThrow();
 drafts.begin('foreground',crypto.randomUUID());
 reply([completed]);
 await expect(capture()).rejects.toThrow();
 expect(drafts.get('foreground')).toMatchObject({text:'keep this',pending:true});
});

it('does not authorize a restart if an upload begins while the old session is being checked',async()=>{
 const {drafts,completed,reply,capture}=fixture();
 reply([completed]);
 const checking=capture();
 drafts.beginFileUpload('foreground',{id:'file',name:'example.txt'});
 await expect(checking).rejects.toThrow();
 expect(drafts.get('foreground').files).toHaveLength(1);
});

it('bounds the one-shot receipt read and rejects a delayed result after the delivery has changed',async()=>{
 vi.useFakeTimers();
 const {drafts,threadId,completed,reply,stop,capture}=fixture();
 watch.mockReturnValueOnce(stop);
 const timeout=expect(capture()).rejects.toThrow();
 await vi.advanceTimersByTimeAsync(2000);
 await timeout;
 expect(stop).toHaveBeenCalledOnce();
 reply([completed]);
 const stale=capture();
 drafts.reconcile(threadId,[{...completed,status:'running',updatedAt:'2026-12-10T01:00:02Z'}]);
 await expect(stale).rejects.toThrow();
 expect(drafts.updateTexts()).toBeNull();
});
