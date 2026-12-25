import {unified} from 'unified';
import remarkParse from 'remark-parse';

export type MessageVisualizationPart={kind:'markdown';text:string}|{kind:'visualization';path?:string;mode:'wide'|'inline'};
type Node={type:string;position?:{start:{offset?:number};end:{offset?:number}};children?:Node[]};
/** Native display directives are data, never API URLs or executable Markdown. */
export function splitMessageVisualizations(text:string):MessageVisualizationPart[]{
 if(!text.includes('\uE200visualize\uE202'))return [{kind:'markdown',text}];
 const protectedSpans:Array<[number,number]>=[];
 const visit=(node:Node)=>{
  if(['code','inlineCode','html','link','image'].includes(node.type)&&node.position){protectedSpans.push([node.position.start.offset??0,node.position.end.offset??0]);return;}
  node.children?.forEach(visit);
 };
 visit(unified().use(remarkParse).parse(text));
 const result:MessageVisualizationPart[]=[],tokens=/\uE200visualize\uE202/g;let offset=0;
 for(let match;(match=tokens.exec(text));){
  const start=match.index;if(protectedSpans.some(([a,b])=>start>=a&&start<b))continue;
  const close=text.indexOf('\uE201',tokens.lastIndex),lineEnd=text.indexOf('\n',tokens.lastIndex);
  const next=text.indexOf('\uE200',tokens.lastIndex);
  const complete=close>=0&&close-tokens.lastIndex<=16384&&(next<0||close<next);
  let end=complete?close+1:lineEnd<0?text.length:lineEnd;
  if(start>offset)result.push({kind:'markdown',text:text.slice(offset,start)});
  let path:string|undefined,mode:'wide'|'inline'='inline';
  if(complete){try{
   const value:unknown=JSON.parse(text.slice(tokens.lastIndex,close));
   if(value&&typeof value==='object'&&'path' in value&&typeof value.path==='string'){
    const candidate=value.path;
    if(candidate.startsWith('/')&&!candidate.startsWith('//')&&candidate.length<=4096&&/\.html?$/i.test(candidate)&&!/[\u0000-\u001f\u007f<>]/u.test(candidate)&&!candidate.split('/').some(part=>part==='.'||part==='..'))path=candidate;
    if('mode' in value&&value.mode==='wide')mode='wide';
   }
  }catch{if(lineEnd>=0&&lineEnd<end)end=lineEnd;/* Never borrow subsequent prose as malformed JSON. */}}
  result.push({kind:'visualization',path,mode});offset=end;tokens.lastIndex=end;
 }
 if(offset<text.length)result.push({kind:'markdown',text:text.slice(offset)});
 return result;
}
