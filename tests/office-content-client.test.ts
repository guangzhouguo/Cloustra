import { describe,it,expect } from 'vitest';
import type { UwDocument,UwOfficeContent } from '../src/shared/uw-documents';
import { OfficeContentDraft,cellValueType,excelAddress,excelColumn,validateOfficeContent } from '../src/client/office-content-client';

const content:UwOfficeContent={kind:'docx',revision:2,notice:'修改保留原文件',sections:[{id:'document',title:'正文',blocks:[{id:'p:1',text:'原文'}]}]};
const doc={originalKind:'docx',revision:2} as UwDocument;
describe('native Office content editing',()=>{
  it('rejects mismatched versions/kinds and duplicate block identities',()=>{
    expect(validateOfficeContent(content,doc)).toBe(content);
    for(const value of [{...content,revision:1},{...content,kind:'pptx'},{...content,sections:[...content.sections,...content.sections]}])expect(()=>validateOfficeContent(value as UwOfficeContent,doc)).toThrow();
  });
  it('keeps text changes tied to original blocks and reuses the exact save after a lost reply',()=>{
    const draft=new OfficeContentDraft(content),block=content.sections[0].blocks[0];
    expect(draft.dirty).toBe(false);draft.setText(block,'修改正文');expect(draft.dirty).toBe(true);
    expect(draft.saveRequest('first')).toEqual({requestId:'first',revision:2,changes:[{id:'p:1',text:'修改正文'}]});
    expect(draft.saveRequest('retry').requestId).toBe('first');draft.setText(block,'更新');expect(draft.saveRequest('second').requestId).toBe('second');
    draft.setText(block,'修改正文');expect(draft.saveRequest('ignored').requestId).toBe('first');
    draft.setText(block,'原文');expect(draft.dirty).toBe(false);expect(()=>draft.saveRequest('empty')).toThrow('没有修改');
  });
  it('preserves incomplete geometry input until save and bounds a PPT text shape',()=>{
    const block={id:'slide:1:shape:1',text:'标题',rect:{x:.1,y:.2,width:.5,height:.3}};
    const draft=new OfficeContentDraft({...content,kind:'pptx',sections:[{id:'slide:1',title:'第 1 页',blocks:[block]}]});
    draft.setRect(block,'width','');expect(draft.rect(block)?.width).toBe('');expect(()=>draft.changes()).toThrow('百分比');
    draft.setRect(block,'width','60');draft.setRect(block,'x','20');expect(draft.changes()).toEqual([{id:block.id,text:'标题',rect:{x:.2,y:.2,width:.6,height:.3}}]);
    draft.setRect(block,'x','90');expect(()=>draft.changes()).toThrow('超出页面');draft.reset();expect(draft.dirty).toBe(false);
  });
  it('stages an empty-cell edit with its sheet/address identity, formulas and numeric types',()=>{
    const draft=new OfficeContentDraft({...content,kind:'xlsx',sections:[{id:'sheet:1',title:'工作表 1',blocks:[]}]});
    const cell={id:'sheet:1:cell:C7',address:'C7',text:'',valueType:'string' as const};
    draft.setText(cell,'=SUM(A1:B6)');expect(draft.changes()).toEqual([{id:cell.id,text:'=SUM(A1:B6)',valueType:'formula'}]);
    draft.setText(cell,'12.5');expect(draft.changes()[0].valueType).toBe('number');draft.setText(cell,'0012');expect(draft.changes()[0].valueType).toBe('string');
    draft.setText(cell,'');expect(draft.dirty).toBe(false);
    expect(cellValueType('1e300')).toBe('number');expect(cellValueType('1e400')).toBe('string');
  });
  it('supports Excel column names and rejects addresses outside workbook limits',()=>{
    expect([1,26,27,702,703,16384].map(excelColumn)).toEqual(['A','Z','AA','ZZ','AAA','XFD']);
    expect(excelAddress(' xfd1048576 ')).toEqual({column:16384,row:1048576});
    for(const value of ['A0','XFE1','A1048577','A-1','A1:B2',''])expect(excelAddress(value)).toBeNull();
  });
  it('undoes and redoes edits across worksheets without losing cell types or the exact retry envelope',()=>{
    const a={id:'sheet:1:cell:A1',address:'A1',text:'2',valueType:'number' as const},b={id:'sheet:2:cell:A1',address:'A1',text:'Keep',valueType:'string' as const};
    const draft=new OfficeContentDraft({kind:'xlsx',revision:3,notice:'',sections:[{id:'sheet:1',title:'预算',blocks:[a]},{id:'sheet:2',title:'参考',blocks:[b]}]});
    draft.setText(a,'=2*4');draft.setText(b,'修改');const first=draft.saveRequest('first');
    draft.undo();expect(draft.block(b).text).toBe('Keep');expect(draft.block(a).valueType).toBe('formula');
    draft.undo();expect(draft.dirty).toBe(false);expect(draft.canRedo).toBe(true);
    draft.redo();draft.redo();expect(draft.saveRequest('retry')).toBe(first);
    draft.undo();draft.setText(b,'新修改');expect(draft.canRedo).toBe(false);expect(draft.block(b).text).toBe('新修改');
    draft.reset();expect(draft.dirty).toBe(false);expect(draft.canUndo).toBe(false);expect(draft.canRedo).toBe(false);
  });
  it('bounds batches and UTF-8 payload size before dispatching',()=>{
    const draft=new OfficeContentDraft({...content,kind:'xlsx',sections:[{id:'sheet:1',title:'Sheet',blocks:[]},{id:'document',title:'Text',blocks:[{id:'p:1',text:''}]}]});
    for(let i=0;i<501;i++)draft.setText({id:`sheet:1:cell:A${i+1}`,text:''},'x');expect(()=>draft.saveRequest('big')).toThrow('500');
    draft.reset();draft.setText({id:'p:1',text:''},'字'.repeat(155000));expect(()=>draft.saveRequest('bytes')).toThrow('分批保存');
  });
});
