import {createHash,randomUUID} from 'node:crypto';
import type {Page,Frame} from 'playwright-core';
import type {BrowserVerificationFrame,BrowserVerificationInput} from '../../shared/browser.js';
import type {BrowserVerificationStream} from './ports.js';
import {browserError} from './network.js';

type Picture=Omit<BrowserVerificationFrame,'verificationId'>;
const keys=new Set(['Tab','Shift+Tab','Enter','Space','Backspace','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape']);
/** SOF dimensions let us reject a resized Chrome surface without decoding it. */
function jpegSize(data:Buffer):{width:number;height:number}|undefined{
  if(data.length<4||data.readUInt16BE(0)!==0xffd8)return;
  let offset=2;
  while(offset+3<data.length){
    if(data[offset++]!==0xff)return;
    while(data[offset]===0xff)offset++;
    const marker=data[offset++];if(marker===0xda||marker===0xd9)return;
    if(offset+2>data.length)return;
    const length=data.readUInt16BE(offset);if(length<2||offset+length>data.length)return;
    if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){
      if(length<8)return;
      return {height:data.readUInt16BE(offset+3),width:data.readUInt16BE(offset+5)};
    }
    offset+=length;
  }
}
/** Pixels and human input stay in this connection, never in an agent snapshot. */
export async function streamVerificationPage(options:{page:Page;initial:Picture;signal?:AbortSignal;capture:()=>Promise<Picture>;kind:()=> 'challenge'|'results'|null;onFrame:(frame:Picture)=>void;onError:(error:Error)=>void;hide:(text:string)=>void}):Promise<BrowserVerificationStream>{
  const {page,signal}=options;
  const initializing=async<T>(operation:Promise<T>):Promise<T>=>{
    if(!signal)return operation;
    signal.throwIfAborted();let abort!:()=>void;
    try{return await Promise.race([operation,new Promise<never>((_,reject)=>{abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});})]);}
    finally{signal.removeEventListener('abort',abort);}
  };
  const connecting=page.context().newCDPSession(page);
  void connecting.then(session=>{if(signal?.aborted)void session.detach().catch(()=>{});},()=>{});
  const cdp=await initializing(connecting);
  let closed=false,epoch=0,paintSequence=0,lastDigest='',lastId='',capturing=false,inputBusy=false;
  let lastSent=0,ignoreBefore=0,pending:undefined|{data:string;width:number;height:number;scrollX:number;scrollY:number;usable:boolean};
  let flushTimer:ReturnType<typeof setTimeout>|undefined;
  const receipts=new Map<string,{epoch:number;url:string;time:number;width:number;height:number;scrollX:number;scrollY:number}>();
  let scrollX=0,scrollY=0;
  const fail=(status=502)=>options.onError(browserError(status===403?'当前网页已离开验证页面。':status===410?'主机网页已关闭。':'画面连接中断，正在重新连接。',status));
  const publish=(encoded:string,width:number,height:number,x:number,y:number)=>{
    if(closed)return;
    const kind=options.kind();if(!kind){fail(403);return;}
    if(x!==scrollX||y!==scrollY){scrollX=x;scrollY=y;receipts.clear();lastDigest='';}
    const digest=createHash('sha256').update(encoded).digest('hex');
    const id=digest===lastDigest&&receipts.has(lastId)?lastId:randomUUID();
    lastDigest=digest;lastId=id;
    receipts.set(id,{epoch,url:page.url(),time:Date.now(),width,height,scrollX:x,scrollY:y});
    while(receipts.size>64)receipts.delete(receipts.keys().next().value!);
    options.onFrame({id,width,height,image:`data:image/jpeg;base64,${encoded}`,pageKind:kind});
  };
  const flush=()=>{
    clearTimeout(flushTimer);flushTimer=undefined;
    if(!pending||closed)return;
    const value=pending;pending=undefined;lastSent=Date.now();
    // Chrome can transiently encode the old 1280px surface after reconnect,
    // while its metadata already reports the 480px emulated screen. Stretching
    // that raster would make human input hit a different part of the page.
    if(!value.usable){void refresh();return;}
    publish(value.data,value.width,value.height,value.scrollX,value.scrollY);
  };
  const invalidate=()=>{epoch++;ignoreBefore=Date.now()/1000;receipts.clear();lastDigest='';pending=undefined;clearTimeout(flushTimer);flushTimer=undefined;};
  const navigated=(frame:Frame)=>{if(frame===page.mainFrame())invalidate();};
  const pageClosed=()=>{if(!closed)fail(410);void close();};
  async function close(){
    if(closed)return;closed=true;clearInterval(keepAlive);clearTimeout(flushTimer);pending=undefined;receipts.clear();
    signal?.removeEventListener('abort',aborted);
    page.off('framenavigated',navigated);page.off('close',pageClosed);
    // Detach even when Chrome never acknowledges stopScreencast.
    void cdp.send('Page.stopScreencast').catch(()=>{});
    let timer:ReturnType<typeof setTimeout>|undefined;
    try{await Promise.race([cdp.detach().catch(()=>{}),new Promise<void>(resolve=>{timer=setTimeout(resolve,1000);})]);}
    finally{clearTimeout(timer);}
  }
  const aborted=()=>{void close();};
  async function refresh(){
    if(closed||capturing)return;capturing=true;
    try{
      const before=epoch,sequence=paintSequence,started=Date.now()/1000,start=(await cdp.send('Page.getLayoutMetrics')).cssVisualViewport,frame=await options.capture();
      const metrics=await cdp.send('Page.getLayoutMetrics');
      const end=metrics.cssVisualViewport;
      if(before===epoch&&sequence===paintSequence&&!closed&&start.pageX===end.pageX&&start.pageY===end.pageY){
        // A slow refresh must never overwrite a newer painted state. Discard
        // throttled frames captured before this refresh as well.
        pending=undefined;clearTimeout(flushTimer);flushTimer=undefined;ignoreBefore=Math.max(ignoreBefore,started);
        publish(frame.image.split(',')[1],frame.width,frame.height,end.pageX,end.pageY);
      }
    }catch(error){if(!closed)fail((error as {status?:number}).status);}
    finally{capturing=false;}
  }
  const keepAlive=setInterval(()=>{void refresh();},15000);keepAlive.unref();
  signal?.addEventListener('abort',aborted,{once:true});
  page.on('framenavigated',navigated);page.on('close',pageClosed);
  cdp.on('Page.screencastFrame',event=>{
    // Acknowledge Chrome immediately; network backpressure is handled separately.
    void cdp.send('Page.screencastFrameAck',{sessionId:event.sessionId}).catch(()=>{});
    if(closed)return;
    const m=event.metadata;
    if(m.timestamp!==undefined&&m.timestamp<ignoreBefore)return;
    const width=Math.round(m.deviceWidth),height=Math.round(m.deviceHeight),size=jpegSize(Buffer.from(event.data,'base64'));
    const usable=!!size&&size.width===width&&size.height===height;
    // Invalid rasters cannot supersede a correctly clipped recovery capture.
    // Valid pending frames still invalidate an older asynchronous capture.
    if(usable)paintSequence++;
    pending={data:event.data,width,height,scrollX:m.scrollOffsetX,scrollY:m.scrollOffsetY,usable};
    if(Date.now()-lastSent>=80)flush();
    else if(!flushTimer)flushTimer=setTimeout(flush,80-(Date.now()-lastSent));
  });
  try{
    const metrics=await initializing(cdp.send('Page.getLayoutMetrics'));
    publish(options.initial.image.split(',')[1],options.initial.width,options.initial.height,metrics.cssVisualViewport.pageX,metrics.cssVisualViewport.pageY);
    await initializing(cdp.send('Emulation.setDeviceMetricsOverride',{width:480,height:800,deviceScaleFactor:1,mobile:false,screenWidth:480,screenHeight:800}));
    await initializing(cdp.send('Emulation.setVisibleSize',{width:480,height:800}));
    await initializing(cdp.send('Page.startScreencast',{format:'jpeg',quality:70,maxWidth:480,maxHeight:800,everyNthFrame:1}));
  }catch(error){await close();throw error;}
  return {close,refresh,async input(input:Pick<BrowserVerificationInput,'frameId'|'action'>){
    if(closed)throw browserError('此接管窗口已关闭。',410);
    const receipt=receipts.get(input.frameId),action=input.action;
    if(!receipt||receipt.epoch!==epoch||receipt.url!==page.url()||Date.now()-receipt.time>30000)throw browserError('画面已变化，请核对新画面后操作。',409);
    if(options.kind()!=='challenge')throw browserError('验证已结束，请继续任务。',403);
    if(inputBusy)throw browserError('上一个操作尚未确认。',409);
    switch(action.kind){
      case 'click':if(!Number.isFinite(action.x)||!Number.isFinite(action.y)||action.x<0||action.y<0||action.x>=receipt.width||action.y>=receipt.height)throw browserError('点击位置无效。');break;
      case 'scroll':if(!Number.isFinite(action.deltaY)||!action.deltaY||Math.abs(action.deltaY)>2000)throw browserError('滚动距离无效。');break;
      case 'key':if(!keys.has(action.key))throw browserError('按键无效。');break;
      case 'text':if(typeof action.text!=='string'||!action.text||action.text.length>2000)throw browserError('文字长度无效。');options.hide(action.text);break;
      default:throw browserError('操作无效。');
    }
    inputBusy=true;
    try{
      const viewport=(await cdp.send('Page.getLayoutMetrics')).cssVisualViewport;
      if(closed||receipt.epoch!==epoch||receipt.url!==page.url()||viewport.pageX!==receipt.scrollX||viewport.pageY!==receipt.scrollY){
        invalidate();throw browserError('画面已变化，请核对新画面后操作。',409);
      }
      // Acknowledge dispatch, not navigation/download/font readiness or a subsequent screenshot.
      switch(action.kind){
        case 'click':await page.mouse.click(action.x,action.y);break;
        case 'scroll':invalidate();await page.mouse.wheel(0,action.deltaY);break;
        case 'key':invalidate();await page.keyboard.press(action.key);break;
        case 'text':await page.keyboard.insertText(action.text);break;
      }
    }catch(error){if((error as {status?:number}).status===409)throw error;throw browserError('操作结果未确认，请查看新画面；不会自动重发。',502);}
    finally{inputBusy=false;}
  }};
}
