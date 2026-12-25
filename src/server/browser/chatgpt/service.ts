import {createHash,randomUUID} from 'node:crypto';
import type {Page} from 'playwright-core';
import type {ChatGptBrowserView,ChatGptLoginAction,ChatGptLoginFrame,ChatGptWindowOwner} from '../../../shared/chatgpt-browser.js';
import {VERIFICATION_IMAGE_LIMIT} from '../../../shared/direct-verification.js';
import {DIRECT_LIMITS} from '../../../shared/direct-protocol.js';
import {browserVerificationInputSchema} from '../../../shared/remote/browser.js';
import {browserError} from '../network.js';
import type {ChatGptBrowserHost} from './host.js';
import type {ChatGptBrowserStore} from './store.js';
import {observeChatGptPage} from './page.js';
import type {ChatGptQualificationService} from './qualification.js';
type Guard=()=>void;
interface Receipt {frame:ChatGptLoginFrame;digest:string;url:string;at:number}
interface Window {id:string;generation:string;owner:ChatGptWindowOwner;authorized:Guard;frame?:Receipt;inputs:Set<string>}
const sameOwner=(a:ChatGptWindowOwner,b:ChatGptWindowOwner)=>JSON.stringify(a)===JSON.stringify(b);
const frameLimit=Math.min(VERIFICATION_IMAGE_LIMIT,DIRECT_LIMITS.responseBytes-65536);

export class ChatGptBrowserService {
 private window?:Window;
 private opened=false;
 private pageOwner?:ChatGptWindowOwner;
 private discardPage=false;
 private readonly opens=new Map<string,{windowId:string;generation:string;owner:ChatGptWindowOwner}>();
 constructor(private readonly options:{host:ChatGptBrowserHost;store:ChatGptBrowserStore;qualification?:ChatGptQualificationService}){}
 get hasWindow():boolean{this.reapWindow();return !!this.window;}
 async status(owner?:ChatGptWindowOwner):Promise<ChatGptBrowserView>{
  const base={generation:this.options.store.connection().generation,canCreateChat:false};
  if(!this.opened)return {...base,stage:'signed-out',reason:'请在云舱浏览器内登录 ChatGPT。'};
  if(this.options.host.busy)return {...base,stage:'checking',reason:'浏览器正在处理操作。'};
  if(owner&&!this.hasWindow&&this.options.qualification){const qualified=await this.options.qualification.status(owner);if(qualified)return qualified;}
  try{const observed=await this.options.host.withPage(observeChatGptPage);return {...base,stage:observed.mode==='chat'?'web-ready':'login',reason:observed.mode==='chat'?'网页登录可用，原生连接尚未验证。':'请在真实网页完成登录；无法识别的页面不会开放新建。'};}
  catch{return {...base,stage:'unavailable',reason:'ChatGPT 浏览器暂不可用，请重新打开登录窗口。'};}
 }
 private owned(owner:ChatGptWindowOwner,id:string,guard:Guard):Window{
  guard();const window=this.window;
  if(!window||window.id!==id||window.generation!==this.options.store.connection().generation)throw browserError('登录窗口已失效，请重新打开。',409);
  if(!sameOwner(window.owner,owner))throw browserError('此登录窗口属于另一台管理设备。',403);
  return window;
 }
 private reapWindow():void{
  if(!this.window)return;
  try{this.window.authorized();if(this.window.generation!==this.options.store.connection().generation){this.window=undefined;this.discardPage=true;}}catch{this.window=undefined;this.discardPage=true;}
 }
 async open(owner:ChatGptWindowOwner,requestId:string,guard:Guard=()=>{},authorized:Guard=guard):Promise<{windowId:string;generation:string}>{
  guard();this.reapWindow();const existing=this.opens.get(requestId);
  if(existing){this.owned(owner,existing.windowId,guard);return {windowId:existing.windowId,generation:existing.generation};}
  if(this.window&&!sameOwner(this.window.owner,owner))throw browserError('另一台管理设备正在使用登录窗口。',409);
  if(this.options.host.busy)throw browserError('浏览器正在执行任务，请稍后打开。',409);
  if(this.opens.size>=64)throw browserError('打开窗口次数过多，请重新启动连接服务。',429);
  return this.options.host.withPage(async page=>{
   guard();this.reapWindow();const duplicate=this.opens.get(requestId);
   if(duplicate){this.owned(owner,duplicate.windowId,guard);return {windowId:duplicate.windowId,generation:duplicate.generation};}
   if(this.window&&!sameOwner(this.window.owner,owner))throw browserError('另一台管理设备正在使用登录窗口。',409);
   if(!this.opened||!this.options.host.allowsNavigation(page.url())){
    try{await page.goto(this.options.host.entryUrl,{waitUntil:'domcontentloaded'});}catch{throw browserError('ChatGPT 页面未加载，请检查主机网络后重新打开。',502);}
   }
   guard();this.opened=true;this.pageOwner=owner;this.discardPage=false;
   const result={windowId:randomUUID(),generation:this.options.store.connection().generation};
   this.window={id:result.windowId,generation:result.generation,owner,authorized,inputs:new Set()};this.opens.set(requestId,{...result,owner});return result;
  },{fresh:()=>{this.reapWindow();return this.discardPage||!!this.pageOwner&&!sameOwner(this.pageOwner,owner);}});
 }
 private async capture(page:Page,window:Window,guard:Guard):Promise<Receipt>{
  this.owned(window.owner,window.id,guard);const url=page.url();
  if(!this.options.host.allowsNavigation(url))throw browserError('登录页面已离开允许的站点，请重新打开。',403);
  const viewport=page.viewportSize()??{width:480,height:800},session=await page.context().newCDPSession(page);
  let timer:ReturnType<typeof setTimeout>|undefined;let image:string;
  try{
   const capture=(async()=>{const {cssVisualViewport:v}=await session.send('Page.getLayoutMetrics');return session.send('Page.captureScreenshot',{format:'jpeg',quality:65,fromSurface:true,captureBeyondViewport:false,optimizeForSpeed:true,clip:{x:v.pageX,y:v.pageY,...viewport,scale:1}});})();
   const result=await Promise.race([capture,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(browserError('画面读取超时，请重新核对。',502)),2500);})]);image='data:image/jpeg;base64,'+result.data;
  }catch{throw browserError('画面读取失败，请重新核对。',502);}finally{clearTimeout(timer);await session.detach().catch(()=>{});}
  this.owned(window.owner,window.id,guard);
  if(page.url()!==url)throw browserError('网页已变化，请刷新画面。',409);
  if(image.length>frameLimit)throw browserError('登录画面超过当前传输限制，请稍后重试。',413);
  const digest=createHash('sha256').update(image).digest('hex'),previous=window.frame,at=Date.now();
  const receipt=previous&&previous.digest===digest&&previous.url===url&&at-previous.at<30000?previous:{frame:{id:randomUUID(),windowId:window.id,generation:window.generation,origin:new URL(url).origin,...viewport,image},digest,url,at};
  window.frame=receipt;return receipt;
 }
 async frame(owner:ChatGptWindowOwner,id:string,previousFrameId?:string,guard:Guard=()=>{}):Promise<ChatGptLoginFrame|null>{
  this.owned(owner,id,guard);if(this.options.host.busy)throw browserError('浏览器正在处理操作，请稍后刷新。',409);
  return this.options.host.withPage(async page=>{const window=this.owned(owner,id,guard),receipt=await this.capture(page,window,guard);return receipt.frame.id===previousFrameId?null:receipt.frame;});
 }
 async input(owner:ChatGptWindowOwner,input:{requestId:string;windowId:string;generation:string;frameId:string;action:ChatGptLoginAction},guard:Guard=()=>{}):Promise<ChatGptLoginFrame>{
  browserVerificationInputSchema.shape.action.parse(input.action);
  this.owned(owner,input.windowId,guard);if(this.options.host.busy)throw browserError('浏览器正在执行任务，请稍后核对。',409);
  return this.options.host.withPage(async page=>{
   const window=this.owned(owner,input.windowId,guard),old=window.frame;
   if(input.generation!==window.generation||!old||old.frame.id!==input.frameId||Date.now()-old.at>=30000||window.inputs.has(input.requestId))throw browserError('输入或画面已过期，请重新核对；不会重放操作。',409);
   if(window.inputs.size>=4096)throw browserError('请关闭并重新打开登录窗口。',429);
   const current=await this.capture(page,window,guard);
   if(current.frame.id!==old.frame.id)throw browserError('网页画面已变化，请在新画面上操作。',409);
   const action=input.action;
   if(action.kind==='click'&&(action.x>=old.frame.width||action.y>=old.frame.height))throw browserError('点击超出画面。');
   this.owned(owner,input.windowId,guard);window.frame=undefined;window.inputs.add(input.requestId);
   try{
    switch(action.kind){case 'click':await page.mouse.click(action.x,action.y);break;case 'scroll':await page.mouse.wheel(0,action.deltaY);break;case 'key':await page.keyboard.press(action.key);break;case 'text':await page.keyboard.insertText(action.text);break;}
    return (await this.capture(page,window,guard)).frame;
   }catch(error){if((error as {status?:number}).status)throw error;throw browserError('操作结果待核对，请刷新画面；不会自动重复输入。',502);}
  });
 }
 async closeWindow(owner:ChatGptWindowOwner,id:string,_requestId:string,guard:Guard=()=>{}):Promise<void>{this.owned(owner,id,guard);this.window=undefined;}
 async verifyStart(owner:ChatGptWindowOwner,appSessionId:string,requestId:string,guard:Guard=()=>{}):Promise<ChatGptBrowserView>{
  guard();if(this.hasWindow)throw browserError('请关闭人工登录窗口后再验证。',409);if(!this.options.qualification)throw browserError('此主机尚未提供普通 Chat 验证。',503);
  return this.options.qualification.start(owner,appSessionId,requestId,guard);
 }
 async verifyContinue(owner:ChatGptWindowOwner,appSessionId:string,probeId:string,requestId:string,guard:Guard=()=>{}):Promise<ChatGptBrowserView>{
  guard();if(this.hasWindow)throw browserError('请关闭人工登录窗口后再验证。',409);if(!this.options.qualification)throw browserError('此主机尚未提供普通 Chat 验证。',503);
  return this.options.qualification.continue(owner,appSessionId,probeId,requestId,guard);
 }
 async close():Promise<void>{this.window=undefined;await this.options.host.close();}
}
