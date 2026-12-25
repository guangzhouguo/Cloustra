import {randomUUID,createHash} from 'node:crypto';
import type {Browser,Page} from 'playwright-core';
import type {DirectPrincipal} from './direct-manager.js';
import type {ChromeReceipt} from '../shared/chrome-browser.js';
import type {ChromeRenderCommand,ChromeRenderInput,ChromeRenderScope} from '../shared/chrome-render.js';
import {ChromeRenderView} from './browser/chrome/render-view.js';
import {failure} from './onlyoffice-protocol.js';
import {openEditorPage,closeEditorPage,readEditorState,hostChrome,type HostEditorLaunch,type EditorPageState} from './onlyoffice-view-page.js';

type Guard=()=>void;
type Size={width:number;height:number};
interface Options {
  launch:(owner:DirectPrincipal,id:string)=>Promise<HostEditorLaunch>;
  assertAccess:(owner:DirectPrincipal)=>void|Promise<void>;
  executablePath?:string;
}
interface Room {
  id:string; owner:DirectPrincipal; ownerKey:string; lastUse:number; dead:boolean; tail:Promise<void>;
  scope:ChromeRenderScope; sequence:number; starts:Set<string>; currentStart?:string;
  receipts:Map<string,{digest:string;receipt:ChromeReceipt}>;
  page?:Page; browser?:Browser; capture?:ChromeRenderView; state:EditorPageState;
}
const identity=(p:DirectPrincipal)=>JSON.stringify([p.computerId,p.sessionId,p.origin,p.preview]);
const idleMs=30*60*1000;
const noView=()=>failure(410,'主机编辑画面已结束。');
const stale=()=>failure(409,'编辑画面已变化，请重新连接。');
const scopeMatches=(a:ChromeRenderScope,b:ChromeRenderScope)=>a.tabId===b.tabId&&a.documentId===b.documentId&&a.viewId===b.viewId&&a.leaseId===b.leaseId;

/** Each room owns a single ephemeral Chromium process serving one previously authorized Docs session. */
export class OnlyOfficeViews {
  private rooms=new Map<string,Room>();
  private timer?:ReturnType<typeof setInterval>;
  private disposed=false;
  private checking=false;
  constructor(private options:Options){}
  available(){return !!hostChrome(this.options.executablePath);}
  private active(room:Room){if(this.disposed||room.dead||this.rooms.get(room.id)!==room)throw noView();}
  private async authorized(owner:DirectPrincipal,guard:Guard){guard();await this.options.assertAccess(owner);guard();}
  private async owned(owner:DirectPrincipal,id:string,guard:Guard){
    await this.authorized(owner,guard);
    const room=this.rooms.get(id);if(!room)throw noView();
    if(room.ownerKey!==identity(owner))throw failure(403,'此编辑画面属于其他设备。');
    this.active(room);room.lastUse=Date.now();return room;
  }
  private queue<T>(room:Room,action:()=>Promise<T>):Promise<T>{
    const work=room.tail.then(()=>{this.active(room);return action();});
    room.tail=work.then(()=>{},()=>{});return work;
  }
  private async release(room:Room){
    const {capture,browser}=room;room.capture=undefined;room.page=undefined;room.browser=undefined;
    await Promise.allSettled([capture?.dispose(),browser?.close()]);
  }
  private drop(room:Room){
    room.dead=true;if(this.rooms.get(room.id)===room)this.rooms.delete(room.id);return this.release(room);
  }
  private async sweep(){
    if(this.checking)return;this.checking=true;
    try{await Promise.all([...this.rooms.values()].map(async room=>{
      try{await this.options.assertAccess(room.owner);}catch{await this.drop(room);return;}
      if(Date.now()-room.lastUse>(room.state.ended?60000:idleMs))await this.drop(room);
    }));}finally{this.checking=false;if(!this.rooms.size){clearInterval(this.timer);this.timer=undefined;}}
  }
  private capture(room:Room,scope:ChromeRenderScope){
    this.active(room);
    if(!room.capture||!scopeMatches(room.scope,scope))throw stale();
    return room.capture;
  }
  async start(owner:DirectPrincipal,id:string,options:Size&{requestId:string},guard:Guard){
    await this.authorized(owner,guard);if(this.disposed)throw noView();
    const ownerKey=identity(owner),existing=this.rooms.get(id);
    if(existing&&existing.ownerKey!==ownerKey)throw failure(403,'此编辑画面属于其他设备。');
    if(!existing){
      const live=[...this.rooms.values()].filter(v=>!v.state.ended);
      if(live.length>=4||live.filter(v=>v.ownerKey===ownerKey).length>=2||this.rooms.size>=64)throw failure(429,'主机编辑窗口已满，请先关闭其他文档。');
    }
    const room:Room=existing??{id,owner:{...owner},ownerKey,lastUse:Date.now(),dead:false,tail:Promise.resolve(),scope:{tabId:id,documentId:id,leaseId:randomUUID(),viewId:randomUUID()},sequence:0,starts:new Set(),receipts:new Map(),state:{ready:false,dirty:false,ended:false}};
    this.rooms.set(id,room);room.lastUse=Date.now();
    if(!this.timer){this.timer=setInterval(()=>void this.sweep(),5000);this.timer.unref();}
    return this.queue(room,async()=>{
      await this.authorized(owner,guard);this.active(room);
      if(room.page)await this.status(room);
      if(room.state.ended)throw noView();
      if(room.currentStart!==options.requestId&&room.starts.has(options.requestId))throw stale();
      if(!room.page){
        try{
          const executable=hostChrome(this.options.executablePath);if(!executable)throw failure(503,'主机需要安装 Chromium 或 Google Chrome。');
          const launch=await this.options.launch(owner,id);this.active(room);
          room.page=await openEditorPage(launch,id,{width:options.width,height:options.height},executable,browser=>{this.active(room);room.browser=browser;});
          this.active(room);room.state=await readEditorState(room.page);
          room.page.once('close',()=>{if(!room.dead&&!room.state.ended)void this.drop(room);});
        }catch(error){await this.drop(room);if((error as {status?:number}).status)throw error;throw failure(503,'主机未能启动文档编辑画面，请检查浏览器与文档服务后重试。');}
      }
      if(!room.capture||room.currentStart!==options.requestId){
        if(room.starts.size>=512)throw failure(429,'此编辑会话已多次重连，请保存并重新打开。');
        const old=room.capture;room.capture=undefined;await old?.dispose();
        room.scope={...room.scope,viewId:randomUUID()};room.receipts.clear();
        const capture=await ChromeRenderView.attach(room.page,{width:options.width,height:options.height,assertActive:()=>{guard();this.active(room);},onIdle:()=>{if(room.capture===capture)room.capture=undefined;}});
        room.capture=capture;room.starts.add(options.requestId);room.currentStart=options.requestId;
      }
      await this.authorized(owner,guard);this.active(room);
      return {scope:{...room.scope},lastSeq:room.sequence,dirty:room.state.dirty};
    });
  }
  async next(owner:DirectPrincipal,id:string,body:ChromeRenderScope&{afterFrameId?:string;waitMs:number},signal:AbortSignal,guard:Guard){
    const room=await this.owned(owner,id,guard),view=this.capture(room,body);
    let value;
    try{value=await view.next(body.afterFrameId,signal,body.waitMs);}
    catch(error){
      // A resize invalidates frames already being requested. A fresh poll on the same capture will see the new viewport.
      if((error as {status?:number}).status!==409)throw error;
      signal.throwIfAborted();
    }
    await this.authorized(owner,guard);
    if(this.capture(room,body)!==view)throw stale();
    return value??null;
  }
  async frame(owner:DirectPrincipal,id:string,body:ChromeRenderScope&{frameId:string;offset:number},guard:Guard){
    const room=await this.owned(owner,id,guard);return this.capture(room,body).chunk(body.frameId,body.offset);
  }
  async presented(owner:DirectPrincipal,id:string,body:ChromeRenderScope&{frameId:string},guard:Guard){
    const room=await this.owned(owner,id,guard);this.capture(room,body).presented(body.frameId);return {ok:true};
  }
  async input(owner:DirectPrincipal,id:string,body:ChromeRenderInput,guard:Guard){
    const room=await this.owned(owner,id,guard);
    return this.queue(room,async()=>{
      const receipts:ChromeReceipt[]=[];
      for(const command of 'commands'in body?body.commands:[body]){
        await this.authorized(owner,guard);const receipt=await this.apply(room,command,guard);receipts.push(receipt);
        if(receipt.phase!=='dispatched')break;
      }
      guard();return 'commands'in body?{receipts}:receipts[0];
    });
  }
  private async apply(room:Room,cmd:ChromeRenderCommand,guard:Guard){
    const view=this.capture(room,cmd),action=cmd.action;
    if(['navigate','back','forward','reload'].includes(action.kind))throw failure(403,'文档编辑窗口仅支持当前文件。');
    const digest=createHash('sha256').update(JSON.stringify(cmd)).digest('hex'),prior=room.receipts.get(cmd.requestId);
    if(prior){if(prior.digest!==digest)throw failure(409,'该操作编号已被使用。');return prior.receipt;}
    if(cmd.seq<=room.sequence)throw stale();
    if(action.kind!=='viewport'&&action.kind!=='pointerCancel')await view.validate(action,cmd.frameId!,cmd.viewportId!);
    guard();this.capture(room,cmd);room.sequence=cmd.seq;
    const receipt:ChromeReceipt={requestId:cmd.requestId,phase:'unknown',seq:cmd.seq,leaseId:cmd.leaseId};
    room.receipts.set(cmd.requestId,{digest,receipt});if(room.receipts.size>512)room.receipts.delete(room.receipts.keys().next().value!);
    try{await view.apply(action,()=>{guard();this.capture(room,cmd);},cmd.viewportId);receipt.phase='dispatched';}catch(error){if((error as {status?:number}).status)throw error;}
    return receipt;
  }
  async pause(owner:DirectPrincipal,id:string,scope:ChromeRenderScope,guard:Guard){
    const room=await this.owned(owner,id,guard);
    return this.queue(room,async()=>{guard();if(scopeMatches(room.scope,scope)){const view=room.capture;room.capture=undefined;await view?.dispose();}return {ok:true};});
  }
  private async status(room:Room,close=false){
    if(room.page&&!room.state.ended){
      room.state=close?await closeEditorPage(room.page):await readEditorState(room.page);
      if(room.state.ended)await this.release(room);
    }
    return {...room.state};
  }
  async state(owner:DirectPrincipal,id:string,guard:Guard){
    const room=await this.owned(owner,id,guard);
    return this.queue(room,async()=>{guard();const result=await this.status(room);await this.authorized(owner,guard);return result;});
  }
  async close(owner:DirectPrincipal,id:string,guard:Guard){
    const room=await this.owned(owner,id,guard);
    return this.queue(room,async()=>{await this.authorized(owner,guard);return this.status(room,true);});
  }
  async dispose(){
    clearInterval(this.timer);this.disposed=true;
    const rooms=[...this.rooms.values()];
    await Promise.all(rooms.map(async room=>{await this.drop(room);await room.tail;}));
  }
}
