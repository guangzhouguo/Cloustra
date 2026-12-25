import {afterEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {OfficeContentDraft} from '../src/client/office-content-client';
import {excelRange,sheetSnapshot,applySheetSuggestion} from '../src/client/sheet-live-assistance';
import {prepareWordAssistance,readWordAssistance} from '../src/server/uw/word-assistance';
import type {UwOfficeContent} from '../src/shared/uw-documents';
import type {SheetSuggestion} from '../src/shared/sheet-assistance';
const content:UwOfficeContent={kind:'xlsx',revision:4,notice:'',sections:[{id:'sheet:1',title:'预算',blocks:[{id:'sheet:1:cell:A1',address:'A1',text:'2',valueType:'number',style:{bold:true}},{id:'sheet:1:cell:B1',address:'B1',text:'原文',valueType:'string'}]},{id:'sheet:2',title:'其他表',blocks:[]}]};
const setup=()=>{const draft=new OfficeContentDraft(content),sheet=sheetSnapshot(content,draft,content.sections[0],'A1:B1'),captures=new Map([[sheet.id,sheet]]),proposal:SheetSuggestion={id:'change',type:'cells',snapshotId:sheet.id,title:'计算并标红',changes:sheet.cells.map(c=>({cellId:c.id,before:c.value,after:{...c.value,text:c.address==='A1'?'=2*3':'修改后',valueType:c.address==='A1'?'formula':'string',style:{...c.value.style,fontColor:'FF0000'}}}))};return {draft,sheet,captures,proposal};};
it('bounds and normalizes selected Excel ranges',()=>{expect(excelRange('d2:a1').name).toBe('A1:D2');expect(excelRange('XFD1048576').name).toBe('XFD1048576');for(const value of ['A1:A501','A0','XFE1','A1:B2:C3'])expect(()=>excelRange(value)).toThrow();});
it('applies a selected batch atomically while preserving unrelated input, with a guarded one-step undo',()=>{
 const {draft,captures,proposal}=setup(),unrelated={id:'sheet:2:cell:C3',address:'C3',text:'',valueType:'string' as const};draft.setText(unrelated,'用户继续输入');const stamp=applySheetSuggestion(content,draft,proposal,captures)!;
 expect(draft.changes().find(c=>c.id==='sheet:1:cell:A1')).toMatchObject({text:'=2*3',style:{fontColor:'FF0000'}});expect(draft.block(content.sections[0].blocks[0]).style).toMatchObject({bold:true,fontColor:'FF0000'});draft.undoIfCurrent(stamp);expect(draft.changes()).toEqual([{id:unrelated.id,text:'用户继续输入',valueType:'string'}]);
 const again=applySheetSuggestion(content,draft,proposal,captures)!;draft.setText(unrelated,'后续输入');expect(()=>draft.undoIfCurrent(again)).toThrow('后');expect(draft.block(unrelated).text).toBe('后续输入');
});
it('rejects overlapping edits, forged ranges and duplicate identities without partially applying a batch',()=>{
 const {draft,captures,proposal}=setup();draft.setText(content.sections[0].blocks[1],'用户修改');const before=draft.changes();expect(()=>applySheetSuggestion(content,draft,proposal,captures)).toThrow('都修改');expect(draft.changes()).toEqual(before);
 expect(()=>applySheetSuggestion(content,draft,{...proposal,changes:[{...proposal.changes[0],cellId:'sheet:2:cell:A1'}]},captures)).toThrow('选择范围');expect(()=>applySheetSuggestion(content,draft,{...proposal,changes:[proposal.changes[0],proposal.changes[0]]},captures)).toThrow();
});
let home:string|undefined;afterEach(async()=>{if(home)await rm(home,{recursive:true,force:true});home=undefined;});
it('validates AI cell results against the immutable selection and allows read-only analysis only in analysis mode',async()=>{
 home=await mkdtemp(join(tmpdir(),'sheet-assistance-'));const {sheet,proposal}=setup(),input={requestId:randomUUID(),revision:4,targetThreadId:randomUUID(),note:'红色并计算',paragraphs:[],sheet};
 expect(await prepareWordAssistance(home,input)).toContain('500');const put=(suggestions:unknown[])=>writeFile(join(home!,'output/result.json'),JSON.stringify({suggestions}));await put([proposal]);expect(await readWordAssistance(home)).toMatchObject({status:'ready',suggestions:[proposal]});
 await put([{...proposal,changes:[{...proposal.changes[0],before:{...proposal.changes[0].before,text:'伪造'} }]}]);await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
 await rm(home,{recursive:true,force:true});home=await mkdtemp(join(tmpdir(),'sheet-analysis-'));await prepareWordAssistance(home,{...input,requestId:randomUUID(),mode:'analyze'});await put([proposal]);await expect(readWordAssistance(home)).rejects.toMatchObject({status:422});
 const analysis={id:'analysis',type:'analysis',title:'计算说明',text:'解释公式含义。'};await put([analysis]);expect(await readWordAssistance(home)).toMatchObject({status:'ready',suggestions:[analysis]});
});
