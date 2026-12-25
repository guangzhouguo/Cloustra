import type {OfficeCellStyle} from '../shared/office-format';
import type { UwDocument,UwDocumentRect,UwOfficeBlock,UwOfficeChange,UwOfficeContent,UwOfficeSave } from '../shared/uw-documents';

export function validateOfficeContent(content:UwOfficeContent,doc:UwDocument):UwOfficeContent {
  if(!content||content.kind!==doc.originalKind||content.revision!==doc.revision||!Array.isArray(content.sections)||content.sections.some(section=>!section||typeof section.id!=='string'||typeof section.title!=='string'||!Array.isArray(section.blocks)||section.blocks.some(block=>!block||typeof block.id!=='string'||typeof block.text!=='string')))throw new Error('文件内容与当前版本不一致，请重新打开。');
  const ids=content.sections.flatMap(section=>section.blocks.map(block=>block.id));
  if(new Set(ids).size!==ids.length)throw new Error('文件内容记录重复，请重新打开。');
  return content;
}
export function excelColumn(number:number):string {let name='';for(let value=number;value>0;value=Math.floor((value-1)/26))name=String.fromCharCode(65+(value-1)%26)+name;return name;}
export function excelAddress(value:string):{row:number;column:number}|null {
  const match=/^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(value.trim().toUpperCase());if(!match)return null;
  const column=[...match[1]].reduce((total,char)=>total*26+char.charCodeAt(0)-64,0),row=Number(match[2]);
  return column<=16384&&row<=1048576?{row,column}:null;
}
export function cellValueType(text:string):UwOfficeChange['valueType'] {
  if(text.startsWith('='))return 'formula';
  return /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(text)&&Number.isFinite(Number(text))?'number':'string';
}
type RectFields=Record<keyof UwDocumentRect,string>;
const fields=(rect:UwDocumentRect):RectFields=>Object.fromEntries(Object.entries(rect).map(([key,value])=>[key,String(Math.round(value*100000)/1000)])) as RectFields;
/** Native content changes retain stable IDs and a stable request across uncertain replies. */
export class OfficeContentDraft {
  private original=new Map<string,UwOfficeBlock>();
  private values=new Map<string,UwOfficeChange>();
  private positions=new Map<string,RectFields>();
  private attempts=new Map<string,UwOfficeSave>();
  private history:{before:Map<string,UwOfficeChange>;after:Map<string,UwOfficeChange>}[]=[];
  private version=0;
  private cursor=0;
  constructor(readonly content:UwOfficeContent){for(const section of content.sections)for(const block of section.blocks)this.original.set(block.id,block);}
  block(block:UwOfficeBlock):UwOfficeBlock{return {...block,...this.values.get(block.id)};}
  setText(block:UwOfficeBlock,text:string){
    const valueType=this.content.kind==='xlsx'?cellValueType(text):block.valueType,current=this.block(block);
    if(current.text===text&&current.valueType===valueType)return;
    const next={...current,id:block.id,text,...(valueType?{valueType}:{})};
    this.applyBatch([next]);
  }
  applyBatch(changes:UwOfficeChange[]){
    if(new Set(changes.map(c=>c.id)).size!==changes.length||changes.length>500)throw Error('同一批修改重复或超过 500 个单元格。');
    for(const change of changes)if(!this.original.has(change.id)&&!(this.content.kind==='xlsx'&&this.content.sections.some(s=>change.id.startsWith(s.id+':cell:'))&&excelAddress(change.id.split(':cell:')[1]??'')))throw Error('修改位置不属于当前文件。');
    const before=new Map(this.values);for(const change of changes)this.values.set(change.id,{...this.values.get(change.id),...change,...(change.style?{style:{...this.original.get(change.id)?.style,...this.values.get(change.id)?.style,...change.style}}:{})});
    this.history=this.history.slice(0,this.cursor);this.history.push({before,after:new Map(this.values)});if(this.history.length>100)this.history.shift();this.cursor=this.history.length;return ++this.version;
  }
  setStyle(block:UwOfficeBlock,style:OfficeCellStyle){const current=this.block(block);return this.applyBatch([{...current,id:block.id,text:current.text,style:{...current.style,...style}}]);}
  undoIfCurrent(version:number){if(version!==this.version)throw Error('你在此后还有修改，请使用逐步撤销以保留后续输入。');this.undo();}
  get changeVersion(){return this.version;}

  get canUndo(){return this.cursor>0;}
  get canRedo(){return this.cursor<this.history.length;}
  undo(){if(!this.canUndo)return;const value=this.history[--this.cursor];this.values=new Map(value.before);this.version++;}
  redo(){if(!this.canRedo)return;const value=this.history[this.cursor++];this.values=new Map(value.after);this.version++;}
  rect(block:UwOfficeBlock):RectFields|null {return block.rect?this.positions.get(block.id)??fields(block.rect):null;}
  setRect(block:UwOfficeBlock,key:keyof UwDocumentRect,value:string){const rect=this.rect(block);if(rect)this.positions.set(block.id,{...rect,[key]:value});}
  private changed(id:string){const original=this.original.get(id),value=this.values.get(id);return !!value&&(value.text!==(original?.text??'')||value.valueType!==(original?.valueType??(this.content.kind==='xlsx'?'string':undefined))||JSON.stringify(value.style??{})!==JSON.stringify(original?.style??{}))||!!this.positions.get(id)&&JSON.stringify(this.positions.get(id))!==JSON.stringify(original?.rect?fields(original.rect):null);}
  get dirty(){return [...new Set([...this.values.keys(),...this.positions.keys()])].some(id=>this.changed(id));}
  reset(){this.values.clear();this.positions.clear();this.attempts.clear();this.history=[];this.cursor=0;this.version++;}
  changes():UwOfficeChange[] {
    return [...new Set([...this.values.keys(),...this.positions.keys()])].filter(id=>this.changed(id)).map(id=>{
      const original=this.original.get(id),value=this.values.get(id)??original!;
      const style=Object.fromEntries(Object.entries(value.style??{}).filter(([key,val])=>val!==(original?.style as Record<string,unknown>|undefined)?.[key])) as OfficeCellStyle;
      const result:UwOfficeChange={id,text:value.text,...(value.valueType?{valueType:value.valueType}:{}),...(Object.keys(style).length?{style}:{})};
      const position=this.positions.get(id);if(position){const rect={} as UwDocumentRect;for(const key of ['x','y','width','height'] as const){const raw=position[key].trim(),number=Number(raw);if(!raw||!Number.isFinite(number)||number<0||number>100||(key==='width'||key==='height')&&number===0)throw new Error('位置和尺寸请输入 0–100 的百分比，宽高必须大于 0。');rect[key]=number/100;}if(rect.x+rect.width>1.00001||rect.y+rect.height>1.00001)throw new Error('文字框超出页面，请调整位置或尺寸。');result.rect=rect;}
      return result;
    });
  }
  saveRequest(requestId:string):UwOfficeSave {
    const changes=this.changes();if(!changes.length)throw new Error('还没有修改内容。');
    if(changes.length>500)throw new Error('本次最多保存 500 处修改，请分批编辑。');
    const key=JSON.stringify(changes),remembered=this.attempts.get(key);if(remembered)return remembered;
    const request={requestId,revision:this.content.revision,changes};if(new TextEncoder().encode(JSON.stringify(request)).length>450*1024)throw new Error('本次修改内容过多，请分批保存。');this.attempts.set(key,request);return request;
  }
}
