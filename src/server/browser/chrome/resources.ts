import type {Page,Response,CDPSession} from 'playwright-core';
import {randomUUID} from 'node:crypto';
import sharp from '../../image-codec.js';
import {CHROME_LIMITS} from '../../../shared/chrome-browser.js';
import {ChromeFonts} from './fonts.js';
import {readLoadedChromeImages} from './loaded-image.js';
export class ChromeResources {
 private entries=new Map<string,{mime:string;bytes:Uint8Array}>();private urls=new Map<string,string>();private bytes=0;private active=true;
 private listeners=new Set<()=>void>();
 private listener:(response:Response)=>void;
 private fonts?:ChromeFonts;private sourceSession?:Promise<CDPSession>;
 private priming?:Promise<void>;private timer?:ReturnType<typeof setTimeout>;private rescan=false;private visualOffset=0;private backgroundOffset=0;
 // Keep a fixed next opportunity: a busy page must not postpone ready pixels
 // forever. Changes during a scan request one serialized follow-up scan.
 schedule=()=>{if(!this.active)return;this.rescan=true;if(!this.timer&&!this.priming)this.timer=setTimeout(()=>{this.timer=undefined;void this.prime();},120);};
 constructor(private page:Page,readonly documentId:string,private changed:()=>void=()=>{}){this.listener=r=>{void this.capture(r).catch(()=>{});};page.on('response',this.listener);page.on('load',this.schedule);page.on('requestfinished',this.schedule);}
 /** Recover decoded images missed before attachment, including SVG and responses without Content-Length.
  * The phone only receives bounded PNG pixels; source SVG and website scripts never leave Chrome. */
 prime():Promise<void>{if(!this.active)return Promise.resolve();if(this.priming)return this.priming;clearTimeout(this.timer);this.timer=undefined;this.rescan=false;return this.priming=this.primeDecoded().catch(()=>{}).finally(()=>{this.priming=undefined;if(this.rescan)this.schedule();});}
 private async primeDecoded(){
  const batch=await this.page.evaluate(({documentId,known,offset,backgroundOffset})=>{
   const collector=(window as any).__butlerChromeCollector;if(collector?.documentId!==documentId)return {values:[],nextOffset:0,nextBackgroundOffset:0,backgroundUrls:[] as string[]};const result:{key:string;nodeId:number;data?:string;clip?:{x:number;y:number;width:number;height:number}}[]=[];let total=0;
   const ids:number[]=collector.visuals(offset),backgrounds:string[]=collector.backgroundUrls(backgroundOffset);
   for(const id of ids.slice(0,128)){
    const node=collector.node(id) as Element,key=collector.resourceKey(node);if(known[key])continue;
    if(node instanceof HTMLImageElement){if(known[node.currentSrc||node.src]||!node.complete||!node.naturalWidth||!node.naturalHeight)continue;
     try{const canvas=document.createElement('canvas'),scale=Math.min(1,Math.sqrt(1000000/(node.naturalWidth*node.naturalHeight)));canvas.width=Math.max(1,Math.min(1000000,Math.floor(node.naturalWidth*scale)));canvas.height=Math.max(1,Math.min(Math.floor(1000000/canvas.width),Math.floor(node.naturalHeight*scale)));canvas.getContext('2d')!.drawImage(node,0,0,canvas.width,canvas.height);const data=canvas.toDataURL('image/png').split(',')[1];canvas.width=canvas.height=0;if(!data||data.length>5592408||total+data.length>22369624)continue;total+=data.length;result.push({key,nodeId:id,data});}catch{const r=node.getBoundingClientRect();if(result.length<12&&r.width>0&&r.height>0&&r.width*r.height<=1000000&&r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight)result.push({key,nodeId:id,clip:{x:r.x,y:r.y,width:r.width,height:r.height}});}
    }else if(result.length<12){const r=node.getBoundingClientRect();if(r.width>0&&r.height>0&&r.width*r.height<=1000000&&r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight)result.push({key,nodeId:id,clip:{x:r.x,y:r.y,width:r.width,height:r.height}});}
   }return {values:result,nextOffset:ids.length>128?offset+128:0,nextBackgroundOffset:backgrounds.length>128?backgroundOffset+128:0,backgroundUrls:backgrounds.slice(0,128).filter(url=>!known[url])};
  },{documentId:this.documentId,known:this.mapping(),offset:this.visualOffset,backgroundOffset:this.backgroundOffset});
  this.visualOffset=batch.nextOffset;this.backgroundOffset=batch.nextBackgroundOffset;if(batch.nextOffset||batch.nextBackgroundOffset)this.rescan=true;
  const values=batch.values;
  if(batch.backgroundUrls.length&&this.active){try{const session=await(this.sourceSession??=this.page.context().newCDPSession(this.page));for(const resource of await readLoadedChromeImages(session,batch.backgroundUrls)){if(!this.active||this.urls.has(resource.url)||this.bytes+resource.bytes.length>CHROME_LIMITS.resourcesBytes)continue;const info=await sharp(resource.bytes,{limitInputPixels:16000000}).metadata();if(!info.width||!info.height||!['png','jpeg','webp','gif'].includes(info.format??''))continue;this.store(resource.url,resource.mime,resource.bytes);}}catch{/* Source navigation and unsupported image forms keep their fallback. */}}
  let screen:Buffer|undefined;for(const value of values){if(!this.active||this.urls.has(value.key))continue;try{let bytes:Buffer;if(value.data)bytes=Buffer.from(value.data,'base64');else{screen??=await this.page.screenshot({type:'png',timeout:1500,animations:'allow'});const clip=value.clip!;bytes=await sharp(screen,{limitInputPixels:16000000}).extract({left:Math.floor(clip.x),top:Math.floor(clip.y),width:Math.max(1,Math.floor(clip.width)),height:Math.max(1,Math.floor(clip.height))}).png().toBuffer();}if(!this.active||bytes.length>CHROME_LIMITS.resourceBytes||this.bytes+bytes.length>CHROME_LIMITS.resourcesBytes)continue;
   const valid=await this.page.evaluate(({documentId,value})=>{const c=(window as any).__butlerChromeCollector;if(c?.documentId!==documentId)return false;const node=c.node(value.nodeId) as Element;if(!node?.isConnected||c.resourceKey(node)!==value.key)return false;if(!value.clip)return true;const r=node.getBoundingClientRect();return Math.abs(r.x-value.clip.x)<.5&&Math.abs(r.y-value.clip.y)<.5&&Math.abs(r.width-value.clip.width)<.5&&Math.abs(r.height-value.clip.height)<.5;},{documentId:this.documentId,value:{key:value.key,nodeId:value.nodeId,clip:value.clip}});if(!valid){this.schedule();continue;}
   const info=await sharp(bytes,{limitInputPixels:1000000}).metadata();if(info.format!=='png')continue;this.store(value.key,'image/png',bytes);}catch{/* A navigated or moving element is retried on the next page change. */}}
 }
 private store(key:string,mime:string,bytes:Uint8Array){const prior=this.entries.get(this.urls.get(key)??'');if(prior?.mime===mime&&Buffer.compare(prior.bytes,bytes)===0)return;const node=key.match(/^node:\d+:/)?.[0];for(const [url,id] of this.urls)if(url===key||node&&url.startsWith(node)){this.bytes-=this.entries.get(id)?.bytes.length??0;this.entries.delete(id);this.urls.delete(url);}const id=randomUUID();this.entries.set(id,{mime,bytes:Uint8Array.from(bytes)});this.urls.set(key,id);this.bytes+=bytes.length;this.changed();for(const listener of this.listeners)listener();}
 private async capture(response:Response){
  if(!this.active||response.request().frame()!==this.page.mainFrame())return;
  const headers=await response.allHeaders(),mime=(headers['content-type']??'').split(';')[0].toLowerCase(),length=Number(headers['content-length']);
  if(!['image/png','image/jpeg','image/webp','image/gif','font/woff','font/woff2'].includes(mime)||!Number.isInteger(length)||length<1||length>CHROME_LIMITS.resourceBytes||this.bytes+length>CHROME_LIMITS.resourcesBytes)return;
  const bytes=await response.body();if(!this.active||bytes.length>CHROME_LIMITS.resourceBytes||this.bytes+bytes.length>CHROME_LIMITS.resourcesBytes)return;
  if(mime.startsWith('image/')){try{const info=await sharp(bytes,{limitInputPixels:16000000}).metadata();if(!['png','jpeg','webp','gif'].includes(info.format??'')||!info.width||!info.height||info.width*info.height>16000000)return;}catch{return;}}
  else if(bytes.subarray(0,4).toString()!==(mime==='font/woff2'?'wOF2':'wOFF'))return;
  this.store(response.url(),mime,bytes);
 }
 mapping(){return Object.fromEntries(this.urls);}
 startFonts(){this.fonts??=new ChromeFonts(this.page,this.documentId,url=>this.urls.get(url),(url,mime,bytes)=>{if(this.active&&bytes.length<=CHROME_LIMITS.resourceBytes&&this.bytes+bytes.length<=CHROME_LIMITS.resourcesBytes)this.store(url,mime,bytes);},()=>{if(this.active)for(const listener of this.listeners)listener();});}
 fontManifest(){return this.fonts?.manifest()??[];}
 onChange(listener:()=>void){this.listeners.add(listener);return()=>{this.listeners.delete(listener);};}
 get(documentId:string,id:string){return documentId===this.documentId?this.entries.get(id)??null:null;}
 clear(documentId:string):Promise<void>{if(documentId!==this.documentId)return Promise.resolve();this.active=false;this.rescan=false;this.fonts?.close();clearTimeout(this.timer);this.page.off('response',this.listener);this.page.off('load',this.schedule);this.page.off('requestfinished',this.schedule);this.entries.clear();this.urls.clear();this.listeners.clear();this.bytes=0;return(this.priming??Promise.resolve()).finally(async()=>{const session=await this.sourceSession?.catch(()=>undefined);await session?.detach().catch(()=>{});});}
}
