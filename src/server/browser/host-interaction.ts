import {createHash,randomUUID} from 'node:crypto';
import type {BrowserOwner,ChromeTabView} from '../../shared/chrome-browser.js';
import {chromeOwnerKey,type ChromeBrowserBackend,type HostInteractionPort} from './chrome/source.js';
import {browserError} from './network.js';

type Guard=()=>void;
interface Room {sourceOwner:BrowserOwner;controller?:string;transition:boolean;opening?:boolean;tail:Promise<unknown>}
type Transfer=(owner:BrowserOwner,input:{tabId:string},guard:Guard)=>Promise<ChromeTabView>;

/** Only deliberately published pages cross device boundaries. Source ownership
 * is private and distinct for every room; clients cannot manufacture it. */
export class HostInteractionBackend implements ChromeBrowserBackend,HostInteractionPort {
 private rooms=new Set<Room>();private receipts=new Map<string,{digest:string;value:Promise<any>}>();
 private endedWindows=new Map<string,boolean>();
 constructor(private backend:ChromeBrowserBackend,private transfer:Transfer,private restoreOwners:()=>BrowserOwner[]=()=>[]){}
 async restore(){await this.backend.restore();for(const sourceOwner of this.restoreOwners()){const key=chromeOwnerKey(sourceOwner);if(this.backend.list(sourceOwner).tabs.length&&![...this.rooms].some(room=>chromeOwnerKey(room.sourceOwner)===key))this.rooms.add({sourceOwner,transition:false,tail:Promise.resolve()});}}
 private receipt<T>(owner:BrowserOwner,id:string,input:unknown,work:()=>Promise<T>):Promise<T>{
  const key=JSON.stringify([chromeOwnerKey(owner),id]),digest=JSON.stringify(input),old=this.receipts.get(key);
  if(old)return old.digest===digest?old.value:Promise.reject(browserError('请求编号已用于其他操作。',409));
  if(this.receipts.size>=4096)return Promise.reject(browserError('网页交接请求已达上限，请关闭后重新启动主机浏览器服务。',429));
  const value=Promise.resolve().then(work);this.receipts.set(key,{digest,value});return value;
 }
 private entries(room:Room){return this.backend.list(room.sourceOwner).tabs;}
 private find(tabId:string){return [...this.rooms].find(room=>this.entries(room).some(tab=>tab.tabId===tabId));}
 private view(owner:BrowserOwner,room:Room,tab:ChromeTabView):ChromeTabView{
  const isController=!room.transition&&room.controller===chromeOwnerKey(owner);
  let catalogueUrl='';try{const url=new URL(tab.url);url.search='';url.hash='';catalogueUrl=url.href;}catch{/* No untrusted URL in a waiting catalogue. */}
  return {...tab,...(!isController?{url:catalogueUrl,leaseId:undefined,view:undefined}:{}),interaction:{controlled:!!room.controller||room.transition,isController,canReclaim:owner.kind==='local'}};
 }
 list(owner:BrowserOwner,guard:Guard=()=>{}){
  guard();const value=this.backend.list(owner,guard),tabs=[...value.tabs];
  for(const room of this.rooms){const entries=this.entries(room);if(!entries.length&&!room.opening){this.rooms.delete(room);continue;}tabs.push(...entries.map(tab=>this.view(owner,room,tab)));}
  return {...value,interactionProtocol:1,tabs};
 }
 private windowOwner(owner:BrowserOwner,windowId:string):BrowserOwner{
  const hex=createHash('sha256').update(JSON.stringify([chromeOwnerKey(owner),windowId])).digest('hex');
  return {kind:'paired',computerId:'host-interaction',sessionId:hex.slice(0,8)+'-'+hex.slice(8,12)+'-4'+hex.slice(13,16)+'-8'+hex.slice(17,20)+'-'+hex.slice(20,32),origin:'https://host-interaction.invalid'};
 }
 interactionOpen:HostInteractionPort['interactionOpen']=(owner,input,guard=()=>{})=>{
  guard();if(input.windowId&&this.endedWindows.has(chromeOwnerKey(this.windowOwner(owner,input.windowId))))return Promise.reject(browserError('这个浏览器标签已关闭。',410));return this.receipt(owner,input.requestId,{operation:'publish',input},async()=>{
   const {windowId,...open}=input,sourceOwner=windowId?this.windowOwner(owner,windowId):{kind:'paired' as const,computerId:'host-interaction',sessionId:randomUUID(),origin:'https://host-interaction.invalid'},key=chromeOwnerKey(sourceOwner);
   const check=()=>{guard();if(this.endedWindows.has(key))throw browserError('这个浏览器标签已关闭。',410);};check();
   let room=[...this.rooms].find(room=>chromeOwnerKey(room.sourceOwner)===key);if(!room){room={sourceOwner,opening:true,transition:false,tail:Promise.resolve()};this.rooms.add(room);}const current=room;
   return this.exclusive(current,async()=>{check();const existing=this.entries(current)[0];if(existing)return this.view(owner,current,existing);
    const tab=await this.backend.open(sourceOwner,open,guard);
    try{check();return this.view(owner,current,tab);}catch(error){await this.backend.closeTab(sourceOwner,{tabId:tab.tabId,requestId:randomUUID()}).catch(()=>{});throw error;}
   }).finally(()=>{current.opening=false;});
  });
 };
 interactionCloseWindow:HostInteractionPort['interactionCloseWindow']=async(owner,input,guard=()=>{})=>{
  guard();const key=chromeOwnerKey(this.windowOwner(owner,input.windowId));
  if(!this.endedWindows.has(key)&&this.endedWindows.size>=4096)throw browserError('浏览器标签关闭记录已满，请重启主机浏览器。',429);
  if(!this.endedWindows.has(key))this.endedWindows.set(key,false);await this.restore();guard();const room=[...this.rooms].find(room=>chromeOwnerKey(room.sourceOwner)===key);if(!room)return {closed:true,matched:this.endedWindows.get(key)===true};this.endedWindows.set(key,true);
  return this.exclusive(room,async()=>{guard();if(room.controller&&room.controller!==chromeOwnerKey(owner))return {closed:false,matched:true};
   for(const tab of this.entries(room).sort((a,b)=>Number(!!b.pending)-Number(!!a.pending)))await this.backend.closeTab(room.sourceOwner,{tabId:tab.tabId,requestId:input.requestId},guard);
   this.rooms.delete(room);return {closed:true,matched:true};
  });
 };
 private exclusive<T>(room:Room,work:()=>Promise<T>):Promise<T>{const value=room.tail.catch(()=>{}).then(work);room.tail=value.then(()=>{},()=>{});return value;}
 private async rotate(room:Room,guard:Guard){for(const tab of this.entries(room))if(!tab.pending)await this.transfer(room.sourceOwner,{tabId:tab.tabId},guard);}
 takeover:ChromeBrowserBackend['takeover']=async(owner,input,guard=()=>{})=>{
  guard();const room=this.find(input.tabId);if(!room)return this.backend.takeover(owner,input,guard);
  return this.receipt(owner,input.requestId,{operation:'claim',input},()=>this.exclusive(room,async()=>{
   guard();const key=chromeOwnerKey(owner);if(room.controller&&room.controller!==key)throw browserError('另一台设备正在操作此网页，请等待交还或由主机收回。',409);
   if(room.controller!==key){room.transition=true;try{await this.rotate(room,guard);guard();room.controller=key;}finally{room.transition=false;}}
   const tab=await this.backend.takeover(room.sourceOwner,input,this.control(owner,room,guard));return this.view(owner,room,tab);
  }));
 };
 interactionRelease:HostInteractionPort['interactionRelease']=async(owner,input,guard=()=>{})=>{
  guard();if(input.force&&owner.kind!=='local')throw browserError('只有主机本地可以收回其他设备的控制权。',403);
  return this.receipt(owner,input.requestId,{operation:'release',input},async()=>{
   guard();const room=this.find(input.tabId);if(!room)throw browserError('此网页未发布远程交互。',404);
   return this.exclusive(room,async()=>{
    guard();if(room.controller&&room.controller!==chromeOwnerKey(owner)&&!input.force)throw browserError('只能交还当前设备持有的网页。',403);
    room.transition=true;room.controller=undefined;
    try{await this.rotate(room,guard);guard();return {released:true as const};}finally{room.transition=false;}
   });
  });
 };
 websiteFill:NonNullable<ChromeBrowserBackend['websiteFill']>=async(owner,input,guard)=>this.run(owner,input,guard,(sourceOwner,check)=>{
  if(!this.backend.websiteFill)throw browserError('网页密码填充尚未就绪。',422);
  return this.backend.websiteFill(sourceOwner,input,check);
 });
 private control(owner:BrowserOwner,room:Room,guard:Guard):Guard{return()=>{guard();if(room.transition||room.controller!==chromeOwnerKey(owner))throw browserError('网页控制权已交还或由另一台设备持有。',403);};}
 private run<T>(owner:BrowserOwner,input:{tabId:string},guard:Guard,work:(sourceOwner:BrowserOwner,check:Guard)=>T):T{
  guard();const room=this.find(input.tabId),check=room?this.control(owner,room,guard):guard;check();return work(room?.sourceOwner??owner,check);
 }
 open:ChromeBrowserBackend['open']=(o,i,g)=>this.backend.open(o,i,g);
 closeTab:ChromeBrowserBackend['closeTab']=async(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.closeTab(p,i,c));
 command:ChromeBrowserBackend['command']=async(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.command(p,i,c));
 commandBatch:ChromeBrowserBackend['commandBatch']=async(o,i,g=()=>{})=>this.run(o,i.commands[0],g,(p,c)=>this.backend.commandBatch(p,i,c));
 snapshot:ChromeBrowserBackend['snapshot']=async(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.snapshot(p,i,c));
 updates:ChromeBrowserBackend['updates']=async(o,i,s,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.updates(p,i,s,c));
 resource:ChromeBrowserBackend['resource']=async(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.resource(p,i,c));
 network:NonNullable<ChromeBrowserBackend['network']>=(o,i,s,g=()=>{})=>this.run(o,i,g,(p,c)=>{if(!this.backend.network)throw browserError('网页资源通道尚未连接。',422);return this.backend.network(p,i,s,c);});
 media:NonNullable<ChromeBrowserBackend['media']>=(o,i,s,g=()=>{})=>this.run(o,i,g,(p,c)=>{if(!this.backend.media)throw browserError('原始媒体通道尚未连接。',422);return this.backend.media(p,i,s,c);});
 stream:NonNullable<ChromeBrowserBackend['stream']>=(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>{
  if(!this.backend.stream)throw browserError('文档同步通道尚未连接。',422);const reader=this.backend.stream(p,i,c);
  return {currentScope:reader.currentScope?()=>{c();return reader.currentScope!();}:undefined,
   read:(revision,cursor,version)=>{c();const value=reader.read(revision,cursor,version);c();return {...value,tabs:this.list(o,g).tabs};},
   subscribe:fn=>reader.subscribe(fn),resource:id=>{c();return reader.resource?.(id)??[];}};
 });
 renderMode:ChromeBrowserBackend['renderMode']=(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.renderMode(p,i,c));
 renderNext:ChromeBrowserBackend['renderNext']=(o,i,s,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.renderNext(p,i,s,c));
 renderFrame:ChromeBrowserBackend['renderFrame']=(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.renderFrame(p,i,c));
 renderPresented:ChromeBrowserBackend['renderPresented']=(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.renderPresented(p,i,c));
 renderInput:ChromeBrowserBackend['renderInput']=(o,i,g=()=>{})=>this.run(o,'commands'in i?i.commands[0]:i,g,(p,c)=>this.backend.renderInput(p,i,c));
 renderPause:ChromeBrowserBackend['renderPause']=(o,i,g=()=>{})=>this.run(o,i,g,(p,c)=>this.backend.renderPause(p,i,c));
 async close(){this.rooms.clear();this.receipts.clear();this.endedWindows.clear();await this.backend.close();}
}
