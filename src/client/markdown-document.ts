import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import {MAX_TEXT_BYTES} from '../shared/uw-documents';

type Range={from:number;to:number};
export type MarkdownMath=Range&{contentFrom:number;contentTo:number;tex:string;display:boolean};
export type MarkdownMark=Range&{className:string;url?:string};
export type MarkdownHidden=Range&{replacement?:string;anchor?:string;image?:{url:string;alt:string}};
export interface MarkdownDocumentPresentation {
 math:MarkdownMath[];marks:MarkdownMark[];lines:Array<{from:number;className:string}>;hidden:MarkdownHidden[];limited:boolean;
}
type Node={type:string;identifier?:string;depth?:number;value?:string;url?:string;alt?:string;children?:Node[];position?:{start:{offset?:number};end:{offset?:number}}};
const parser=unified().use(remarkParse).use(remarkGfm).use(remarkMath);
const protectedTypes=new Set(['code','inlineCode','link','linkReference','image','imageReference','definition','html']);
const empty=(limited=false):MarkdownDocumentPresentation=>({math:[],marks:[],lines:[],hidden:[],limited});
function range(node:Node):Range|undefined{const from=node.position?.start.offset,to=node.position?.end.offset;return from!==undefined&&to!==undefined?{from,to}:undefined;}
const overlaps=(a:Range,b:Range)=>a.from<b.to&&a.to>b.from;
function escaped(text:string,at:number){let count=0;while(at>0&&text[--at]==='\\')count++;return count%2===1;}

/** Positions always refer to the original string. Nothing here serializes or edits Markdown. */
export function parseMarkdownDocument(text:string):MarkdownDocumentPresentation {
 if(new TextEncoder().encode(text).length>MAX_TEXT_BYTES)return empty(true);
 let root:Node;try{root=parser.parse(text) as Node;}catch{return empty(true);}
 const result=empty(),nodes:Node[]=[],protectedRanges:Array<Range&{kind:string}>=[];
 const visit=(node:Node)=>{if(nodes.length>20000)return;nodes.push(node);node.children?.forEach(visit);};visit(root);
 if(nodes.length>20000)return empty(true);
 const definitions=new Map<string,string>();
 for(const node of nodes)if(node.type==='definition'&&node.identifier&&node.url&&!definitions.has(node.identifier))definitions.set(node.identifier,node.url);
 for(const node of nodes){
  const r=range(node);if(!r)continue;
  if(protectedTypes.has(node.type)||node.type==='paragraph'&&node.children?.some(child=>child.type==='html'))protectedRanges.push({...r,kind:node.type==='paragraph'?'html':node.type});
  if(node.type==='math'||node.type==='inlineMath'){
   const raw=text.slice(r.from,r.to),delimiter=raw.match(/^\$+/)?.[0];if(!delimiter||!node.value?.trim())continue;
   const contentFrom=node.type==='math'?r.from+raw.indexOf('\n')+1:r.from+delimiter.length;
   result.math.push({...r,contentFrom,contentTo:r.to-delimiter.length,tex:node.value,display:node.type==='math'});
  }
 }
 result.math=result.math.filter(math=>!protectedRanges.some(r=>math.from>=r.from&&math.to<=r.to));
 // remark-math handles dollar math; native agent documents also commonly use \(...\) and \[...\].
 for(const match of text.matchAll(/\\[([]/g)){
  const from=match.index;if(escaped(text,from)||protectedRanges.some(r=>from>=r.from&&from<r.to)||result.math.some(r=>from>=r.from&&from<r.to))continue;
  const close=match[0]==='\\('?String.raw`\)`:String.raw`\]`;
  let end=text.indexOf(close,from+2);while(end>=0&&escaped(text,end))end=text.indexOf(close,end+2);
  if(end<0)continue;const candidate={from,to:end+2},tex=text.slice(from+2,end);
  if(!tex.trim()||protectedRanges.some(r=>!['link','linkReference','image','imageReference'].includes(r.kind)&&overlaps(r,candidate))||result.math.some(r=>overlaps(r,candidate)))continue;
  result.math.push({...candidate,contentFrom:from+2,contentTo:end,tex:tex.trim(),display:close===String.raw`\]`});
  if(result.math.length>1000)return empty(true);
 }
 if(result.math.length>1000)return empty(true);result.math.sort((a,b)=>a.from-b.from);
 const lineFrom=(at:number)=>text.lastIndexOf('\n',at-1)+1;
 const lineTo=(at:number)=>{const end=text.indexOf('\n',at);return end<0?text.length:end;};
 const line=(at:number,className:string)=>result.lines.push({from:lineFrom(at),className});
 const hide=(from:number,to:number,replacement?:string)=>{if(to>from)result.hidden.push({from,to,...(replacement?{replacement}:{})});};
 for(const node of nodes){
  const r=range(node);if(!r||result.math.some(math=>r.from>=math.from&&r.to<=math.to&&node.type!=='root'&&node.type!=='paragraph'))continue;
  const raw=text.slice(r.from,r.to),children=node.children,first=children?.[0]&&range(children[0]),last=children?.length&&range(children[children.length-1]);
  if(node.type==='paragraph'||node.type==='html'){
   // Empty named anchors are positional metadata. Code samples retain their literal tags.
   const anchor=/^<(span|a)\s+(?:id|name)\s*=\s*(["'])([\w.:-]+)\2\s*>[ \t]*<\/\1>$/i.exec(raw);
   const start=lineFrom(r.from),lineEnd=lineTo(r.to);
   if(anchor&&!text.slice(start,r.from).trim()&&!text.slice(r.to,lineEnd).trim()){
    let end=lineEnd;
    for(let n=0;n<2&&text[end]==='\n';n++)end++;
    result.hidden.push({from:start,to:end,anchor:anchor[3]});
   }
  }else if(node.type==='heading'){
   line(r.from,`cm-md-heading cm-md-h${node.depth??1}`);
   const prefix=raw.match(/^#{1,6}[ \t]+/);if(prefix)hide(r.from,r.from+prefix[0].length);
   else {const lastLine=raw.lastIndexOf('\n')+1;if(lastLine)hide(r.from+lastLine,r.to);}
   const suffix=raw.match(/[ \t]+#+[ \t]*$/);if(suffix)hide(r.to-suffix[0].length,r.to);
  }else if(['strong','emphasis','delete'].includes(node.type)&&first&&last){
   result.marks.push({from:first.from,to:last.to,className:node.type==='strong'?'cm-md-strong':node.type==='emphasis'?'cm-md-emphasis':'cm-md-delete'});hide(r.from,first.from);hide(last.to,r.to);
  }else if(node.type==='inlineCode'){
   const ticks=raw.match(/^`+/)?.[0].length??0;if(ticks){result.marks.push({from:r.from+ticks,to:r.to-ticks,className:'cm-md-inline-code'});hide(r.from,r.from+ticks);hide(r.to-ticks,r.to);}
  }else if(node.type==='code'){
   for(let at=lineFrom(r.from);at<r.to;at=lineTo(at)+1)line(at,'cm-md-code-line');
   const fence=raw.match(/^(`{3,}|~{3,})[^\n]*/);if(fence){hide(r.from,r.from+fence[0].length);line(r.from,'cm-md-delimiter');const endStart=lineFrom(r.to);if(new RegExp(`^${fence[1][0]}{${fence[1].length},}\\s*$`).test(text.slice(endStart,r.to))){hide(endStart,r.to);line(endStart,'cm-md-delimiter');}}
  }else if(node.type==='blockquote'){
   for(let at=lineFrom(r.from);at<r.to;at=lineTo(at)+1){line(at,'cm-md-quote');const prefix=text.slice(at,lineTo(at)).match(/^[ \t]*(?:>[ \t]?)+/);if(prefix)hide(at,at+prefix[0].length);}
  }else if(node.type==='listItem'){
   line(r.from,'cm-md-list');const marker=raw.match(/^([-+*]|\d+[.)])(?=[ \t])/);if(marker&&/^[-+*]$/.test(marker[1]))hide(r.from,r.from+marker[1].length,'•');
  }else if(node.type==='thematicBreak'){
   line(r.from,'cm-md-rule');hide(r.from,r.to,'─');
  }else if(node.type==='table'){
   const rows=children??[];
   for(const [index,row] of rows.entries()){
    const rr=range(row);if(!rr)continue;line(rr.from,`cm-md-table-row${index===0?' cm-md-table-header':''}`);
    let at=rr.from;for(const cell of row.children??[]){
     const cr=range(cell);if(!cr)continue;
     let from=cr.from,to=cr.to;
     if(text[from]==='|')from++;while(from<to&&/[ \t]/.test(text[from]))from++;
     if(text[to-1]==='|'&&!escaped(text,to-1))to--;while(to>from&&/[ \t]/.test(text[to-1]))to--;
     to=Math.max(from,to);hide(at,from);result.marks.push({from,to,className:'cm-md-table-cell'});hide(to,cr.to);at=cr.to;
    }hide(at,rr.to);
   }
   const header=rows[0]&&range(rows[0]);if(header){const at=lineTo(header.to)+1;if(at<r.to){hide(at,lineTo(at));line(at,'cm-md-delimiter');}}
  }else if(node.type==='link'||node.type==='linkReference'){
   if(first&&last){result.marks.push({from:first.from,to:last.to,className:'cm-md-link',...(node.url?{url:node.url}:{})});hide(r.from,first.from);hide(last.to,r.to);}
  }else if(node.type==='image'||node.type==='imageReference'){
   const url=node.url??definitions.get(node.identifier??'');
   result.hidden.push({...r,replacement:`[图片：${node.alt||'图片'}]`,...(url?{image:{url,alt:node.alt??''}}:{})});
  }
 }
 // Formatting parsed inside bracket-delimited TeX belongs to the formula, not Markdown.
 result.marks=result.marks.filter(r=>r.className==='cm-md-table-cell'||!result.math.some(math=>r.from>=math.from&&r.to<=math.to));
 result.hidden=result.hidden.filter(r=>!result.math.some(math=>overlaps(r,math)));
 return result;
}
