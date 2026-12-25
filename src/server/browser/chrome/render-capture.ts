import type {Page,CDPSession} from 'playwright-core';
import {randomUUID,createHash} from 'node:crypto';
import {CHROME_RENDER_LIMITS,type ChromeRenderFrame} from '../../../shared/chrome-render.js';
import {browserError} from '../network.js';
interface Options {width:number;height:number;assertActive?:()=>void;onFrame:(frame:ChromeRenderFrame,bytes:Buffer)=>void;onInvalidated:(viewportId:string)=>void;onError:(error:Error)=>void}
type Paint={data:string;metadata:{deviceWidth:number;deviceHeight:number;scrollOffsetX:number;scrollOffsetY:number;timestamp?:number}};
export function jpegSize(bytes:Buffer):{width:number;height:number}|undefined{
 if(bytes.length<4||bytes.readUInt16BE(0)!==0xffd8)return;let at=2;
 while(at+3<bytes.length){if(bytes[at++]!==0xff)return;while(bytes[at]===0xff)at++;const marker=bytes[at++];if(marker===0xda||marker===0xd9)return;if(at+2>bytes.length)return;const length=bytes.readUInt16BE(at);if(length<2||at+length>bytes.length)return;if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker))return length<8?undefined:{height:bytes.readUInt16BE(at+3),width:bytes.readUInt16BE(at+5)};at+=length;}
}
/** Chrome paints, the client decodes; original website code never executes on the display device. */
export class ChromeRenderCapture {
 private viewportId=randomUUID();private width=0;private height=0;private closed=false;private resizing=false;private generation=0;
 private sampling?:Promise<void>;private sampleAgain=false;private fallbackDigest='';
 private digest='';private lastSent=0;private published=0;private pending?:Paint;private timer?:ReturnType<typeof setTimeout>;private recovery?:ReturnType<typeof setTimeout>;private ignoreBefore=0;
 private constructor(private page:Page,private cdp:CDPSession,private options:Options){}
 static async attach(page:Page,options:Options){options.assertActive?.();const cdp=await page.context().newCDPSession(page),capture=new ChromeRenderCapture(page,cdp,options);try{options.assertActive?.();capture.cdp.on('Page.screencastFrame',capture.paint);page.on('framenavigated',capture.navigation);page.on('close',capture.pageClosed);await capture.resize(options.width,options.height,options.assertActive);return capture;}catch(error){await capture.dispose();throw error;}}
 private invalidate(){this.generation++;this.viewportId=randomUUID();this.digest='';this.fallbackDigest='';this.pending=undefined;clearTimeout(this.timer);clearTimeout(this.recovery);this.timer=undefined;this.ignoreBefore=Date.now()/1000;this.options.onInvalidated(this.viewportId);}
 private recoverInitial(){const generation=this.generation,published=this.published;clearTimeout(this.recovery);this.recovery=setTimeout(()=>{if(!this.closed&&generation===this.generation&&published===this.published)void this.initial().catch(()=>{if(!this.closed)this.options.onError(browserError('初始网页画面暂不可用。',502));});},300);}
 private navigation=(frame:unknown)=>{if(frame===this.page.mainFrame()&&!this.closed){this.invalidate();this.recoverInitial();}};
 private pageClosed=()=>{if(!this.closed){this.options.onError(browserError('主机 Chrome 标签已关闭。',410));void this.dispose();}};
 private publish(data:string,x:number,y:number){
  if(this.closed||this.resizing)return;const bytes=Buffer.from(data,'base64'),size=jpegSize(bytes);if(!size||size.width!==this.width||size.height!==this.height)return;
  if(bytes.length>CHROME_RENDER_LIMITS.frameBytes){this.options.onError(browserError('网页画面超过传输上限。',413));return;}
  const digest=createHash('sha256').update(bytes).digest('hex');if(digest===this.digest)return;this.digest=digest;this.lastSent=Date.now();this.published++;
  this.options.onFrame({frameId:randomUUID(),viewportId:this.viewportId,width:this.width,height:this.height,scrollX:x,scrollY:y,size:bytes.length,mime:'image/jpeg'},bytes);
 }
 private flush=()=>{this.timer=undefined;const value=this.pending;this.pending=undefined;if(!value)return;
  const bytes=Buffer.from(value.data,'base64'),size=jpegSize(bytes);
  if(size&&(size.width!==this.width||size.height!==this.height)){
   // Native Chrome windows can clamp narrow viewports. Screencast scales that
   // larger surface, so sample the CSS viewport instead of rescaling coordinates.
   const digest=createHash('sha256').update(bytes).digest('hex');if(digest===this.fallbackDigest)return;this.fallbackDigest=digest;
   void this.initial().catch(()=>{if(!this.closed)this.options.onError(browserError('网页画面暂不可用。',502));});return;
  }
  this.publish(value.data,value.metadata.scrollOffsetX,value.metadata.scrollOffsetY);
 };
 private paint=(event:Paint)=>{
  void this.cdp.send('Page.screencastFrameAck',{sessionId:(event as Paint&{sessionId:number}).sessionId}).catch(()=>{});
  if(this.closed||this.resizing||event.metadata.timestamp!==undefined&&event.metadata.timestamp<this.ignoreBefore)return;this.pending=event;
  const remaining=1000/CHROME_RENDER_LIMITS.fps-(Date.now()-this.lastSent);if(remaining<=0)this.flush();else if(!this.timer)this.timer=setTimeout(this.flush,remaining);
 };
 private async initial(){
  if(this.sampling){this.sampleAgain=true;return this.sampling;}
  const work=(async()=>{do{this.sampleAgain=false;const generation=this.generation,published=this.published;
   const metrics=await this.cdp.send('Page.getLayoutMetrics'),viewport=metrics.cssVisualViewport;
   const value=await this.cdp.send('Page.captureScreenshot',{format:'jpeg',quality:70,captureBeyondViewport:true,fromSurface:true,clip:{x:viewport.pageX,y:viewport.pageY,width:this.width,height:this.height,scale:1}});
   if(!this.closed&&generation===this.generation&&published===this.published)this.publish(value.data,viewport.pageX,viewport.pageY);
  }while(this.sampleAgain&&!this.closed);})();this.sampling=work;
  try{await work;}finally{if(this.sampling===work)this.sampling=undefined;}
 }

 get viewport(){return {viewportId:this.viewportId,width:this.width,height:this.height};}
 async layout(){const value=await this.cdp.send('Page.getLayoutMetrics');return {scrollX:value.cssVisualViewport.pageX,scrollY:value.cssVisualViewport.pageY};}
 async resize(width:number,height:number,assertActive:()=>void=()=>{}){
  const check=()=>{assertActive();if(this.closed)throw browserError('网页画面已关闭。',410);};check();if(!Number.isFinite(width)||!Number.isFinite(height))throw browserError('页面尺寸无效。');width=Math.max(CHROME_RENDER_LIMITS.minSide,Math.min(CHROME_RENDER_LIMITS.maxWidth,Math.round(width)));height=Math.max(CHROME_RENDER_LIMITS.minSide,Math.min(CHROME_RENDER_LIMITS.maxHeight,Math.round(height)));if(width===this.width&&height===this.height)return;
  // Apply pixel metrics on the capture session too: Chrome's native window may
  // constrain its compositor independently of Playwright's layout viewport.
  this.resizing=true;this.width=width;this.height=height;this.invalidate();try{check();await this.cdp.send('Page.stopScreencast');check();await this.page.setViewportSize({width,height});check();await this.cdp.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});check();}finally{this.resizing=false;}await this.cdp.send('Page.startScreencast',{format:'jpeg',quality:70,maxWidth:width,maxHeight:height,everyNthFrame:1});check();this.recoverInitial();
 }
 async dispose(){if(this.closed)return;this.closed=true;clearTimeout(this.timer);clearTimeout(this.recovery);this.pending=undefined;this.cdp.off('Page.screencastFrame',this.paint);this.page.off('framenavigated',this.navigation);this.page.off('close',this.pageClosed);await this.cdp.send('Page.stopScreencast').catch(()=>{});await this.cdp.detach().catch(()=>{});}
}
