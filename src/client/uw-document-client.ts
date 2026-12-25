import {MAX_DOCUMENT_REVISION} from '../shared/document-history';
import {DocumentInkFilter,simplifyInk,smoothInkPoint,taperedInk,type DocumentPen} from './document-ink';
import { computerStorageKey } from './computer-scope';
import { createContext } from 'react';
import type { UwDocument,UwDocumentObject,UwDocumentComment,UwDocumentEdit,UwDocumentMark,UwDocumentPage,UwDocumentPageSize,UwDocumentPoint,UwDocumentRect,UwDocumentSave,UwDocumentDraft } from '../shared/uw-documents';
import type { CodexDelivery } from '../shared/codex-sync';
import { ApiResponseError } from './api';

export type UwDocumentSource={path:string}|{url:string}|{documentId:string}|null;
export const UwDocumentScope=createContext<string|null>(null);
export const UW_DOCUMENT_OPEN='butler-uw-document-open';
export function openUwDocument(threadId:string,source:UwDocumentSource=null,options:{followSource?:boolean}={}) {
  window.dispatchEvent(new CustomEvent(UW_DOCUMENT_OPEN,{detail:{threadId,source,...options}}));
}
export const documentBase=(threadId:string,id?:string)=>`/api/uw/codex/sessions/${encodeURIComponent(threadId)}/documents${id?`/${encodeURIComponent(id)}`:''}`;
export const documentReadBase=(doc:UwDocument,preview=false)=>preview?`${documentBase(doc.threadId)}/previews/${encodeURIComponent(doc.id)}`:documentBase(doc.threadId,doc.id);
export function documentMutationFailure(error:unknown,alreadyUncertain=false):'rejected'|'uncertain' {
  // A later rejection cannot disprove that an earlier reply was lost after acceptance.
  if(alreadyUncertain)return 'uncertain';
  return error instanceof ApiResponseError&&error.status>=400&&error.status<500&&error.status!==408?'rejected':'uncertain';
}
export function visibleDocumentPage(scroller:HTMLElement|null|undefined){
  if(!scroller)return;
  const bounds=scroller.getBoundingClientRect();
  let best=0,selected:number|undefined;
  for(const page of scroller.querySelectorAll<HTMLElement>('[data-document-page]')){
    const rect=page.getBoundingClientRect(),number=Number(page.dataset.documentPage);
    const visible=Math.min(bounds.bottom,rect.bottom)-Math.max(bounds.top,rect.top);
    if(visible>best&&Number.isSafeInteger(number)&&number>0){best=visible;selected=number;}
  }
  return selected;
}

export interface DocumentSendAttempt {requestId:string;revision:number;note:string;focusPage?:number;handedOff?:true;draftKey?:string}
/** Called only by an explicit Send action; unresolved replies retain their exact request. */
export function documentSendRequest(previous:DocumentSendAttempt|null,revision:number,note:string,newId:()=>string=()=>crypto.randomUUID(),confirmedOutcome=false,draftKey?:string,focusPage?:number):DocumentSendAttempt {
  if(previous&&!previous.handedOff&&!confirmedOutcome){
    if(previous.revision!==revision||previous.draftKey!==draftKey)throw new Error('上次发送仍待核对，请先核对原版本和批注的发送结果。');
    return previous;
  }
  return {requestId:newId(),revision,note:note.trim(),...(focusPage?{focusPage}:{}),...(draftKey?{draftKey}:{})};
}
type PendingStorage=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Only a small request envelope is kept per tab; file bytes and auth never enter storage. */
export class PendingDocumentSends {
  private values=new Map<string,DocumentSendAttempt>();
  constructor(private storage:()=>PendingStorage=()=>sessionStorage){}
  private key(value:string) {const [threadId,id,revision,...extra]=value.split(':');return !extra.length&&uuidPattern.test(threadId??'')&&uuidPattern.test(id??'')&&/^(?:0|[1-9][0-9]*)$/.test(revision??'')&&Number(revision)<=MAX_DOCUMENT_REVISION?`butler:uw-document-send:v1:${value}`:null;}
  get(key:string):DocumentSendAttempt|undefined {
    const cached=this.values.get(key);if(cached)return cached;
    const storageKey=this.key(key);if(!storageKey)return;
    try{const value:unknown=JSON.parse(this.storage().getItem(computerStorageKey(storageKey))??'null');if(value&&typeof value==='object'){
      const item=value as DocumentSendAttempt;
      if(uuidPattern.test(item.requestId??'')&&Number.isSafeInteger(item.revision)&&item.revision===Number(key.split(':')[2])&&typeof item.note==='string'&&item.note.length<=12000&&(item.focusPage===undefined||Number.isSafeInteger(item.focusPage)&&item.focusPage>0)&&(item.draftKey===undefined||uuidPattern.test(item.draftKey))){const envelope:DocumentSendAttempt={requestId:item.requestId,revision:item.revision,note:item.note,...(item.focusPage?{focusPage:item.focusPage}:{}),...(item.handedOff===true?{handedOff:true}:{}),...(item.draftKey?{draftKey:item.draftKey}:{})};this.values.set(key,envelope);return envelope;}
    }}catch{/* Private mode or damaged local metadata cannot break the editor. */}
  }
  set(key:string,value:DocumentSendAttempt) {
    const envelope:DocumentSendAttempt={requestId:value.requestId,revision:value.revision,note:value.note,...(value.focusPage?{focusPage:value.focusPage}:{}),...(value.handedOff===true?{handedOff:true}:{}),...(value.draftKey?{draftKey:value.draftKey}:{})};this.values.set(key,envelope);
    const storageKey=this.key(key);if(!storageKey||value.note.length>12000)return;
    try{this.storage().setItem(computerStorageKey(storageKey),JSON.stringify(envelope));}catch{/* The current page still keeps the same request. */}
  }
  delete(key:string) {this.values.delete(key);const storageKey=this.key(key);if(storageKey)try{this.storage().removeItem(computerStorageKey(storageKey));}catch{/* A remaining record will be reconciled by its original request ID. */}}
}
export function documentDeliveryState(result:CodexDelivery,threadId:string,requestId:string):'accepted'|'queued'|'submitted'|'pending'|'failed' {
  if(typeof result.id!=='string'||!result.id||result.threadId!==threadId||result.requestId!==requestId)throw new Error('发送结果与当前文件会话不匹配。');
  if(typeof result.turnId==='string'&&result.turnId.trim().length>0&&result.turnId.length<=4096&&!/[\u0000-\u001f\u007f]/u.test(result.turnId))return 'accepted';
  if(['accepted','running','completed'].includes(result.status))return 'accepted';
  if(result.status==='queued'&&result.queueId)return 'queued';
  if(['submitting','delivery_unknown','queued'].includes(result.status))return 'submitted';
  if(['failed','cancelled','interrupted'].includes(result.status))return 'failed';
  return 'pending';
}
export function validateDocument(value:UwDocument,threadId:string,id?:string):UwDocument {
  if(!value||value.threadId!==threadId||(id&&value.id!==id)||!value.id||!['pdf','image','file'].includes(value.kind)||!Number.isSafeInteger(value.pageCount)||value.pageCount<(value.kind==='file'?0:1)||!Number.isSafeInteger(value.revision)||value.revision<0||value.backgroundRevision!==undefined&&(!Number.isSafeInteger(value.backgroundRevision)||value.backgroundRevision<0||value.backgroundRevision>value.revision))throw new Error('文件与当前会话不匹配，请重新打开。');
  return value;
}
export function documentAssetUrl(url:string|undefined,doc:UwDocument,preview=false):string|null {
  const base=documentReadBase(doc,preview);
  if(typeof url!=='string'||!url.startsWith(`${base}/`))return null;
  const tail=url.slice(base.length);
  return new RegExp(`^/(?:download|pages/[1-9][0-9]*/image)\\?revision=${doc.revision}$`).test(tail)?url:null;
}
export function documentReadRevision(doc:UwDocument,background=false){return background?doc.backgroundRevision??doc.revision:doc.revision;}
export function validateDocumentPage(page:UwDocumentPage,doc:UwDocument,number:number,preview=false,background=false):UwDocumentPage {
  if(!page||page.page!==number||!Number.isFinite(page.width)||page.width<=0||!Number.isFinite(page.height)||page.height<=0||!Array.isArray(page.blocks)||page.imageUrl!==`${documentReadBase(doc,preview)}/${background?'background/':''}pages/${number}/image?revision=${documentReadRevision(doc,background)}`)throw new Error('文件页面与当前版本不匹配，请重新载入。');
  return page;
}
export function validateDocumentPageSizes(value:unknown,doc:UwDocument):UwDocumentPageSize[] {
  const pages=(value as {pages?:UwDocumentPageSize[]}|null)?.pages;
  if(!Array.isArray(pages)||pages.length!==doc.pageCount||pages.some((page,index)=>!page||page.page!==index+1||!Number.isFinite(page.width)||page.width<=0||!Number.isFinite(page.height)||page.height<=0))throw new Error('页面尺寸暂不可用，请重试。');
  return pages;
}
/** One observer watches all lightweight placeholders; far pages do not request images. */
export function watchDocumentPages(root:HTMLElement,onNear:(pages:Array<{page:number;near:boolean}>)=>void):()=>void {
  const nodes=[...root.querySelectorAll<HTMLElement>('[data-document-page]')];
  if(typeof IntersectionObserver!=='undefined'){
    const observer=new IntersectionObserver(entries=>onNear(entries.map(entry=>({page:Number((entry.target as HTMLElement).dataset.documentPage),near:entry.isIntersecting}))),{root,rootMargin:'800px 0px'});
    nodes.forEach(node=>observer.observe(node));return()=>observer.disconnect();
  }
  const check=()=>{const bounds=root.getBoundingClientRect();onNear(nodes.map(node=>{const rect=node.getBoundingClientRect();return {page:Number(node.dataset.documentPage),near:rect.bottom>=bounds.top-800&&rect.top<=bounds.bottom+800};}));};
  root.addEventListener('scroll',check,{passive:true});window.addEventListener('resize',check);check();
  return()=>{root.removeEventListener('scroll',check);window.removeEventListener('resize',check);};
}
const unit=(n:number)=>Math.min(1,Math.max(0,n));
export function documentPoint(clientX:number,clientY:number,rect:{left:number;top:number;width:number;height:number}):UwDocumentPoint {
  return {x:unit((clientX-rect.left)/Math.max(1,rect.width)),y:unit((clientY-rect.top)/Math.max(1,rect.height))};
}
export function documentRect(a:UwDocumentPoint,b:UwDocumentPoint):UwDocumentRect {
  return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.round(Math.abs(a.x-b.x)*1e6)/1e6,height:Math.round(Math.abs(a.y-b.y)*1e6)/1e6};
}
export type DocumentTool='view'|'ink'|'highlight'|'erase'|'select'|'lasso'|'rect'|'text';
/** A stroke owns its original page/tool/color until committed or cancelled. */
export class DocumentDrawing {
  private current:{filter?:DocumentInkFilter;pointerId:number;page:number;type:'ink'|'highlight';color:string;pen?:DocumentPen;size?:{width:number;height:number};start:UwDocumentPoint;points:UwDocumentPoint[]}|null=null;
  matches(pointerId:number){return this.current?.pointerId===pointerId;}
  begin(pointerId:number,page:number,type:'ink'|'highlight',color:string,start:UwDocumentPoint,pen?:DocumentPen,size?:{width:number;height:number},time?:number):UwDocumentEdit|null {
    if(this.current)return null;
    if(![start.x,start.y].every(Number.isFinite)||start.width!==undefined&&!Number.isFinite(start.width))return null;
    this.current={filter:pen&&size&&time!==undefined?new DocumentInkFilter(start,size,pen,time):undefined,pointerId,page,type,color,pen:pen?{...pen}:undefined,size,start:{...start},points:[{...start}]};return this.move(pointerId,start);
  }
  move(pointerId:number,point:UwDocumentPoint):UwDocumentEdit|null {
    this.sample(pointerId,point);return this.preview(pointerId);
  }
  /** Collect coalesced samples without rebuilding the entire stroke each time. */
  sample(pointerId:number,point:UwDocumentPoint,endpoint=false,time?:number):UwDocumentPoint|undefined {
    const current=this.current;if(!current||current.pointerId!==pointerId||![point.x,point.y].every(Number.isFinite)||point.width!==undefined&&!Number.isFinite(point.width))return;
    const last=current.points.at(-1)!;
    const next=current.filter&&time!==undefined?current.filter.sample(point,time):current.pen&&current.size&&!endpoint?smoothInkPoint(last,point,current.size,current.pen):{...point};
    if(last.x===next.x&&last.y===next.y)return;
    if(current.points.length>=2000&&current.pen){
      // Preserve the complete gesture instead of stretching a single tail from
      // sample 2000 to the release point on a long Pencil stroke.
      current.points=current.points.filter((_,index)=>index%2===0||index===current.points.length-1);
    }
    if(current.points.length<2000)current.points.push(next);else current.points[current.points.length-1]=next;
    return next;
  }
  preview(pointerId:number):UwDocumentEdit|null {
    const current=this.current;if(!current||current.pointerId!==pointerId)return null;
    return current.type==='ink'?{page:current.page,type:'ink',color:current.color,...(current.pen?{strokeWidth:current.pen.width}:{}),points:current.pen&&current.size?taperedInk(current.points,current.size.width,current.size.height,current.pen):current.points.map(value=>({...value}))}:{page:current.page,type:'highlight',color:current.color,rect:documentRect(current.start,current.points.at(-1)!)};
  }
  finish(pointerId:number,point:UwDocumentPoint,page:number,time?:number):UwDocumentEdit|null {
    if(!this.matches(pointerId))return null;
    const current=this.current!;if(current.type==='ink'&&current.pen&&current.points.length===1)current.points.push({...current.points[0]});
    this.sample(pointerId,point,true,time);
    const edit=this.preview(pointerId);if(edit?.type==='ink'&&current.pen&&current.size)edit.points=simplifyInk(edit.points!,current.size,current.pen.width);this.current=null;
    if(!edit||edit.page!==page)return null;
    return edit.type==='ink'?(edit.points!.length>=2?edit:null):(edit.rect!.width>.002&&edit.rect!.height>.002?edit:null);
  }
  finishAtLast(pointerId:number,page:number):UwDocumentEdit|null {const last=this.current?.points.at(-1);return last?this.finish(pointerId,last,page):null;}
  cancel(pointerId?:number){if(pointerId===undefined||this.matches(pointerId))this.current=null;}
}
export function moveDocumentRect(rect:UwDocumentRect,dx:number,dy:number):UwDocumentRect {
  return {...rect,x:Math.max(0,Math.min(1-rect.width,rect.x+dx)),y:Math.max(0,Math.min(1-rect.height,rect.y+dy))};
}
/** Keep a useful line box on narrow/short images, where width-only font scaling overflows. */
export function documentTextPlacement(page:Pick<UwDocumentPage,'width'|'height'>,kind:UwDocument['kind'],start:UwDocumentPoint):{fontSize:number;rect:UwDocumentRect}|null {
  const preferred=kind==='image'?Math.min(96,Math.max(16,Math.round(page.width*.03))):16;
  const fontSize=Math.floor(Math.min(preferred,page.height/2,page.width/3));
  if(fontSize<4)return null;
  const width=Math.min(1,Math.max(.35,fontSize*3/page.width)),height=Math.min(1,Math.max(.12,fontSize*2/page.height));
  return {fontSize,rect:{x:Math.min(unit(start.x),1-width),y:Math.min(unit(start.y),1-height),width,height}};
}
type DocumentNumberField='fontSize'|keyof UwDocumentRect;
/** Keystrokes are strings; numeric validation happens only when committing a field or edit. */
export class DocumentNumberDraft {
  values:Record<DocumentNumberField,string>;
  constructor(edit:UwDocumentEdit) {
    const rect=edit.rect??{x:0,y:0,width:.3,height:.1};
    const percent=(value:number)=>String(Number((value*100).toFixed(6)));
    this.values={fontSize:String(edit.fontSize??14),x:percent(rect.x),y:percent(rect.y),width:percent(rect.width),height:percent(rect.height)};
  }
  set(field:DocumentNumberField,value:string){this.values={...this.values,[field]:value};}
  move(rect:UwDocumentRect){for(const field of ['x','y','width','height'] as const)this.set(field,String(Number((rect[field]*100).toFixed(6))));}
  apply(edit:UwDocumentEdit):UwDocumentEdit {
    const read=(field:DocumentNumberField,label:string,min:number,max:number)=>{
      const raw=this.values[field].trim(),value=Number(raw);
      if(!raw||!Number.isFinite(value)||value<min||value>max)throw new Error(`${label}请输入 ${min}–${max} 范围内的数字。`);
      return value;
    };
    const fontSize=read('fontSize','字号',4,144);
    const rect={x:read('x','横向位置',0,100)/100,y:read('y','纵向位置',0,100)/100,width:read('width','宽度',.01,100)/100,height:read('height','高度',.01,100)/100};
    if(rect.x+rect.width>1.000001||rect.y+rect.height>1.000001)throw new Error('文字框超出页面范围，请调整位置或尺寸。');
    return {...edit,fontSize,rect};
  }
}
const DOCUMENT_SAVE_BYTES=450*1024;
export function documentSaveProblem(request:UwDocumentSave):string|null {
  if(request.ink&&request.ink.objects.length>1000)return '可编辑批注已超过 1000 项，请删除部分批注，或下载副本后重新打开继续书写。';
  if(request.edits.length>100)return '本批次超过 100 项修改，请撤销部分修改并分批保存。';
  if(new TextEncoder().encode(JSON.stringify(request)).byteLength>DOCUMENT_SAVE_BYTES)return request.ink?'可编辑批注内容过多，请删除部分批注，或下载副本后重新打开继续书写。':'本批次内容过多，请撤销部分笔迹或文字，分批保存后继续编辑。';
  return null;
}
const stableDocumentJson=(value:unknown)=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
type DocumentEditFrame={edits:UwDocumentEdit[];objects:UwDocumentObject[];comments:UwDocumentComment[]};
const isDocumentMark=(edit:UwDocumentEdit)=>edit.type==='ink'||edit.type==='highlight'||edit.type==='rect';
function editMark(edit:UwDocumentEdit):UwDocumentMark|null {
  if(!isDocumentMark(edit)||!edit.id)return null;
  let rect=edit.rect;
  if(edit.type==='ink'){
    if(!edit.points?.length)return null;
    const xs=edit.points.map(point=>point.x),ys=edit.points.map(point=>point.y);
    const x=Math.max(0,Math.min(...xs)-.001),y=Math.max(0,Math.min(...ys)-.001);
    rect={x,y,width:Math.min(1,Math.max(...xs)+.001)-x,height:Math.min(1,Math.max(...ys)+.001)-y};
  }
  return rect?{id:edit.id,page:edit.page,type:edit.type as UwDocumentMark['type'],rect:{...rect}}:null;
}
/** Frames preserve both regions and completed comment groups, including their Undo boundary. */
export class DocumentEdits {
  private frameKeys=new WeakMap<DocumentEditFrame,string>();
  private frames:DocumentEditFrame[];
  private cursor=0;
  private attempts=new Map<string,UwDocumentSave>();
  constructor(public document:UwDocument){this.frames=[this.initial(document)];}
  private initial(document:UwDocument):DocumentEditFrame {return {edits:[],objects:structuredClone(document.ink?.objects??[]),comments:structuredClone(document.comments??[])};}
  private get layered(){return this.document.documentFormat==='ink-v1'&&!!this.document.ink;}
  private get frame(){return this.frames[this.cursor];}
  get snapshotKey(){let key=this.frameKeys.get(this.frame);if(!key){key=crypto.randomUUID();this.frameKeys.set(this.frame,key);}return key;}
  private push(frame:DocumentEditFrame){this.frames=this.frames.slice(0,this.cursor+1);this.frames.push(frame);this.cursor++;}
  get items():UwDocumentEdit[]{return this.frame.edits;}
  get objects():UwDocumentObject[]{return this.frame.objects;}
  get overlays():UwDocumentEdit[]{return [...this.objects,...this.items];}
  get comments():UwDocumentComment[]{return this.frame.comments;}
  get marks():UwDocumentMark[]{
    const saved=new Set(this.document.ink?.objects.map(object=>object.id));
    return [...(this.document.marks??[]).filter(mark=>!saved.has(mark.id)),...this.overlays.map(editMark).filter((mark):mark is UwDocumentMark=>!!mark)];
  }
  get pendingMarks():UwDocumentMark[]{const assigned=new Set(this.comments.flatMap(comment=>comment.markIds));return this.marks.filter(mark=>!assigned.has(mark.id));}
  get dirty(){return !!this.items.length||JSON.stringify(this.objects)!==JSON.stringify(this.document.ink?.objects??[])||JSON.stringify(this.comments)!==JSON.stringify(this.document.comments??[]);}
  get canUndo(){return this.cursor>0;}
  get canRedo(){return this.cursor<this.frames.length-1;}
  get changeCount(){
    const saved=new Map((this.document.comments??[]).map(comment=>[comment.id,JSON.stringify(comment)]));
    const objects=new Map((this.document.ink?.objects??[]).map(object=>[object.id,JSON.stringify(object)]));
    const current=new Set(this.objects.map(object=>object.id));
    return this.items.length+this.objects.filter(object=>objects.get(object.id)!==JSON.stringify(object)).length+[...objects.keys()].filter(id=>!current.has(id)).length+this.comments.filter(comment=>saved.get(comment.id)!==JSON.stringify(comment)).length;
  }
  add(edit:UwDocumentEdit) {
    const addition=structuredClone(edit);if(isDocumentMark(addition)||this.layered)addition.id??=crypto.randomUUID();
    if(this.layered&&addition.type!=='replaceText')this.push({...this.frame,objects:[...this.objects,addition as UwDocumentObject]});
    else{
      const next=this.items.filter(item=>!(addition.type==='replaceText'&&item.type==='replaceText'&&item.page===addition.page&&item.blockId===addition.blockId));
      this.push({...this.frame,edits:[...next,addition]});
    }
  }
  replace(index:number,edit:UwDocumentEdit) {
    if(!Number.isInteger(index)||index<0||index>=this.items.length)throw new Error('这条批注已改变，请重新选择。');
    const replacement=structuredClone(edit);if(isDocumentMark(replacement))replacement.id=this.items[index].id??replacement.id??crypto.randomUUID();
    this.push({...this.frame,edits:this.items.map((item,position)=>position===index?replacement:item)});
  }
  updateObjects(replacements:UwDocumentObject[],removed:string[]=[]){
    if(!this.layered)throw new Error('请先升级主机，以编辑保存的批注。');
    const byId=new Map(replacements.map(object=>[object.id,structuredClone(object)])),deleted=new Set(removed);
    const objects=this.objects.filter(object=>!deleted.has(object.id)).map(object=>byId.get(object.id)??object);
    if(JSON.stringify(objects)===JSON.stringify(this.objects))return;
    const comments=this.comments.map(comment=>({...comment,markIds:comment.markIds.filter(id=>!deleted.has(id))})).filter(comment=>comment.markIds.length);
    this.push({...this.frame,objects,comments});
  }
  setComment(text:string,id?:string):UwDocumentComment {
    const value=text.trim();if(!value)throw new Error('请输入批注内容。');if(value.length>4000)throw new Error('批注内容不能超过 4000 字。');
    let comment:UwDocumentComment;
    if(id!==undefined){
      const existing=this.comments.find(item=>item.id===id);if(!existing)throw new Error('这条批注已改变，请重新选择。');
      comment={...existing,text:value};if(existing.text===value)return existing;
      this.push({...this.frame,comments:this.comments.map(item=>item.id===id?comment:item)});
    }else{
      const marks=this.pendingMarks;if(!marks.length)throw new Error('请先高亮或圈出要批注的内容。');
      comment={id:crypto.randomUUID(),text:value,markIds:marks.map(mark=>mark.id)};
      this.push({...this.frame,comments:[...this.comments,comment]});
    }
    return comment;
  }
  undo(){if(this.canUndo)this.cursor--;}
  redo(){if(this.canRedo)this.cursor++;}
  snapshot():UwDocumentDraft{return {edits:structuredClone(this.items),comments:structuredClone(this.comments),...(this.layered?{ink:{version:1,objects:structuredClone(this.objects)}}:{})};}
  saveRequest(id:string):UwDocumentSave {
    if(this.document.historyCapability&&!this.document.historyVersionId)throw new Error('文件版本历史尚未载入，请稍后保存。');
    const key=JSON.stringify([this.document.revision,this.items,this.objects,this.comments]);let request=this.attempts.get(key);
    if(!request){request={requestId:id,revision:this.document.revision,...(this.document.historyCapability?{writeSource:this.document.historyCapability.writeSource,expectedVersionId:this.document.historyVersionId}:{}),edits:structuredClone(this.items),comments:structuredClone(this.comments),...(this.layered?{ink:{version:1,objects:structuredClone(this.objects)}}:{})};this.attempts.set(key,request);}return request;
  }
  saved(next:UwDocument,request:UwDocumentSave) {
    validateDocument(next,this.document.threadId,this.document.id);
    if(next.revision<=request.revision||this.document.revision!==request.revision||JSON.stringify(request.edits)!==JSON.stringify(this.items)||JSON.stringify(request.comments??[])!==JSON.stringify(this.comments)||request.ink&&JSON.stringify(request.ink.objects)!==JSON.stringify(this.objects))throw new Error('文件版本已改变，当前修改已保留，请重新核对。');
    if(this.layered&&(!next.ink||stableDocumentJson(next.ink.objects)!==stableDocumentJson(request.ink?.objects)))throw new Error('主机未确认可编辑批注，当前修改已保留。');
    this.document=next;this.frames=[this.initial(next)];this.cursor=0;this.attempts.clear();
  }
}
type DocumentSaver=(document:UwDocument,request:UwDocumentSave)=>Promise<UwDocument>;
export async function saveDocumentDraft(draft:DocumentEdits,save:DocumentSaver,newId:()=>string=()=>crypto.randomUUID()):Promise<UwDocument> {
  if(!draft.dirty)return draft.document;
  const request=draft.saveRequest(newId()),problem=documentSaveProblem(request);if(problem)throw new Error(problem);
  const result=await save(draft.document,request);draft.saved(result,request);return result;
}
