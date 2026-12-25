import type {DailyChromeSource} from '../browser/daily-chrome/source.js';
import {decodeImageDataUrl,imageMime} from '../session-image-source.js';
import type {ChromeNode,ChromeSnapshot} from '../../shared/chrome-browser.js';
import type {MailLayout,WebmailBody,WebmailPart,WebmailProvider} from '../../shared/webmail.js';
import {readWebmailDocument,webmailLine,webmailSite} from '../../shared/webmail-document.js';
import {isWebmailPresentation,mailLayout,maxWebmailImageChars,savedWebmailLink} from '../../shared/webmail-presentation.js';

type Content={root:ChromeNode;visible:ReadonlySet<ChromeNode>};
type Container=Exclude<WebmailPart,string|{kind:'image'|'link'}>['kind'];
const semantics=new Map<string,Container>([
 ['center','div'],['span','span'],['h1','h3'],['h2','h3'],['h3','h3'],['h4','h3'],['h5','h3'],['h6','h3'],
 ['b','strong'],['strong','strong'],['i','em'],['em','em'],['code','code'],['blockquote','blockquote'],
 ['pre','pre'],['p','p'],['div','div'],['section','div'],['br','br'],['li','li'],['ul','ul'],['ol','ol'],
 ['table','table'],['thead','tbody'],['tbody','tbody'],['tfoot','tbody'],['tr','tr'],['td','td'],['th','th'],
]);

// Only the source browser knows a link's real destination. The regular browser
// mirror intentionally carries '#'. Restrict this read to anchors inside this
// verified letter, in the same published revision. Never dispatch a click.
async function readLinks(page:DailyChromeSource,content:Content,revision:number,current:()=>boolean){
 const ids:number[]=[];
 function walk(node:ChromeNode){
  if(!content.visible.has(node)||ids.length>=64)return;
  if(node.tag==='a')ids.push(node.id);
  node.children?.forEach(walk);
 }
 walk(content.root);
 const links=new Map<number,string>();
 if(!ids.length)return links;
 const source=JSON.stringify(page.nativeDocumentId);
 const expression=`(()=>{
  const c=window.__butlerChromeCollector;
  if(c?.documentId!==${source}||c.revision!==${revision})return [];
  const root=c.node(${content.root.id});
  if(!root?.isConnected)return [];
  return ${JSON.stringify(ids)}.map(id=>{
   const a=c.node(id);
   if(!(a instanceof HTMLAnchorElement)||!root.contains(a)||a.hasAttribute('download')||a.closest('form'))return null;
   const href=a.getAttribute('href');
   return href&&href.length<=2048&&href.startsWith('https://')?href:null;
  });
 })()`;
 const values=await page.evaluate<unknown>(expression,{beforeDispatch(){if(!current())throw Error('Stale mail page');}});
 if(!Array.isArray(values)||values.length!==ids.length)return;
 ids.forEach((id,i)=>{
  const original=values[i];
  // A notification may append user-specific tracking to the canonical
  // Actions page. Keep only a complete direct run/job path, never a relay.
  const run=typeof original==='string'&&original.length<=2048&&
   /^(https:\/\/github\.com\/[a-z0-9_-]+\/[a-z0-9._-]+\/actions\/runs\/\d+(?:\/job\/\d+)?)\?[^#\s\\]*$/i.exec(original);
  const href=savedWebmailLink(run?run[1]:original);
  if(href)links.set(id,href);
 });
 return links;
}

// Look up bytes already displayed by this document. Never fetch an address
// from a message, keep a provider URL, or pass through arbitrary image markup.
function loadedImage(page:DailyChromeSource,node:ChromeNode){
 const url=node.resourceUrl;
 if(!url||url.length>720*1024)return;
 if(url.startsWith('data:'))return decodeImageDataUrl(url)?.bytes;
 if(!url.startsWith('https://'))return;
 // Image fragments are never part of the HTTP resource key. Gmail appends
 // the original URL here. Never follow it or retain it in the archive.
 const networkUrl=url.split('#',1)[0];
 const asset=page.resources.byUrl(networkUrl);
 if(!asset?.complete||asset.url!==networkUrl||asset.size>512*1024||asset.meta.mainDocument||
    asset.meta.status!==200||asset.meta.resourceType?.toLowerCase()!=='image'||
    imageMime(asset.bytes)!==asset.mime||!asset.mime.startsWith('image/'))return;
 return asset.bytes;
}

async function inlineImages(page:DailyChromeSource,images:Map<ChromeNode,Extract<WebmailPart,{kind:'image'}>>,current:()=>boolean){
 let budget=192*1024,attempts=0;
 for(const [node,part] of images){
  if(!current()||attempts>=8||budget<100)break;
  const bytes=loadedImage(page,node);
  if(!bytes)continue;
  attempts++;
  try{
   // Re-encode only a bounded first frame, omitting metadata and tracking pixels.
   const {default:sharp}=await import('sharp');
   const image=sharp(bytes,{limitInputPixels:8_000_000,failOn:'warning'});
   const info=await image.metadata();
   if(!info.width||!info.height||info.width<=2||info.height<=2)continue;
   const output=await image.autoOrient().resize({width:1280,height:1280,fit:'inside',withoutEnlargement:true})
    .webp({quality:80}).timeout({seconds:1}).toBuffer();
   const data='data:image/webp;base64,'+output.toString('base64');
   if(data.length>Math.min(maxWebmailImageChars,budget))continue;
   part.data=data;
   budget-=data.length;
  }catch{ /* A missing image leaves the readable text and alternative in place. */ }
 }
}

// Email templates can nest nine styled tables just to pad a single button.
// Preserve the boxes, but don't spend four archive levels or a scroll area
// on each one. A header or any multi-column row keeps the entire data table.
function layoutColumn(parts:WebmailPart[],layout:MailLayout):WebmailPart[]|undefined{
 function box(children:WebmailPart[],style?:MailLayout,force=false):WebmailPart[]{
  if(!style||!Object.keys(style).length)return force?[{kind:'div',children}]:children;
  return [{kind:'div',layout:style,children}];
 }
 const column:WebmailPart[]=[];
 for(const group of parts){
  if(typeof group==='string'||(group.kind!=='tr'&&group.kind!=='tbody'))return;
  const rows=group.kind==='tr'?[group]:group.children;
  const items:WebmailPart[]=[];
  for(const row of rows){
   if(typeof row==='string'||row.kind!=='tr'||row.children.length!==1)return;
   const cell=row.children[0];
   if(typeof cell==='string'||cell.kind!=='td')return;
   const separate=(parts.length>1||rows.length>1)&&!row.layout;
   items.push(...box(box(cell.children,cell.layout,separate),row.layout));
  }
  column.push(...box(items,group.kind==='tbody'?group.layout:undefined));
 }
 const outer={...layout};
 delete outer.borderCollapse;
 return box(column,outer);
}

function project(content:Content,links:Map<number,string>){
 const images=new Map<ChromeNode,Extract<WebmailPart,{kind:'image'}>>();
 function walk(node:ChromeNode,pre=false):WebmailPart[]{
  if(!content.visible.has(node))return [];
  const tag=node.tag??'',kind=semantics.get(tag);
  const layout=mailLayout(node.style);
  if(tag==='center')layout.textAlign='center';
  const options=Object.keys(layout).length?{layout}:{};
  if(tag==='img'){
   const alt=node.attrs?.alt?.trim().slice(0,300)??'';
   const part={kind:'image' as const,alt,...options};
   images.set(node,part);
   return [part];
  }
  if(tag==='br')return [{kind:'br',children:[]}];
  const preserve=pre||tag==='pre'||['pre','pre-wrap','break-spaces'].includes(node.style?.['white-space']??'');
  const parts:WebmailPart[]=[];
  if(node.text){
   const value=preserve?node.text:webmailLine(node.text.replace(/\s+/g,' '));
   if(value)parts.push(value);
   else if(!preserve&&/^\s+$/.test(node.text))parts.push(' ');
  }
  for(const child of node.children??[])parts.push(...walk(child,preserve));
  if(!parts.length)return [];
  const href=links.get(node.id);
  if(href)return [{kind:'link',href,children:parts,...options}];
  if(tag==='span'&&!options.layout)return parts;
  if(node===content.root)return [{kind:'div',layout,children:parts}];
  if(!kind)return parts;
  if(kind==='div'||kind==='p'||kind==='tbody'||kind==='tr'||kind==='table'){
   if(!parts.some(part=>typeof part==='string'?part.trim():part.kind!=='br'))return [];
  }
  if(kind==='tr'||kind==='tbody'||kind==='table'){
   const cells=parts.filter(part=>typeof part!=='string'||!!part.trim());
   if(kind==='table'){
    const column=layoutColumn(cells,layout);
    if(column)return column;
   }
   return [{kind,children:cells,...options}];
  }
  return [{kind,children:parts,...options}];
 }
 return {rich:walk(content.root),images};
}

export async function preparedWebmailBody(page:DailyChromeSource,snapshot:ChromeSnapshot,provider:WebmailProvider,body:WebmailBody):Promise<WebmailBody>{
 const documentId=page.nativeDocumentId;
 const current=()=>!!documentId&&!page.closed&&!page.state.error&&(page.owner==='web-inbox-reader:'+provider||page.owner==='web-inbox-open:'+provider)&&
  page.nativeDocumentId===documentId&&page.state.documentId===snapshot.documentId&&page.capture.revision===snapshot.revision&&
  page.state.url===snapshot.url&&webmailSite(provider,snapshot.url)==='mail';
 if(!current()||!snapshot.projection?.canonical)return body;
 let content:Content|undefined;
 const parsed=readWebmailDocument(provider,snapshot,20,{captureBody:(root,visible)=>{content={root,visible};}});
 const mail=parsed.message;
 if(!content||!parsed.address||!mail||mail.subject!==body.subject||mail.from!==body.from||
    mail.date!==body.date||mail.text!==body.text)return body;
 // A failed read is not a completed upgrade. Keep the usable plain copy
 // eligible for another pass once the source page settles.
 const links=await readLinks(page,content,snapshot.revision,current).catch(()=>undefined);
 if(!links||!current())return body;
 const {rich,images}=project(content,links);
 if(!isWebmailPresentation(rich))return body;
 await inlineImages(page,images,current);
 if(!current())return body;
 if(!isWebmailPresentation(rich))for(const image of images.values())delete image.data;
 return {...body,rich};
}
