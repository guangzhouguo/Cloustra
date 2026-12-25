import {createElement,type ReactNode} from 'react';
import type {WebmailBody,WebmailPart} from '../../shared/webmail';
import {isWebmailPresentation,savedWebmailLink} from '../../shared/webmail-presentation';
import {uiText} from '../language';
import {webmailLine} from './webmail-document';
import './webmail-text.css';

// Legacy bodies have no original href. Never infer a destination from a label.
function linkedText(text:string){
 const result:ReactNode[]=[];
 let offset=0;
 for(const match of text.matchAll(/(?:^|[\s（(【\[：])(https:\/\/[^\s<>"'，。；！？、（）【】]+)/gi)){
  const raw=match[1];
  if(raw.length>2048||/^https:\/\/[/?#]|\\|%0[ad]|\p{Cc}|\p{Default_Ignorable_Code_Point}/iu.test(raw))continue;
  let label=raw.replace(/[.,;!]+$/,'');
  if(label.endsWith(')')&&!label.includes('('))label=label.slice(0,-1);
  const href=savedWebmailLink(label);
  if(!href)continue;
  const start=match.index+match[0].length-raw.length;
  result.push(text.slice(offset,start),<a key={start} href={href} target="_blank" rel="noopener noreferrer">{label}</a>);
  offset=start+label.length;
 }
 return offset?[...result,text.slice(offset)]:text;
}

// messageText separates cells with tabs. Only upgrade a complete, consistent
// run of rows. Keep single tabs, indented code and uneven rows verbatim.
function paragraph(lines:string[],key:number){
 const nodes:ReactNode[]=[];
 let plain=0;
 function flush(end:number){
  if(end>plain)nodes.push(<p key={key+'-'+plain} dir="auto">{linkedText(lines.slice(plain,end).join('\n'))}</p>);
 }
 for(let i=0;i<lines.length;){
  if(!lines[i].includes('\t')){i++;continue;}
  const start=i;
  while(i<lines.length&&lines[i].includes('\t'))i++;
  if(i-start<2||i-start>128)continue;
  const rows=lines.slice(start,i).map(line=>line.split('\t'));
  const count=rows[0].length;
  if(count>8||rows.some(row=>row.length!==count||/^\s/.test(row[0])||row.some(cell=>!cell.trim())))continue;
  flush(start);
  nodes.push(<div className="mail-text-table" key={key+'-'+start}><table><tbody>
   {rows.map((row,r)=><tr key={r}>{row.map((cell,c)=><td key={c} dir="auto">{linkedText(cell)}</td>)}</tr>)}
  </tbody></table></div>);
  plain=i;
 }
 flush(lines.length);
 return nodes;
}

// Rendering is deliberately closed over the allowlist in isWebmailPresentation.
// Only independently validated layout fields are used. Never render sender markup.
function renderParts(parts:WebmailPart[]):ReactNode{
 return parts.map((part,key)=>{
  // When an anchor cannot be verified its label stays inert, even if the
  // sender chose a plausible URL as the text of a completely different link.
  if(typeof part==='string')return part;
  if(part.kind==='br')return <br key={key}/>;
  if(part.kind==='image'){
   return part.data?<img key={key} style={part.layout} src={part.data} alt={part.alt} loading="lazy" decoding="async"/>
    :<span key={key} className="mail-text-missing" role="img" aria-label={part.alt||uiText('图片')}>{part.alt||uiText('图片')}</span>;
  }
  if(part.kind==='link'){
   const host=new URL(part.href).hostname;
   return <a key={key} style={part.layout} href={part.href} target="_blank" rel="noopener noreferrer" title={host}>
    {renderParts(part.children)}<bdi className="mail-link-destination" dir="ltr">{host}</bdi>
   </a>;
  }
  const children=renderParts(part.children);
  if(part.kind==='table')return <div className="mail-text-table" key={key}><table style={part.layout}>{children}</table></div>;
  return createElement(part.kind,{key,style:part.layout},children);
 });
}

// Archives may still contain the source template's indentation and invisible
// preheader padding. Keep spacing inside real lines, including emoji joiners.
export function WebmailText({text,rich}:Pick<WebmailBody,'text'|'rich'>){
 if(isWebmailPresentation(rich))return <div className="mail-plain mail-rich" dir="auto">{renderParts(rich)}</div>;
 const paragraphs:string[][]=[];
 let lines:string[]=[];
 for(const raw of text.split(/\r\n?|\n/)){
  const line=webmailLine(raw);
  if(line)lines.push(line);
  else if(lines.length){paragraphs.push(lines);lines=[];}
 }
 if(lines.length)paragraphs.push(lines);
 if(!paragraphs.length)paragraphs.push([uiText('请在官网查看完整邮件。')]);
 return <div className="mail-plain">{paragraphs.map(paragraph)}</div>;
}
