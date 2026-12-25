import {uiText,useInterfaceLanguage} from '../language';
import {useMemo} from 'react';
import DOMPurify from 'dompurify';
import bodyStyles from './MailBody.css?inline';

const policy="default-src 'none'; script-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";
const raster=/^data:image\/(png|gif|jpeg|webp);base64,([a-z0-9+/]+={0,2})$/i;

// Check headers before attaching an image to a document. Do not use Image or
// createImageBitmap for sizing: decoding would spend the pixel budget first.
function rasterPixels(type:string,bytes:string){
 const view=new DataView(Uint8Array.from(bytes,c=>c.charCodeAt(0)).buffer);
 const word=(offset:number)=>view.getUint16(offset,true);
 const triple=(offset:number)=>word(offset)+65536*view.getUint8(offset+2);
 if(type==='png'&&bytes.startsWith('\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR')){
  const area=view.getUint32(16)*view.getUint32(20);
  let frames=1;
  for(let i=33;i+12<=bytes.length;){
   const size=view.getUint32(i),tag=bytes.slice(i+4,i+8);
   if(i+12+size>bytes.length)return 0;
   if(tag==='acTL'&&size===8)frames=view.getUint32(i+8);
   if(tag==='IDAT')return area*frames;
   i+=12+size;
  }
 }
 if(type==='jpeg'&&bytes.startsWith('\xff\xd8')){
  for(let i=2;bytes.charCodeAt(i)===0xff;){
   while(bytes.charCodeAt(i)===0xff)i++;
   const marker=view.getUint8(i++),size=view.getUint16(i);
   if(size<2||i+size>bytes.length)return 0;
   if(marker>=0xc0&&marker<=0xc3&&size>=8)return view.getUint16(i+3)*view.getUint16(i+5);
   i+=size;
  }
 }
 if(type==='gif'&&/^GIF8[79]a/.test(bytes)){
  const table=(flags:number)=>flags&128?6<<(flags&7):0;
  const width=word(6),height=word(8);
  let frames=0,i=13+table(view.getUint8(10));
  while(i<bytes.length){
   const tag=view.getUint8(i++);
   if(tag===0x3b)return width*height*frames;
   if(tag===0x2c){
    if(word(i)+word(i+4)>width||word(i+2)+word(i+6)>height)return 0;
    frames++;
    i+=10+table(view.getUint8(i+8));
   }else if(tag===0x21)i++;
   else return 0;
   // Skip length-prefixed image data and extension sub-blocks.
   while(view.getUint8(i))i+=1+view.getUint8(i);
   i++;
  }
 }
 if(type==='webp'&&bytes.startsWith('RIFF')&&bytes.slice(8,12)==='WEBP'&&view.getUint32(4,true)+8===bytes.length){
  let canvas=0,frames=0;
  for(let i=12;i+8<=bytes.length;){
   const tag=bytes.slice(i,i+4),size=view.getUint32(i+4,true),at=i+8;
   if(at+size>bytes.length)return 0;
   if(tag==='VP8X'&&size===10)canvas=(triple(at+4)+1)*(triple(at+7)+1);
   if(tag==='ANMF'&&size>=16)frames++;
   if(tag==='VP8 '&&size>=10&&bytes.slice(at+3,at+6)==='\x9d\x01\x2a')
    return Math.max(canvas,(word(at+6)&16383)*(word(at+8)&16383));
   if(tag==='VP8L'&&size>=5&&view.getUint8(at)===0x2f){
    const dims=view.getUint32(at+1,true);
    return Math.max(canvas,((dims&16383)+1)*(((dims>>>14)&16383)+1));
   }
   i=at+size+(size&1);
  }
  return canvas*frames;
 }
 return 0;
}

// Old archives and sender-provided data URLs may never have gone through the
// host's CID checks. Charge every occurrence for its serialized size.
function inlineImageBudget(){
 const accepted=new Set<string>();
 let remaining=256*1024,pixels=8_000_000,refs=32;
 return (src:string)=>{
  const size=src.length+6;
  if(!refs||size>remaining||size>Math.ceil(128*1024/3)*4+32)return false;
  if(!accepted.has(src)){
   if(accepted.size>=4)return false;
   const match=raster.exec(src);
   if(!match)return false;
   try{
    const bytes=atob(match[2]);
    if(bytes.length>128*1024)return false;
    const area=rasterPixels(match[1].toLowerCase(),bytes);
    if(!area||area>pixels)return false;
    pixels-=area;
    accepted.add(src);
   }catch{return false;} // Invalid base64 or truncated metadata.
  }
  remaining-=size;
  refs--;
  return true;
 };
}
function safeURL(raw:string){
 if(/[\r\n]|%0[ad]/i.test(raw))return;
 try{
  const url=new URL(raw);
  if(['https:','http:','mailto:'].includes(url.protocol)&&!url.username&&!url.password)return url;
 }catch{ /* Relative URLs have no trusted base in a message. */ }
}
function externalLink(link:HTMLAnchorElement,url:URL){
 link.setAttribute('href',url.href);
 link.target='_blank';
 link.rel='noopener noreferrer';
 link.title=url.hostname||url.protocol;
}

// Keep typography and alignment, never sender-supplied CSS rules, resource
// references or positioning that could overlay unrelated links in the reader.
function format(el:HTMLElement){
 const {textAlign,fontWeight,fontStyle,color,backgroundColor,fontSize}=el.style;
 el.removeAttribute('style');
 if(/^(left|right|center|justify|start|end)$/.test(textAlign))el.style.textAlign=textAlign;
 if(/^(normal|bold|[1-9]00)$/.test(fontWeight))el.style.fontWeight=fontWeight;
 if(fontStyle==='italic')el.style.fontStyle='italic';
 if(/^(1[2-9]|2\d|3[0-2])px$/.test(fontSize))el.style.fontSize=fontSize;
 if(/^rgb\([\d ,]+\)$/.test(color))el.style.color=color;
 if(/^rgb\([\d ,]+\)$/.test(backgroundColor))el.style.backgroundColor=backgroundColor;
}

function formatMail(html:string){
 const safe=DOMPurify.sanitize(html,{
  ALLOWED_TAGS:['p','br','div','span','strong','b','em','i','u','s','small','sub','sup','blockquote','pre','code','ul','ol','li','table','caption','thead','tbody','tfoot','tr','td','th','h1','h2','h3','h4','h5','h6','hr','a','img'],
  ALLOWED_ATTR:['colspan','rowspan','dir','align','href','src','alt','style'],
  RETURN_DOM_FRAGMENT:true,ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,
 });
 const links=new Map<string,string>();
 for(const el of safe.querySelectorAll<HTMLElement>('[style]'))format(el);
 for(const a of safe.querySelectorAll('a')){
  const url=safeURL(a.getAttribute('href')??'');
  a.removeAttribute('href');
  if(!url)continue;
  externalLink(a,url);
  if(links.size<50&&!links.has(url.href))links.set(url.href,a.textContent?.trim().slice(0,200)||url.hostname||url.protocol);
 }
 let external=false;
 const allowImage=inlineImageBudget();
 // Work in the inert fragment. No remote src or raw style ever reaches a
 // live document, including while preparing the fallback links.
 for(const img of safe.querySelectorAll('img')){
  const src=img.getAttribute('src')??'';
  if(allowImage(src))continue;
  const url=/^https:/i.test(src.trim())?safeURL(src):undefined;
  const alt=img.alt.trim().slice(0,160);
  if(url?.protocol!=='https:'){
   img.replaceWith(alt||uiText('图片未显示'));
   continue;
  }
  external=true;
  const link=safe.ownerDocument.createElement('a');
  externalLink(link,url);
  link.className='mail-image';
  link.textContent=[uiText('查看外部图片'),alt,url.hostname].filter(Boolean).join(' · ');
  const enclosing=img.closest('a[href]');
  if(enclosing){
   enclosing.after(link);
   img.replaceWith(alt||enclosing.getAttribute('title')||'');
  }else img.replaceWith(link);
 }
 const wrapper=safe.ownerDocument.createElement('div');
 wrapper.append(safe);
 const srcDoc=`<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>${bodyStyles}</style></head><body>${wrapper.innerHTML}</body></html>`;
 return {srcDoc,external,links};
}

/** Only validated, user-activated links can open a separate browsing context.
 * The message itself has neither scripts, same-origin access nor top navigation. */
export function MailBody({html,text}:{html?:string;text:string}){
 const language=useInterfaceLanguage();
 const mail=useMemo(()=>html?formatMail(html):undefined,[html,language]);
 if(!mail)return <pre className="mail-plain">{text||uiText('此邮件没有可读取的正文。')}</pre>;
 return <>
  {mail.external&&<small className="mail-muted">{uiText('外部图片已拦截，点击图片链接可单独查看。')}</small>}
  <iframe title={uiText('邮件正文')} sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={mail.srcDoc}/>
  {!!mail.links.size&&<details className="mail-safe-links"><summary>{uiText('邮件链接 · ')}{mail.links.size}</summary>
   <ul>{Array.from(mail.links,([url,label])=><li key={url}><a href={url} target="_blank" rel="noopener noreferrer">{label}</a><small>{url}</small></li>)}</ul>
  </details>}
 </>;
}
