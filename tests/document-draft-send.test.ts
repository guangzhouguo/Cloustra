import {expect,it} from 'vitest';
import {DocumentEdits,PendingDocumentSends,documentSendRequest,validateDocumentPage} from '../src/client/uw-document-client';
import type {UwDocument} from '../src/shared/uw-documents';
const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',first='33333333-3333-4333-8333-333333333333',second='44444444-4444-4444-8444-444444444444';
const doc:UwDocument={id,threadId:thread,name:'image.png',kind:'image',pageCount:1,revision:2,backgroundRevision:0,sourcePath:'/image.png',downloadUrl:'',documentFormat:'ink-v1',ink:{version:1,objects:[]}};
it('tracks a draft frame through undo and never reuses a pending send for different annotations',()=>{
 const draft=new DocumentEdits(doc),original=draft.snapshotKey;expect(typeof original).toBe('string');
 draft.add({type:'ink',page:1,points:[{x:.1,y:.1},{x:.8,y:.1}]});const changed=draft.snapshotKey;expect(changed).not.toBe(original);
 draft.undo();expect(draft.snapshotKey).toBe(original);draft.redo();expect(draft.snapshotKey).toBe(changed);
 const snapshot=draft.snapshot(),pending=documentSendRequest(null,2,'Review',()=>first,false,changed);expect(pending.draftKey).toBe(changed);
 expect(documentSendRequest(pending,2,'later note',()=>second,false,changed)).toBe(pending);
 expect(()=>documentSendRequest(pending,2,'later note',()=>second,false,original)).toThrow('核对');
 expect(draft.saveRequest(second).requestId).toBe(second);expect(draft.dirty).toBe(true);snapshot.ink!.objects.length=0;expect(draft.objects).toHaveLength(1);
 expect(documentSendRequest(pending,2,'New review',()=>second,true,original).requestId).toBe(second);
});
it('retains only the small draft identity across reload so an empty replacement draft cannot resend it',()=>{
 const values=new Map<string,string>(),storage={getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{values.set(k,v);},removeItem:(k:string)=>{values.delete(k);}};
 const key=`${thread}:${id}:2`,attempt={requestId:first,revision:2,note:'Review',draftKey:second};
 new PendingDocumentSends(()=>storage).set(key,attempt);expect(new PendingDocumentSends(()=>storage).get(key)).toEqual(attempt);
 expect([...values.values()].join('')).not.toContain('points');
});
it('accepts the immutable shared background without treating the annotation revision as a new image',()=>{
 const page={page:1,width:3200,height:1800,blocks:[],imageUrl:`/api/uw/codex/sessions/${thread}/documents/${id}/background/pages/1/image?revision=0`};
 expect(validateDocumentPage(page,doc,1,false,true)).toBe(page);
 expect(()=>validateDocumentPage({...page,imageUrl:page.imageUrl.replace('revision=0','revision=1')},doc,1,false,true)).toThrow();
});
