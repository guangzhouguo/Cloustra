import {chromeInlineResourceUrl} from '../../../shared/chrome-inline-resources.js';
import {safeChromeElement,safeChromeSvgAttribute,chromeSvgTagName,chromeSvgAttributeName} from '../../../shared/chrome-dom-policy.js';
import {SAXParser} from 'parse5-sax-parser';
import {CHROME_ATTRS,CHROME_TAGS} from '../../../shared/chrome-browser.js';
import type {DailyPreviewToken} from '../../../shared/daily-chrome-preview.js';
import {dailyCssUrl} from '../../../shared/daily-chrome-css.js';
const voids=new Set('area base br col embed hr img input link meta param source track wbr'.split(' ')),drop=new Set('script iframe object embed template noscript title'.split(' ')),tags=new Set([...CHROME_TAGS,'html','head','style','link','picture','video','audio','source']),attrs=new Set([...CHROME_ATTRS,'value','name','dir','lang','hidden']);
/** parse5 8 tokenizes incrementally, but its SAX adapter normally coalesces
 * text until a following tag. Flush only already-tokenized characters; a
 * partial tag/entity remains inside the tokenizer for the next byte chunk. */
class IncrementalSax extends SAXParser {
 override onCharacter(token:Parameters<SAXParser['onCharacter']>[0]){this.emit('text',{text:token.chars});}
 flushText(){const tokenizer=this.tokenizer as unknown as {_emitCurrentCharacterToken:(location:unknown)=>void;currentLocation:unknown};if(typeof tokenizer._emitCurrentCharacterToken!=='function')throw Error('Unsupported parse5 tokenizer');tokenizer._emitCurrentCharacterToken(tokenizer.currentLocation);}
}
/** Incremental tokenizer with a persistent decoder: no DOM traversal or source
 * load event is needed to publish the first safe visible tokens. */
export class DailyHtmlStream {
 private parser=new IncrementalSax();private decoder:TextDecoder;private skipped:string[]=[];private style?:{id:string;text:string;url:string};private sequence=0;private size=0;private count=0;private ended=false;private svgDepth=0;private pending:DailyPreviewToken[]=[];private pendingBytes=0;
 constructor(private url:string,private emit:(tokens:DailyPreviewToken[])=>void,charset='utf-8'){
  try{this.decoder=new TextDecoder(charset);}catch{this.decoder=new TextDecoder();}this.parser.on('data',()=>{});this.parser.on('error',()=>{this.ended=true;});
  this.parser.on('startTag',token=>{const raw=token.tagName,namespace=this.svgDepth>0||raw==='svg'?'svg' as const:undefined,tag=namespace?chromeSvgTagName(raw)??raw:raw,properties=Object.fromEntries(token.attrs.map(a=>[a.name,a.value]));if(this.skipped.length){if(!voids.has(tag))this.skipped.push(tag);return;}if(drop.has(tag)){if(!voids.has(tag))this.skipped.push(tag);return;}if(tag==='style'){this.style={id:'inline-'+(++this.sequence),url:this.url,text:''};return;}if(tag==='link'){if(properties.rel?.toLowerCase()==='stylesheet'){const url=dailyCssUrl(properties.href,this.url);if(url)this.send({kind:'stylesheet',url});}return;}if(!(namespace?safeChromeElement(tag,namespace):tags.has(tag)||safeChromeElement(tag))||tag==='input'&&properties.type==='hidden')return;if(namespace&&tag==='svg'&&!token.selfClosing)this.svgDepth++;const safe:Record<string,string>=tag==='a'&&Object.hasOwn(properties,'href')?{href:'#'}:{},resources:Record<string,string>={};for(const a of token.attrs){if(namespace){const name=chromeSvgAttributeName(a.name);if(name&&safeChromeSvgAttribute(name,a.value))safe[name]=a.value;continue;}if((attrs.has(a.name)||a.name.startsWith('data-'))&&!a.name.startsWith('data-butler')&&!a.name.startsWith('data-chrome-')&&a.value.length<=8000)safe[a.name]=a.value;if(['src','poster'].includes(a.name)){const url=dailyCssUrl(a.value,this.url)??(a.value.length<=65536?chromeInlineResourceUrl(a.value):undefined);if(url)resources[a.name]=url;}}
   // Website CSS is parsed separately, after every URL has a local owner.
   if(properties.style&&properties.style.length<=16384)safe['data-butler-style']=properties.style;
   this.send({kind:'start',tag,...(namespace?{namespace}:{}),attrs:safe,...(Object.keys(resources).length?{resources}:{}),void:voids.has(tag)||!!namespace&&token.selfClosing});
  });
  this.parser.on('text',token=>{if(this.skipped.length)return;if(this.style){this.style.text+=token.text;if(this.style.text.length>1048576)this.style=undefined;return;}if(token.text)this.send({kind:'text',text:token.text});});
  this.parser.on('endTag',token=>{const raw=token.tagName,namespace=this.svgDepth>0?'svg' as const:undefined,tag=namespace?chromeSvgTagName(raw)??raw:raw;if(this.skipped.length){const at=this.skipped.lastIndexOf(tag);if(at>=0)this.skipped.length=at;return;}if(namespace&&tag==='svg')this.svgDepth=Math.max(0,this.svgDepth-1);if(tag==='style'){if(this.style)this.send({kind:'style',...this.style});this.style=undefined;return;}if((namespace?safeChromeElement(tag,namespace):tags.has(tag)||safeChromeElement(tag))&&!['link','head'].includes(tag))this.send({kind:'end',tag});});
 }
 private send(token:DailyPreviewToken){if(token.kind==='text'&&token.text.length>16384){for(let at=0;at<token.text.length;){let end=Math.min(at+16384,token.text.length);if(end<token.text.length&&/[\uD800-\uDBFF]/.test(token.text[end-1]))end--;this.send({kind:'text',text:token.text.slice(at,end)});at=end;}return;}if(++this.count>100000)throw Error('HTML token limit');this.pending.push(token);this.pendingBytes+=JSON.stringify(token).length;if(this.pending.length>=512||this.pendingBytes>=32768)this.flush();}
 private flush(){if(this.pending.length){const tokens=this.pending;this.pending=[];this.pendingBytes=0;this.emit(tokens);}}
 write(bytes:Uint8Array){if(this.ended)return;if((this.size+=bytes.length)>16777216)throw Error('HTML stream limit');this.parser.write(this.decoder.decode(bytes,{stream:true}));this.parser.flushText();this.flush();}
 end(){if(this.ended)return;this.parser.end(this.decoder.decode());this.flush();this.ended=true;}
 dispose(){this.ended=true;this.pending=[];this.parser.destroy();}
}
