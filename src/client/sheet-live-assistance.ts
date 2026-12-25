import {sheetSuggestionSchema,type SheetContext} from '../shared/sheet-assistance';
import type {UwOfficeBlock,UwOfficeContent,UwOfficeChange} from '../shared/uw-documents';
import type {WordSuggestion} from '../shared/word-assistance';
import {excelAddress,excelColumn,type OfficeContentDraft} from './office-content-client';
export function excelRange(value:string){const [a,b,...rest]=value.trim().toUpperCase().split(':'),start=excelAddress(a??''),end=excelAddress(b??a??'');if(!start||!end||rest.length)throw Error('请输入有效范围，例如 A1 或 A1:D10。');const top=Math.min(start.row,end.row),bottom=Math.max(start.row,end.row),left=Math.min(start.column,end.column),right=Math.max(start.column,end.column);if((bottom-top+1)*(right-left+1)>500)throw Error('一次 AI 修改最多选择 500 个单元格。');return {top,bottom,left,right,name:`${excelColumn(left)}${top}`+(top!==bottom||left!==right?`:${excelColumn(right)}${bottom}`:'')};}
export function sheetBlock(section:UwOfficeContent['sections'][number],address:string):UwOfficeBlock{return section.blocks.find(b=>b.address===address)??{id:section.id+':cell:'+address,address,text:'',valueType:'string',style:{}};}
const valueOf=(block:UwOfficeBlock)=>({text:block.text,valueType:block.valueType??'string' as const,style:block.style??{}});
const same=(a:ReturnType<typeof valueOf>,b:ReturnType<typeof valueOf>)=>a.text===b.text&&a.valueType===b.valueType&&JSON.stringify(Object.entries(a.style).sort())===JSON.stringify(Object.entries(b.style).sort());
export function sheetSnapshot(content:UwOfficeContent,draft:OfficeContentDraft,section:UwOfficeContent['sections'][number],selection:string):SheetContext{
 const range=excelRange(selection),cells:SheetContext['cells']=[];for(let row=range.top;row<=range.bottom;row++)for(let col=range.left;col<=range.right;col++){const address=excelColumn(col)+row,block=draft.block(sheetBlock(section,address));cells.push({id:block.id,address,value:valueOf(block)});}
 return {id:crypto.randomUUID(),sectionId:section.id,title:section.title,range:range.name,worksheets:content.sections.map(s=>({id:s.id,title:s.title})),cells};
}
export function applySheetSuggestion(content:UwOfficeContent,draft:OfficeContentDraft,input:WordSuggestion,captures:Map<string,SheetContext>){
 const suggestion=sheetSuggestionSchema.parse(input),snapshot=captures.get(suggestion.snapshotId);if(!snapshot)throw Error('编辑器已重新打开或快照已过期，请重新发送要求。');
 const section=content.sections.find(s=>s.id===snapshot.sectionId);if(!section)throw Error('工作表已变化，请重新发送要求。');const baseline=new Map(snapshot.cells.map(c=>[c.id,c.value])),changes:UwOfficeChange[]=[];
 for(const change of suggestion.changes){const cell=snapshot.cells.find(c=>c.id===change.cellId);if(!cell||!same(baseline.get(change.cellId)!,change.before))throw Error('修改超出了发送时的选择范围。');const current=valueOf(draft.block(sheetBlock(section,cell.address)));if(same(current,change.after))continue;if(!same(current,change.before))throw Error(`你与 AI 都修改了 ${section.title}!${cell.address}，本批修改已暂停，当前输入保留。`);changes.push({id:change.cellId,...change.after,style:{...current.style,...change.after.style}});}
 return changes.length?draft.applyBatch(changes):null;
}
