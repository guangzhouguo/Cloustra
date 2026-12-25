import {expect,it} from 'vitest';
import {createToolWindowStore,type ToolWindowRequest} from '../src/client/tool-window-state';

const request=(threadId='session-a',computerBase=''):ToolWindowRequest=>({owner:{computerBase,threadId,sessionTitle:'原会话'},kind:'document',source:{documentId:'file-a'}});

it('deduplicates only the same computer/session/tool/source',()=>{
 const store=createToolWindowStore(),a=store.open(request());
 expect(store.open(request())).toBe(a);
 expect(store.open(request('session-b'))).not.toBe(a);
 expect(store.open(request('session-a','/computers/other'))).not.toBe(a);
 expect(store.open({...request(),kind:'document',source:{documentId:'file-b'}})).not.toBe(a);
 expect(store.open({owner:request().owner,kind:'magic-space'})).not.toBe(a);
 expect(store.getSnapshot()).toHaveLength(5);
});

it('never retargets an existing window when selection or caller-owned objects change',()=>{
 const store=createToolWindowStore(),value=request(),a=store.open(value);
 value.owner.threadId='changed-outside';
 if(value.kind==='document'&&value.source&&'documentId'in value.source)value.source.documentId='changed-outside';
 store.open(request('session-b'));
 expect(store.getSnapshot().find(item=>item.id===a)?.request).toEqual({owner:{computerBase:'',threadId:'session-a',sessionTitle:'原会话'},kind:'document',source:{documentId:'file-a'}});
});

it('retains the normal rectangle through maximize, restore and reopening within this page',()=>{
 const store=createToolWindowStore(),a=store.open(request()),rect={x:60,y:80,width:610,height:500};
 store.setGeometry(a,rect,false);store.setGeometry(a,rect,true);
 expect(store.getSnapshot()[0]).toMatchObject({rect,maximized:true});
 store.setGeometry(a,rect,false);store.remove(a);
 const reopened=store.open(request());
 expect(reopened).not.toBe(a);
 expect(store.getSnapshot()[0]).toMatchObject({rect,maximized:false});
 expect(createToolWindowStore().getSnapshot()).toEqual([]);
});

it('focuses without creating extra windows and releases subscriptions',()=>{
 const store=createToolWindowStore(),a=store.open(request()),b=store.open(request('session-b'));
 let changes=0;const unsubscribe=store.subscribe(()=>changes++);
 store.focus(a);
 expect(store.getSnapshot()).toHaveLength(2);
 expect(store.getSnapshot().find(item=>item.id===a)!.z).toBeGreaterThan(store.getSnapshot().find(item=>item.id===b)!.z);
 const snapshot=store.getSnapshot();store.focus(a);
 expect(store.getSnapshot()).toBe(snapshot);
 expect(changes).toBe(1);
 unsubscribe();store.remove(a);expect(changes).toBe(1);
});

it('switches document tabs without replacing their owners or entries and returns to the last document on close',()=>{
 const store=createToolWindowStore(),a=store.open(request()),b=store.open(request('session-b'));
 store.setDocumentTab(a,'a.docx',true);store.setDocumentTab(b,'b.docx',false);
 expect(store.getSnapshot().find(entry=>entry.id===a)?.documentTab).toEqual({title:'a.docx',dirty:true,active:false});
 store.selectDocumentTab(null);store.setDocumentTab(a,'a.docx',false);
 expect(store.getSnapshot().some(entry=>entry.documentTab?.active)).toBe(false);
 store.open(request());expect(store.getSnapshot().find(entry=>entry.id===a)?.documentTab?.active).toBe(true);
 store.remove(a);expect(store.getSnapshot()[0]).toMatchObject({id:b,request:{owner:{threadId:'session-b'}},documentTab:{active:true}});
 store.remove(b);expect(store.getSnapshot()).toEqual([]);
});

it('returns to the opening session and keeps other session panels and the document draft',()=>{
 const store=createToolWindowStore(),visited:string[]=[];
 let location='办公室';
 store.captureSessionReturn=owner=>{const source=location;return ()=>visited.push(source+' '+owner.threadId);};
 const owner=request().owner,space=store.open({kind:'magic-space',owner});
 const other=store.open({kind:'uw',owner:request('session-b').owner});
 const doc=store.open({kind:'document',source:{documentId:'file-a'},owner,sessionTab:true});
 store.setDocumentTab(doc,'阅读.pdf',true);
 location='项目';
 store.returnToSession(doc);
 expect(visited).toEqual(['办公室 session-a']);
 expect(store.getSnapshot().find(entry=>entry.id===space)?.shelved).toBe(true);
 expect(store.getSnapshot().find(entry=>entry.id===other)?.shelved).toBeUndefined();
 expect(store.getSnapshot().find(entry=>entry.id===doc)?.documentTab).toMatchObject({active:false,dirty:true});
 store.open({kind:'magic-space',owner});
 expect(store.getSnapshot().find(entry=>entry.id===space)?.shelved).toBe(false);
});

it('keeps geometry and display placement changes scoped to their original owner',()=>{
 const store=createToolWindowStore(),a=store.open(request());store.open(request('session-b'));
 store.setGeometry(a,{x:0,y:0,width:320,height:640},false);store.setPlacement(a,'detached');
 expect(store.getSnapshot().find(item=>item.id===a)?.request.owner.threadId).toBe('session-a');
 expect(store.getSnapshot().find(item=>item.id!==a)?.placement).toBe('inline');
});
