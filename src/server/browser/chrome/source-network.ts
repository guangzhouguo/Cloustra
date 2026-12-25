import type {DailyChromeEvent} from '../../../shared/daily-chrome.js';
import {dailyChromeBytes,dailyChromeBase64} from '../../../shared/daily-chrome-wire.js';

interface ResourceTree {frame:{id:string};resources?:Array<{url:string;mimeType?:string;type?:string}>;childFrames?:ResourceTree[]}
interface Stream {requestId:string;meta:Extract<DailyChromeEvent,{kind:'network.response'}>;starting:boolean;streaming:boolean;ended:boolean;early:string[];earlyBytes:number;receivedBytes:number;seenBytes:number;frameId?:string}
export class BrowserSourceNetwork {
 private streams=new Map<string,Stream>();private closed=false;private mainIdentity='';private generation=0;
 constructor(private command:(method:string,params?:Record<string,unknown>)=>Promise<any>,private mainFrame:()=>string|undefined,private emit:(event:DailyChromeEvent)=>void){}
 event(method:string,p:any){if(this.closed)return;
  if(method==='Network.responseReceived'){void this.response(p).catch(()=>{this.failed(p.requestId,'网页资源传输暂不可用。');});}
  else if(method==='Network.dataReceived'){const s=this.streams.get(p.requestId);if(!s)return;if(Number.isSafeInteger(p.dataLength)&&p.dataLength>0)s.seenBytes+=p.dataLength;if(typeof p.data!=='string')return;if(s.starting){s.earlyBytes+=p.data.length;if(s.earlyBytes>22369624){this.failed(p.requestId,'网页资源缓存超过传输预算。');return;}s.early.push(p.data);}else if(s.streaming)this.chunks(s,p.data);}
  else if(method==='Network.loadingFinished'){const s=this.streams.get(p.requestId);if(s){s.ended=true;if(!s.starting)void this.end(s);}}
  else if(method==='Network.loadingFailed')this.failed(p.requestId,'源网页资源加载失败。');
 }
 private async response(p:any){
  const r=p.response;if(!r||typeof r.url!=='string'||!/^https?:\/\//.test(r.url))return;const main=p.type==='Document'&&p.frameId===this.mainFrame(),identity=JSON.stringify([p.requestId,r.url,p.loaderId]);if(main&&identity!==this.mainIdentity){this.mainIdentity=identity;this.generation++;this.streams.clear();}if(this.streams.size>=128)return;
  const mime=String(r.mimeType??'').toLowerCase();if(!/^(?:text\/(?:html|css)|image\/|font\/|video\/|audio\/|application\/(?:font|pdf|vnd\.apple\.mpegurl|x-mpegurl|mp4))/.test(mime))return;
  const header=(name:string)=>String(Object.entries(r.headers??{}).find(([key])=>key.toLowerCase()===name)?.[1]??'');
  const charset=header('content-type').match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1],length=Number(header('content-length'));
  const meta:Stream['meta']={kind:'network.response',requestId:p.requestId,url:r.url,mime,status:Math.max(100,Math.min(599,Math.round(r.status))),resourceType:p.type,fromCache:!!(r.fromDiskCache||r.fromServiceWorker||r.fromPrefetchCache),mainDocument:p.type==='Document'&&p.frameId===this.mainFrame(),...(p.loaderId?{loaderId:p.loaderId}:{}),...(charset?{charset}:{}),...(header('content-range')?{contentRange:header('content-range')}:{}),...(Number.isSafeInteger(length)&&length>0?{contentLength:length}:{})};
  if(/^(?:video\/|audio\/|application\/(?:mp4|vnd\.apple\.mpegurl|x-mpegurl))/.test(mime)&&(!['video/mp4','audio/mp4'].includes(mime)||!meta.contentLength||meta.contentLength>4194304||meta.status!==200&&meta.contentRange!==`bytes 0-${meta.contentLength-1}/${meta.contentLength}`))return;
  const s:Stream={requestId:p.requestId,meta,starting:true,streaming:false,ended:false,early:[],earlyBytes:0,receivedBytes:0,seenBytes:0,frameId:p.frameId};this.streams.set(p.requestId,s);this.emit({...meta});
  if(mime==='application/pdf'){s.starting=false;if(s.ended)await this.end(s);return;}
  try{const value=await this.command('Network.streamResourceContent',{requestId:p.requestId});if(this.closed||this.streams.get(s.requestId)!==s)return;const buffered=value.bufferedData??'',available=dailyChromeBytes(buffered).length+s.early.reduce((n,data)=>n+dailyChromeBytes(data).length,0);s.streaming=!s.seenBytes||available>=s.seenBytes;s.meta.streaming=s.streaming;this.emit(s.meta);if(s.streaming){this.chunks(s,buffered);for(const data of s.early)this.chunks(s,data);}}
  catch{if(this.closed||this.streams.get(s.requestId)!==s)return;s.meta.streaming=false;}
  s.early=[];s.earlyBytes=0;s.starting=false;if(s.ended)await this.end(s);
 }
 private chunks(s:Stream,data:string){if(!data||this.closed)return;const bytes=dailyChromeBytes(data);s.receivedBytes+=bytes.length;if(s.receivedBytes>(/^(video|audio)\//.test(s.meta.mime)?4194304:16777216)){this.failed(s.requestId,'资源超过并联传输预算。');return;}for(let at=0;at<bytes.length;at+=65536)this.emit({kind:'network.chunk',requestId:s.requestId,data:dailyChromeBase64(bytes.subarray(at,at+65536))});}
 private async end(s:Stream){
  if(this.streams.get(s.requestId)!==s)return;
  try{if(s.meta.mime==='application/pdf'){await this.pdf(s);}else if(!s.streaming||!s.receivedBytes||s.seenBytes>s.receivedBytes){if(s.receivedBytes){this.emit({kind:'network.failed',requestId:s.requestId,message:'重新读取完整的源响应。'});s.receivedBytes=0;}let body;try{body=await this.command('Network.getResponseBody',{requestId:s.requestId});}catch(error){if(!s.frameId)throw error;body=await this.command('Page.getResourceContent',{frameId:s.frameId,url:s.meta.url});body={body:body.content,base64Encoded:body.base64Encoded};}if(this.closed||this.streams.get(s.requestId)!==s)return;s.meta.streaming=false;if(!body.base64Encoded)s.meta.charset='utf-8';this.emit(s.meta);this.chunks(s,body.base64Encoded?body.body:dailyChromeBase64(new TextEncoder().encode(body.body)));}if(!this.closed&&this.streams.get(s.requestId)===s)this.emit({kind:'network.end',requestId:s.requestId});}
  catch{if(this.streams.get(s.requestId)===s)this.failed(s.requestId,'源页面响应体已不可读取。');}
  finally{if(this.streams.get(s.requestId)===s)this.streams.delete(s.requestId);}
 }
 /** Chromium replaces a top-level PDF response body with its viewer HTML in
  * getResponseBody. Read the already-owned URL through Chrome's own network
  * service and cookie/cache context; never mistake that wrapper for PDF bytes. */
 private async pdf(s:Stream){
  const result=await this.command('Network.loadNetworkResource',{frameId:s.frameId,url:s.meta.url,options:{disableCache:false,includeCredentials:true}}),resource=result.resource;
  if(!resource?.success||!resource.stream||resource.httpStatusCode>=400)throw Error('Owned PDF unavailable');
  const stream=resource.stream;let validated=false,prefix=new Uint8Array();
  try{for(let reads=0;reads<4096;reads++){
   if(this.closed||this.streams.get(s.requestId)!==s)return;
   const part=await this.command('IO.read',{handle:stream,size:65536});if(this.closed||this.streams.get(s.requestId)!==s)return;
   const bytes=part.base64Encoded?dailyChromeBytes(part.data):new TextEncoder().encode(part.data??'');
   if(!validated){const next=new Uint8Array(prefix.length+bytes.length);next.set(prefix);next.set(bytes,prefix.length);prefix=next;if(new TextDecoder().decode(prefix.subarray(0,1024)).includes('%PDF-')){validated=true;this.chunks(s,dailyChromeBase64(prefix));prefix=new Uint8Array();}else if(prefix.length>=1024||part.eof)throw Error('PDF response is not a document');}
   else if(bytes.length)this.chunks(s,dailyChromeBase64(bytes));if(part.eof){if(!validated)throw Error('Empty PDF response');return;}
  }throw Error('PDF resource read budget');}finally{await this.command('IO.close',{handle:stream}).catch(()=>{});}
 }
 private failed(requestId:string,message:string){if(this.streams.delete(requestId))this.emit({kind:'network.failed',requestId,message});}
 async hydrate(frame:ResourceTree,isCurrent:()=>boolean){const generation=this.generation;let budget=16777216;const tree=[frame];for(let i=0;i<tree.length&&tree.length<32;i++)for(const child of tree[i].childFrames??[])if(tree.length<32)tree.push(child);const resources=tree.flatMap(f=>(f.resources??[]).map(r=>({...r,frameId:f.frame.id}))).filter(r=>/^https?:\/\//.test(r.url)&&/^(text\/css|image\/|font\/|application\/font)/.test(r.mimeType??'')).sort((a,b)=>Number(b.mimeType==='text/css')-Number(a.mimeType==='text/css'));for(const resource of resources){if(this.closed||generation!==this.generation||!isCurrent()||budget<=0)return;try{const value=await this.command('Page.getResourceContent',{frameId:resource.frameId,url:resource.url}),bytes=value.base64Encoded?dailyChromeBytes(value.content):new TextEncoder().encode(value.content);if(this.closed||generation!==this.generation||!isCurrent())return;if(bytes.length>4194304||bytes.length>budget)continue;budget-=bytes.length;const requestId='recovery-'+crypto.randomUUID();this.emit({kind:'network.response',requestId,url:resource.url,mime:resource.mimeType!,status:200,fromCache:true,streaming:false,...(!value.base64Encoded?{charset:'utf-8'}:{})});for(let at=0;at<bytes.length;at+=65536)this.emit({kind:'network.chunk',requestId,data:dailyChromeBase64(bytes.subarray(at,at+65536))});this.emit({kind:'network.end',requestId});}catch{/* A resource evicted by Chrome is requested only on demand later. */}}}
 dispose(){this.closed=true;this.streams.clear();}
}
