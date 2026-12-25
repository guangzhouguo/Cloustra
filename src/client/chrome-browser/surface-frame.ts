import {validateLogin,type WebsiteLogin} from '../../shared/web-password-crypto';
import type {ChromeAction,ChromeDelta,ChromeSnapshot} from '../../shared/chrome-browser';
import {CHROME_SURFACE_PATH} from '../../shared/chrome-surface-asset';
import {computerAssetUrl} from '../computer-scope';
import {setFrameEditingFocus} from '../mobile';
import type {DailyPreviewPage} from '../../shared/daily-chrome-preview';
type LoginListener={type:'arm-website-login';submit:(login:WebsiteLogin)=>void}|{type:'intent-website-login';submit:()=>void};
export type LoginPageState='waiting'|'blocked'|'form'|'clear';
export class SurfaceController {
 private checks=new Map<string,{resolve:(count:number)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
 private rendered?:(documentId:string,revision:number)=>void;
 private port?:MessagePort;private documentId='';private disposed=false;private frame?:HTMLIFrameElement;
 private language:'zh-CN'|'en'='zh-CN';
 setLanguage(language:'zh-CN'|'en'){
  this.language=language;
  this.port?.postMessage({type:'ui-language',language});
 }
 networkCursor=0;
 constructor(private options:{inlineVideo?:boolean;onMedia?:(id:string)=>void;onAction:(action:ChromeAction)=>{leaseId:string;seq:number}|undefined;onResync:()=>void;onDrafts?:(count:number)=>void;onResource?:(id:string)=>void;onZoom?:(factor:number)=>void}){}
 onRendered(listener:(documentId:string,revision:number)=>void){this.rendered=listener;}
 async mount(frame:HTMLIFrameElement):Promise<void>{
  this.frame=frame;frame.setAttribute('sandbox','allow-scripts');if(this.disposed)return;
  return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('本地网页呈现未启动。')),5000);
   frame.addEventListener('load',()=>{if(this.disposed){clearTimeout(timeout);resolve();return;}const channel=new MessageChannel();this.port=channel.port1;channel.port1.onmessage=event=>{const message=event.data;if(message?.type==='ready'){clearTimeout(timeout);this.setLanguage(this.language);resolve();return;}if(message?.documentId!==this.documentId)return;if(message.type==='draft-state'&&typeof message.requestId==='string'&&Number.isSafeInteger(message.count)){const check=this.checks.get(message.requestId);if(check){this.checks.delete(message.requestId);clearTimeout(check.timer);check.resolve(message.count);}return;}if(message.type==='editing'&&typeof message.active==='boolean'){setFrameEditingFocus(frame,message.active);return;}if(message.type==='drafts'&&Number.isSafeInteger(message.count)){this.options.onDrafts?.(message.count);return;}if(message.type==='applied'&&Number.isSafeInteger(message.revision)){this.rendered?.(message.documentId,message.revision);return;}if(message.type==='zoom'&&Number.isFinite(message.factor)&&message.factor>=.25&&message.factor<=4){this.options.onZoom?.(message.factor);return;}if(message.type==='media-open'&&typeof message.id==='string'){this.options.onMedia?.(message.id);return;}if(message.type==='action'&&message.action){const receipt=this.options.onAction(message.action);if('nodeId'in message.action)this.port?.postMessage(receipt?{type:'mark',documentId:this.documentId,nodeId:message.action.nodeId,frameDocumentId:message.action.frameDocumentId,...receipt}:{type:'unavailable',documentId:this.documentId,nodeId:message.action.nodeId,frameDocumentId:message.action.frameDocumentId});}else if(message.type==='resync')this.options.onResync();else if(message.type==='resource-needed'&&typeof message.id==='string')this.options.onResource?.(message.id);};channel.port1.start();frame.contentWindow?.postMessage({type:'chrome-handshake',inlineVideo:this.options.inlineVideo===true},'*',[channel.port2]);},{once:true});
   frame.src=computerAssetUrl(CHROME_SURFACE_PATH);
  });
 }
 attachInlineMedia(documentId:string,media:MessagePort){
  if(!this.options.inlineVideo||this.disposed||!this.port||documentId!==this.documentId){media.close();return;}
  this.port.postMessage({type:'inline-media',documentId},[media]);
  return ()=>this.port?.postMessage({type:'inline-media',documentId});
 }
 private cancelLogin?:()=>void;
 armWebsiteLogin(documentId:string,origin:string,submit:(login:WebsiteLogin)=>void,expire:()=>void){
  return this.listenForLogin(documentId,origin,{type:'arm-website-login',submit},expire);
 }
 armWebsiteIntent(documentId:string,origin:string,submit:()=>void,expire:()=>void){
  return this.listenForLogin(documentId,origin,{type:'intent-website-login',submit},expire);
 }
 private async listenForLogin(documentId:string,origin:string,listener:LoginListener,expire:()=>void){
  if(this.disposed||!this.port||this.documentId!==documentId)throw Error('当前登录表单已变化。');
  this.cancelLogin?.();
  const channel=new MessageChannel();
  await new Promise<void>((resolve,reject)=>{
   let armed=false;
   const cancel=()=>{
    clearTimeout(timer);channel.port1.postMessage('cancel');channel.port1.close();this.cancelLogin=undefined;
    if(armed)expire();else reject(Error('当前页面没有可记住的登录表单。'));
   };
   let timer=setTimeout(cancel,3000);this.cancelLogin=cancel;
   channel.port1.onmessage=e=>{
    if(this.documentId!==documentId||this.disposed||!e.data){cancel();return;}
    if(e.data==='armed'&&!armed){armed=true;clearTimeout(timer);timer=setTimeout(cancel,90000);resolve();return;}
    if(!armed){cancel();return;}
    try{
     if(listener.type==='intent-website-login'&&e.data!=='intent')throw Error();
     const login=listener.type==='arm-website-login'?validateLogin(e.data):undefined;
     clearTimeout(timer);channel.port1.close();this.cancelLogin=undefined;
     if(listener.type==='intent-website-login')listener.submit();else listener.submit(login!);
    }catch{cancel();}
   };
   this.port!.postMessage({type:listener.type,documentId,origin},[channel.port2]);
  });
 }
 cancelWebsiteLogin(){this.cancelLogin?.();}
 onLoginFocus(documentId:string,active:()=>void){
  const port=this.port;
  if(this.disposed||!port||this.documentId!==documentId)return;
  const login=(event:MessageEvent)=>{
   if(!this.disposed&&this.documentId===documentId&&event.data?.type==='login-focus'&&event.data.documentId===documentId)active();
  };
  port.addEventListener('message',login);
  return()=>port.removeEventListener('message',login);
 }
 watchWebsiteLoginResult(documentId:string,origin:string,report:(state:LoginPageState)=>void){
  if(this.disposed||!this.port||this.documentId!==documentId)return;
  const channel=new MessageChannel();
  channel.port1.onmessage=({data})=>{
   if(this.disposed||this.documentId!==documentId)return;
   if(data==='waiting'||data==='blocked'||data==='form'||data==='clear')report(data);
  };
  this.port.postMessage({type:'observe-login-result',documentId,origin},[channel.port2]);
  return ()=>{channel.port1.postMessage('cancel');channel.port1.close();};
 }
 private draftRequest(type:'check-drafts'|'discard-drafts'|'prepare-mode'|'flush-actions'):Promise<number>{if(this.disposed||!this.port||!this.documentId)return Promise.resolve(0);const requestId=crypto.randomUUID();return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.checks.delete(requestId);reject(Error('本地草稿检查未完成，请稍后切换。'));},3000);this.checks.set(requestId,{resolve,reject,timer});this.port!.postMessage({type,documentId:this.documentId,requestId});});}
 async readWebsiteLogin(documentId:string,origin:string):Promise<WebsiteLogin>{
  const unavailable=()=>Error('请先在当前登录表单填写账号和密码，或选择手动添加。');
  if(this.disposed||!this.port||this.documentId!==documentId)throw unavailable();
  const channel=new MessageChannel();
  try{return await new Promise<WebsiteLogin>((resolve,reject)=>{
   const timer=setTimeout(()=>reject(unavailable()),3000);
   channel.port1.onmessage=event=>{clearTimeout(timer);try{
    if(this.disposed||this.documentId!==documentId)throw unavailable();
    resolve(validateLogin(event.data));
   }catch{reject(unavailable());}};
   this.port!.postMessage({type:'read-website-login',documentId,origin},[channel.port2]);
  });}finally{channel.port1.close();}
 }
 flushActions(){return this.draftRequest('flush-actions');}
 prepareModeSwitch(){return this.draftRequest('prepare-mode');}
 resumeEditing(){this.port?.postMessage({type:'resume-editing',documentId:this.documentId});}
 checkDrafts(){return this.draftRequest('check-drafts');}
 discardDrafts(){return this.draftRequest('discard-drafts');}
 syncDrafts(){this.port?.postMessage({type:'sync-drafts',documentId:this.documentId});}
 snapshot(value:ChromeSnapshot){if(this.documentId!==value.documentId){this.cancelLogin?.();this.networkCursor=0;if(this.frame)setFrameEditingFocus(this.frame,false);}this.documentId=value.documentId;this.port?.postMessage({type:'snapshot',value});}
 network(page:DailyPreviewPage){if(this.disposed||page.documentId!==this.documentId)return;this.networkCursor=page.cursor;this.port?.postMessage({type:'network',documentId:this.documentId,events:page.events,reset:page.reset});}
 patch(value:ChromeDelta){if(!this.disposed)this.port?.postMessage({type:'patch',value});}
 resource(id:string,mime:string,bytes:Uint8Array){if(!this.disposed)this.port?.postMessage({type:'resource',documentId:this.documentId,id,mime,bytes});}
 dispose(){this.disposed=true;this.cancelLogin?.();for(const check of this.checks.values()){clearTimeout(check.timer);check.reject(Error('本地网页已关闭。'));}this.checks.clear();this.port?.close();this.port=undefined;if(this.frame){setFrameEditingFocus(this.frame,false);this.frame.removeAttribute('src');}}
}
