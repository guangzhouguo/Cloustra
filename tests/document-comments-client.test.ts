import {describe,expect,it} from 'vitest';
import type {UwDocument,UwDocumentEdit,UwDocumentSave} from '../src/shared/uw-documents';
import {DocumentEdits,saveDocumentDraft} from '../src/client/uw-document-client';

const doc:UwDocument={id:'doc-a',threadId:'thread-a',name:'测试.pdf',kind:'pdf',pageCount:4,revision:0,sourcePath:'/tmp/test.pdf',downloadUrl:'/api/uw/codex/sessions/thread-a/documents/doc-a/download?revision=0'};
const highlight=(page=1):UwDocumentEdit=>({page,type:'highlight',rect:{x:.1,y:.2,width:.3,height:.1},color:'#ffe066'});
const ink=(page=1):UwDocumentEdit=>({page,type:'ink',points:[{x:.2,y:.1},{x:.6,y:.5},{x:.3,y:.7}],color:'#d24d43'});
const markedDoc=():UwDocument=>({...doc,revision:1,marks:[{id:crypto.randomUUID(),page:2,type:'highlight',rect:{x:.1,y:.2,width:.3,height:.1}}],comments:[]});

describe('document comments grouped by completed marking rounds',()=>{
  it('groups all current highlights and circles across pages, then begins a fresh group',()=>{
    const draft=new DocumentEdits(doc);draft.add(highlight());draft.add(ink(3));
    expect(draft.pendingMarks).toHaveLength(2);
    expect(draft.marks[1]).toMatchObject({page:3,type:'ink'});
    expect(draft.marks[1].rect.x).toBeCloseTo(.199);expect(draft.marks[1].rect.y).toBeCloseTo(.099);
    expect(draft.marks[1].rect.width).toBeCloseTo(.402);expect(draft.marks[1].rect.height).toBeCloseTo(.602);
    const ids=draft.marks.map(mark=>mark.id),first=draft.setComment('  请精简这些内容  ');
    expect(first).toMatchObject({text:'请精简这些内容',markIds:ids});expect(draft.pendingMarks).toEqual([]);
    draft.add(highlight(4));const second=draft.setComment('这里补充说明');
    expect(second.markIds).toEqual([draft.marks[2].id]);expect(first.markIds).not.toContain(second.markIds[0]);
    expect(draft.comments).toEqual([first,second]);expect(draft.changeCount).toBe(5);
  });
  it('editing an earlier comment changes only its text without capturing newer pending marks',()=>{
    const draft=new DocumentEdits(doc);draft.add(highlight());const first=draft.setComment('原意见');
    draft.add(ink(2));const pending=draft.pendingMarks;
    const edited=draft.setComment('修改意见',first.id);
    expect(edited).toEqual({...first,text:'修改意见'});expect(draft.pendingMarks).toEqual(pending);
    expect(draft.comments).toHaveLength(1);expect(draft.comments[0].markIds).toEqual(first.markIds);
  });
  it('undoing a completed comment restores its regions to the unfinished group',()=>{
    const draft=new DocumentEdits(doc);expect(draft.dirty).toBe(false);expect(draft.canUndo).toBe(false);
    draft.add(highlight());draft.add(ink(2));const pending=draft.pendingMarks;
    draft.setComment('合并意见');expect(draft.pendingMarks).toEqual([]);expect(draft.canUndo).toBe(true);
    draft.undo();expect(draft.comments).toEqual([]);expect(draft.pendingMarks).toEqual(pending);
    draft.undo();expect(draft.pendingMarks).toEqual([pending[0]]);draft.undo();expect(draft.dirty).toBe(false);expect(draft.canUndo).toBe(false);
  });
  it('can comment previously saved unassigned marks and saves comment-only changes',async()=>{
    const saved=markedDoc(),draft=new DocumentEdits(saved);expect(draft.pendingMarks).toEqual(saved.marks);
    const comment=draft.setComment('给刚才保存的高亮添加意见');expect(draft.items).toEqual([]);expect(draft.dirty).toBe(true);expect(draft.changeCount).toBe(1);
    let request:UwDocumentSave|undefined;
    const result=await saveDocumentDraft(draft,async(current,payload)=>{request=payload;return {...current,revision:2,comments:payload.comments};},()=> 'save-comment');
    expect(request).toMatchObject({revision:1,edits:[],comments:[comment]});expect(result.comments).toEqual([comment]);
    expect(draft.pendingMarks).toEqual([]);expect(draft.dirty).toBe(false);expect(draft.canUndo).toBe(false);expect(draft.marks).toEqual(saved.marks);
  });
  it('retains the exact comment group and explicit save request after a lost reply',async()=>{
    const draft=new DocumentEdits(markedDoc()),events:string[]=[];const comment=draft.setComment('请按这处修改');
    let first:UwDocumentSave|undefined;
    const save=async(current:UwDocument,request:UwDocumentSave)=>{events.push('save');if(!first){first=structuredClone(request);throw new Error('reply lost');}expect(request).toEqual(first);return {...current,revision:2,comments:request.comments};};
    await expect(saveDocumentDraft(draft,save,()=> 'save-a')).rejects.toThrow('reply lost');
    expect(draft.comments).toEqual([comment]);expect(draft.pendingMarks).toEqual([]);expect(events).toEqual(['save']);
    const saved=await saveDocumentDraft(draft,save,()=> 'save-b');expect(events).toEqual(['save','save']);expect(saved.comments).toEqual([comment]);expect(draft.dirty).toBe(false);
  });
  it('rejects a stale save reply after comment text changes and restores request identity on Undo',()=>{
    const draft=new DocumentEdits(markedDoc()),comment=draft.setComment('第一稿'),request=draft.saveRequest('first-save');
    draft.setComment('第二稿',comment.id);expect(()=>draft.saved({...draft.document,revision:2,comments:request.comments},request)).toThrow('已改变');
    expect(draft.comments[0].text).toBe('第二稿');expect(draft.saveRequest('second-save').requestId).toBe('second-save');
    draft.undo();expect(draft.saveRequest('third-save')).toEqual(request);expect(draft.comments[0].text).toBe('第一稿');
  });
  it('keeps region IDs stable through replacing a mark and rejects comments without a region or valid text',()=>{
    const draft=new DocumentEdits(doc);expect(()=>draft.setComment('无区域')).toThrow('高亮');draft.add(highlight());const id=draft.marks[0].id;
    expect(id).toMatch(/^[0-9a-f-]{36}$/i);draft.replace(0,{...highlight(),rect:{x:.3,y:.4,width:.2,height:.2}});expect(draft.marks[0].id).toBe(id);
    expect(()=>draft.setComment('   ')).toThrow('内容');expect(()=>draft.setComment('字'.repeat(4001))).toThrow('4000');
    expect(()=>draft.setComment('意见','missing')).toThrow('已改变');expect(draft.comments).toEqual([]);
    draft.setComment('原意见');expect(()=>draft.setComment('重复绑定')).toThrow('高亮');
  });
});
