import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import {normalizeMessageMath} from './normalize-message-math';

type Node={type:string;identifier?:string;children?:Node[];position?:{start:{offset?:number};end:{offset?:number}}};
const parser=unified().use(remarkParse).use(remarkGfm).use(remarkMath);
export interface MarkdownPreviewSection {from:number;text:string;estimatedHeight:number}

/** Split at parsed block boundaries, never inside a formula, table or code fence.
 * Reparse the loaded prefix when more bytes arrive, including an unfinished tail.
 * Reference definitions remain available even when their blocks are offscreen. */
export function markdownPreviewSections(source:string):MarkdownPreviewSection[]{
 const text=normalizeMessageMath(source),root=parser.parse(text) as Node,definitions=new Map<string,string>();
 const bounds=(node:Node)=>({from:node.position?.start.offset??0,to:node.position?.end.offset??text.length});
 for(const node of root.children??[])if(node.type==='definition'&&node.identifier){const {from,to}=bounds(node);definitions.set(node.identifier,text.slice(from,to));}
 const result:MarkdownPreviewSection[]=[],references=new Set<string>();let start:number|undefined,end=0;
 const visit=(node:Node)=>{if((node.type==='linkReference'||node.type==='imageReference')&&node.identifier)references.add(node.identifier);node.children?.forEach(visit);};
 const flush=()=>{if(start===undefined)return;const body=text.slice(start,end),used=[...references].map(id=>definitions.get(id)).filter(Boolean);result.push({from:start,text:body+(used.length?'\n\n'+used.join('\n'):''),estimatedHeight:Math.max(64,body.split('\n').reduce((height,line)=>height+Math.max(1,Math.ceil(line.length/45))*28,0))});start=undefined;references.clear();};
 for(const node of root.children??[]){
  if(node.type==='definition')continue;
  const {from,to}=bounds(node);if(start!==undefined&&to-start>8192)flush();start??=from;end=to;visit(node);
 }
 flush();return result.length?result:[{from:0,text:'（空文件）',estimatedHeight:64}];
}
