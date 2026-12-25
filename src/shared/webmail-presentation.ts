import type {MailLayout,WebmailPart} from './webmail.js';

// A saved link must be an ordinary, public HTTPS destination. Never unwrap
// provider redirects, temporary downloads or account / sign-in links.
export function savedWebmailLink(raw:unknown):string|undefined {
 if(typeof raw!=='string'||raw.length>2048||!/^https:\/\/[a-z0-9.-]+(?:\/|$)/i.test(raw)||
    /[\\<>"'\s\p{Cc}\p{Default_Ignorable_Code_Point}]|%(?:0.|1.|25|2f|3f|23|5c|40|7f)/iu.test(raw))return;
 try{
  const url=new URL(raw),host=url.hostname,path=decodeURIComponent(url.pathname);
  if(url.port||url.username||url.password||url.hash||
     !/^(?:[a-z\d-]+\.)+[a-z]{2,}$/i.test(host)||
     /(?:^|\.)(?:localhost|internal|local|lan|qq\.com|qpic\.cn|googleusercontent\.com|googlemail\.com|gmail\.com|mail\.google\.com|accounts\.google\.com)$/i.test(host)||
     /(?:^|\.)(?:login|signin|auth|oauth|accounts?|sso|redirect|tracking|unsubscribe)\./i.test(host)||
     /(?:^|\.)google\.[a-z.]+$/i.test(host)&&/^\/(?:url|accounts|mail|signin|login|redirect)(?:\/|$)/i.test(path))return;
  if(/[\p{Cc}\p{Default_Ignorable_Code_Point}\\;=@]|[A-Za-z\d_-]{32,}/u.test(path)||
     /(?:^|[\/_.-])(?:unsub(?:scribe)?|verify|verification|activate|reset|auth(?:enticate|orize)?|oauth\d*|sso|login|sign[-_]?in|download|attachment|token|session|password|redirect|magic[-_]?link|confirm|invite|invitation|access[-_]?key)(?:[\/_.-]|$)/i.test(path))return;
  for(const [key,value] of url.searchParams){
   if(!/^(?:id|p|page|step|mode|check_suite_focus|tab|lang)$/i.test(key)||!/^[a-z0-9_-]{1,20}$/i.test(value))return;
  }
  return url.href.length<=2048?url.href:undefined;
 }catch{return;}
}

// Only local, bounded presentation values may cross the archive boundary.
// No selectors, arbitrary styles, positioning, hiding, URLs or inherited variables.
const rules:Record<string,RegExp>={
 textAlign:/^(left|right|center|start|end|justify)$/,
 verticalAlign:/^(top|bottom|middle|baseline)$/,
 fontWeight:/^(normal|bold|[1-9]00)$/,
 fontStyle:/^(normal|italic)$/,
 display:/^(block|inline-block)$/,
 borderCollapse:/^(collapse|separate)$/,
 textDecorationLine:/^(none|underline|line-through)$/,
};
const color=/^(?:#[a-f0-9]{3}|#[a-f0-9]{6}|black|white|rgb\(\d{1,3},\s?\d{1,3},\s?\d{1,3}\)|rgba\(\d{1,3},\s?\d{1,3},\s?\d{1,3},\s?(?:1|0\.\d{1,4})\))$/i;
function property(key:string,v:unknown){
 if(typeof v!=='string'||v.length>48)return false;
 if(Object.hasOwn(rules,key))return rules[key].test(v);
 if(/^(color|backgroundColor|border(Top|Bottom|Left|Right)Color)$/.test(key))return color.test(v);
 if(/^border(Top|Bottom|Left|Right)Style$/.test(key))return /^(solid|dashed|dotted|none)$/.test(v);
 if(/^margin(Left|Right)$/.test(key)&&v==='auto'||key==='width'&&v==='100%')return true;
 if(!/^\d{1,4}(?:\.\d{1,4})?px$/.test(v))return false;
 const n=parseFloat(v);
 if(key==='fontSize')return n>=11&&n<=40;
 if(key==='lineHeight')return n>=14&&n<=60;
 if(key==='maxWidth')return n>=160&&n<=1024;
 if(key==='width')return n>=3&&n<=128;
 if(/^border(Top|Bottom|Left|Right)Width$/.test(key))return n<=4;
 return /^(?:border(?:Top|Bottom)(?:Left|Right)Radius|(?:margin|padding)(?:Top|Bottom|Left|Right))$/.test(key)&&n<=48;
}

export function mailLayout(style?:Record<string,string>):MailLayout{
 const layout:MailLayout={};
 for(const [name,value] of Object.entries(style??{})){
  const key=name.replace(/-([a-z])/g,(_,c:string)=>c.toUpperCase());
  if(property(key,value))layout[key]=value;
 }
 return layout;
}

export function hasWebmailLayout(parts?:WebmailPart[]){
 const first=parts?.[0];
 return typeof first==='object'&&first?.kind==='div'&&!!first.layout;
}

const elements=new Set(['span','p','div','h3','strong','em','br','blockquote','pre','code','ul','ol','li','table','tbody','tr','th','td']);
export const maxWebmailImageChars=128*1024;
// A verified host only emits re-encoded local WebP. Recheck at the receiving
// end too. Sender HTML, raw CSS, event attributes and remote images stay out.
export function isWebmailPresentation(value:unknown):value is WebmailPart[]{
 let count=0,imageChars=0,textChars=0,hasText=false;
 function visit(parts:unknown,depth:number,inLink=false):boolean{
  if(depth>28||!Array.isArray(parts)||parts.length>2500)return false;
  for(const part of parts){
   if(++count>2500)return false;
   if(typeof part==='string'){
    textChars+=part.length;
    if(textChars>100000)return false;
    if(/[^\s\p{Default_Ignorable_Code_Point}]/u.test(part))hasText=true;
    continue;
   }
   if(!part||typeof part!=='object'||Array.isArray(part))return false;
   if('layout'in part){
    const l=part.layout;
    if(!l||typeof l!=='object'||Array.isArray(l)||Object.keys(l).some(key=>!property(key,l[key])))return false;
   }
   const keys=Object.keys(part).filter(key=>key!=='layout');
   if(part.kind==='image'){
    if(keys.some(k=>!['kind','data','alt'].includes(k))||typeof part.alt!=='string'||part.alt.length>300)return false;
    if(part.data!==undefined){
     if(typeof part.data!=='string'||part.data.length>maxWebmailImageChars||
        !/^data:image\/webp;base64,UklGR[A-Za-z0-9+/]+={0,2}$/.test(part.data))return false;
     imageChars+=part.data.length;
     if(imageChars>192*1024)return false;
    }
   }else{
    const link=part.kind==='link';
    if(link){
     if(inLink||typeof part.href!=='string'||savedWebmailLink(part.href)!==part.href)return false;
    }else if(!elements.has(part.kind))return false;
    if(keys.some(k=>k!=='kind'&&k!=='children'&&(!link||k!=='href'))||
       !visit(part.children,depth+1,inLink||link)||part.kind==='br'&&part.children.length)return false;
   }
  }
  return true;
 }
 return Array.isArray(value)&&visit(value,0)&&hasText&&new TextEncoder().encode(JSON.stringify(value)).length<=384*1024;
}
