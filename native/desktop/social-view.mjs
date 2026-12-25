import {configureMeetingPermissions,meetingNetworkAllowed} from './meeting-view.mjs';
import {createHash} from 'node:crypto';
import {socialSessionTarget} from './social-session.mjs';

// Only the scoped IndexedDB (encrypted history and wrapped identity) survives logout.
const clearLogin=ses=>ses?.clearStorageData({storages:['cookies','localstorage','cachestorage','serviceworkers','filesystem','websql']});

/** Independent account surface. This session is never used for websites or host workspaces. */
export class AccountSocialView {
 constructor({window,accounts,localFuelDevice,sessionFor,createView,createSetupView,prepareMessages,isCovered=()=>false,onVisibility=()=>{},onChange=()=>{},onError=()=>{},onLoginRequired=()=>{},openExternal=()=>{},confirmMeetingMedia,chooseMeetingCapture,meetingOutline,onOpenSession}){Object.assign(this,{window,accounts,localFuelDevice,sessionFor,createView,createSetupView,prepareMessages,isCovered,onVisibility,onChange,onError,onLoginRequired,openExternal,confirmMeetingMedia,chooseMeetingCapture,meetingOutline,onOpenSession});this.opened=false;this.epoch=0;this.setupVersion=0;}
 async open(conference=false){
  if(this.opening){
   const epoch=this.epoch;
   await this.opening;this.assert(epoch);
   if(this.opened&&this.conferencePage()===conference)return;
   return this.open(conference);
  }
  const epoch=this.epoch;this.opening=this.prepare(epoch,conference).finally(()=>{this.opening=null;});return this.opening;
 }
 assert(epoch,id){if(epoch!==this.epoch||id&&this.accounts.data?.account.id!==id)throw Error('账号已改变或打开已取消。');}
 // Only a fresh authenticated state can request enrollment. Never load the chat UI in the background.
 startInbox(){
  const {data,status,origin,generation}=this.accounts;
  if(!data?.inboxStart){this.lastStart=null;return;}
  if(status!=='online'||data.account.activation!=='active'||!this.createSetupView||this.view||this.opening)return;
  const id=data.account.id,key=[origin,id,data.session.id,data.inboxStart].join('/');
  if(this.setup)return this.setup;
  if(this.lastStart?.key===key&&Date.now()<this.lastStart.until)return;
  const version=this.setupVersion;
  const check=()=>{
   if(this.setupVersion!==version||this.accounts.generation!==generation||this.accounts.data?.account.id!==id||
      this.accounts.data?.session?.id!==data.session.id||this.window.isDestroyed?.())throw Error('收信账号已变化。');
  };
  const task=(async()=>{
   const {ses}=await this.bindSession(data.account,check);check();
   if(this.view||this.opening)return;
   const wc=this.createSetupView(ses).webContents;
   this.setupContents=wc;
   const url=origin+'/social/assets/inbox-start-v2.html';
   let timer;
   try{
    wc.setWindowOpenHandler(()=>({action:'deny'}));
    for(const name of ['will-navigate','will-redirect'])wc.on(name,event=>event.preventDefault());
    const result=await new Promise((resolve,reject)=>{
     timer=setTimeout(()=>resolve(false),20000);
     wc.once('destroyed',()=>resolve(false));
     wc.on('page-title-updated',(_event,title)=>{
      if(wc.getURL()===url&&['inbox-ready','inbox-retry'].includes(title))resolve(title==='inbox-ready');
     });
     wc.loadURL(url).catch(reject);
    });
    check();
    this.lastStart={key,until:Date.now()+(result?60000:30000)};
   }finally{
    clearTimeout(timer);
    if(this.setupContents===wc)this.setupContents=null;
    if(!wc.isDestroyed())wc.close({waitForBeforeUnload:false});
   }
  })().catch(()=>{if(this.setupVersion===version)this.lastStart={key,until:Date.now()+30000};});
  this.setup=task;
  void task.then(()=>{if(this.setup===task)this.setup=null;});
  return task;
 }
 async bindSession(account,check){
  const origin=new URL(this.accounts.origin);if(origin.protocol!=='https:'||origin.origin!==this.accounts.origin)throw Error('账号服务地址无效。');
  const token=this.accounts.credential(account.id).token;
  const ses=this.sessionFor('persist:cloustra-social-'+createHash('sha256').update(origin.origin+'\0'+account.id).digest('hex').slice(0,24));this.ses=ses;
  configureMeetingPermissions({ses,origin:origin.origin,
   contents:()=>this.opened&&!this.isCovered()&&this.sameLogin()?this.view?.webContents:undefined,
   confirm:this.confirmMeetingMedia,chooseCapture:this.chooseMeetingCapture,outline:this.meetingOutline});
  ses.webRequest.onBeforeRequest({urls:['<all_urls>']},(details,callback)=>{
   let allowed=false;try{const url=new URL(details.url),ws=url.protocol==='wss:';allowed=url.host===origin.host&&(ws?url.pathname==='/api/account/social/events':url.protocol==='https:'&&(url.pathname.startsWith('/social/')||url.pathname==='/api/account/session'||url.pathname.startsWith('/api/account/social/')||url.pathname==='/account/icon.png'));}catch{}callback({cancel:!(allowed||meetingNetworkAllowed(details.url,origin.origin))});
  });
  await ses.setProxy({mode:'system'});check();
  await ses.cookies.set({url:origin.origin,name:'__Host-cloustra-account',value:token,path:'/',secure:true,httpOnly:true,sameSite:'strict'});
  if(this.accounts.data?.account.id!==account.id){await clearLogin(ses);throw Error('账号已改变或打开已取消。');}
  return {origin,ses};
 }
 sameLogin(){
  const data=this.accounts.data;
  return data?.account.activation==='active'&&this.accountId===data.account.id&&
   this.sessionId===data.session?.id&&this.accountOrigin===this.accounts.origin;
 }
 hasActiveConference(){
  const wc=this.live?.webContents;
  if(!wc||wc.isDestroyed()||!this.sameLogin())return false;
  try{
   const url=new URL(wc.getURL());
   return url.origin===this.accountOrigin&&/^\/social\/conferences\/[0-9]{9}\/?$/.test(url.pathname);
  }catch{return false;}
 }
 setLanguage(language){
  this.language=language;
  for(const view of new Set([this.view,this.other,this.live])){
   const wc=view?.webContents;
   if(wc&&!wc.isDestroyed())wc.send('social:language',language);
  }
 }
 show(view){
  if(this.view!==view){
   this.view?.setVisible(false);
   this.other=this.view;
   this.view=view;
  }
  this.opened=true;this.onVisibility(true);this.layout();
  if(!this.isCovered())view.webContents.focus?.();
 }
 resumeConference(){
  if(!this.hasActiveConference())return false;
  this.accounts.credential(this.accountId);
  ++this.epoch;
  this.show(this.live);
  this.onChange();
  return true;
 }
 dispose(view){
  if(!view)return;
  if(this.live===view)this.live=null;
  if(!this.window.isDestroyed?.())this.window.contentView.removeChildView(view);
  if(!view.webContents.isDestroyed())view.webContents.close({waitForBeforeUnload:false});
 }
 async prepare(epoch,conference){
  if(!this.accounts.data||this.accounts.data.account.activation==='pending')throw Error('请先登录并激活云舱账号。');
  const owner=this.accounts.data.account.id;
  await this.accounts.refresh();this.assert(epoch,owner);
  const account=this.accounts.data?.account;if(!account||account.activation==='pending')throw Error('请先登录并激活云舱账号。');
  if(this.view&&!this.sameLogin())throw Error('账号已改变或打开已取消。');
  // A connected call already owns an authenticated partition. Rebinding its
  // proxy and permission handlers would disturb the same call we are keeping.
  const reuse=this.ses&&this.hasActiveConference();
  if(reuse)this.accounts.credential(owner);
  const {origin,ses}=reuse?{origin:new URL(this.accountOrigin),ses:this.ses}:
   await this.bindSession(account,()=>this.assert(epoch,account.id));
  this.assert(epoch,account.id);
  // Keep the live document and its WebRTC tracks intact. At most one
  // companion view in this signed-in session can be used for inbox and fuel.
  const swap=!conference&&this.conferencePage()&&(this.hasActiveConference()||this.other);
  let view=swap?this.other:this.view;
  if(!view){
   this.accountId=account.id;this.sessionId=this.accounts.data.session?.id;this.accountOrigin=origin.origin;
   view=this.createView(ses);view.setVisible(false);view.setBackgroundColor?.('#f6f7fb');this.window.contentView.addChildView(view);
   const wc=view.webContents;
   this.meetingOutline?.watch(wc,origin.origin);
   const changed=()=>{
    if(this.view===view||this.other===view)this.onChange();
   };
   // A retained view may navigate between the hall and the meeting after a language change.
   wc.on('dom-ready',()=>{if(this.language&&!wc.isDestroyed())wc.send('social:language',this.language);});
   wc.on('page-title-updated',(_event,title)=>{
    if(this.view!==view&&this.other!==view)return;
    if((title==='云舱会议中 · Cloustra'||title==='In a meeting · Cloustra')&&this.sameLogin()&&this.conferencePage(view)){
     this.live=view;
     wc.setBackgroundThrottling?.(false);
    }else if(this.live===view){
     this.live=null;
     wc.setBackgroundThrottling?.(true);
    }
    changed();
   });
   wc.on('did-navigate',changed);wc.on('did-navigate-in-page',changed);
   const openSession=value=>{const target=socialSessionTarget(value,origin.origin);if(!target||!this.onOpenSession)return false;if(this.view!==view||!this.opened||!this.sameLogin()||!this.accounts.data.hosts?.some(h=>h.id===target.computerId)){this.onError('此 Session 不属于当前账号的电脑。');return true;}this.hide();void Promise.resolve(this.onOpenSession({...target,accountId:account.id})).catch(error=>this.onError(error.message));return true;};
   const leave=(event,value)=>{
    let url;
    try{url=new URL(value);}catch{event.preventDefault();return;}
    if(url.origin===origin.origin&&url.pathname.startsWith('/social/')){
     const room=/^\/social\/conferences(?:\/([0-9]{9}))?\/?$/.exec(url.pathname);
     if(room&&this.view===view&&this.opened&&this.live!==view&&this.hasActiveConference()){
      event.preventDefault();
      if(!room[1]||new URL(this.live.webContents.getURL()).pathname.split('/')[3]===room[1]){
       try{this.resumeConference();}catch(error){this.onError(error.message);}
      }else this.onError('请先返回会议并离开当前会议，再加入其他会议。');
     }
     return;
    }
    event.preventDefault();
    if(this.view!==view||!this.opened)return;
    if(openSession(value))return;
    if(url.origin===origin.origin&&url.pathname.startsWith('/account')){
     this.hide();
     if(this.conferencePage()&&url.pathname==='/account/'&&/^\?conference=(?:home|[0-9]{9})$/.test(url.search))void this.openExternal(url.origin+url.pathname+url.search);
     else this.onLoginRequired();
    }else if(['https:','http:'].includes(url.protocol))void this.openExternal(url.href);
   };
   wc.on('will-navigate',leave);wc.on('will-redirect',leave);
   wc.setWindowOpenHandler(({url})=>{if(this.view===view&&this.opened&&!openSession(url))try{if(['https:','http:'].includes(new URL(url).protocol))void this.openExternal(url);}catch{}return {action:'deny'};});
   try{
    await this.prepareMessages?.(wc,origin.origin+'/social/');
    this.assert(epoch,account.id);
    await wc.loadURL(origin.origin+(conference?'/social/conferences/':'/social/'));
    this.assert(epoch,account.id);
   }catch(error){this.dispose(view);throw error;}
  }
  this.assert(epoch,account.id);this.show(view);
 }
 layout(){
  if(!this.view||!this.opened||this.window.isDestroyed?.())return;
  const visible=!this.isCovered();
  if(!visible){this.view.setVisible(false);return;}
  // Finish layout before exposing a retained compositor surface at a new size.
  const returning=this.view===this.live&&this.view.isVisible?.()===false;
  // Account pages sit directly below the window header, without the web navigation row.
  const [width,height]=this.window.getContentSize(),top=48;
  this.view.setBounds({x:0,y:top,width,height:Math.max(0,height-top)});
  this.view.setVisible(true);
  if(returning)this.view.webContents.invalidate();
 }
 conferencePage(view=this.view){
  if(!view||view.webContents.isDestroyed())return false;
  try{const url=new URL(view.webContents.getURL());return url.origin===this.accounts.origin&&/^\/social\/conferences(?:\/[0-9]{9})?\/?$/.test(url.pathname);}catch{return false;}
 }
 async openMessages({fromHall=false}={}){
  if(fromHall&&!this.opened&&this.resumeConference())return;
  const epoch=this.epoch,id=this.accounts.data?.account.id;
  await this.open();this.assert(epoch,id);
  const messages=this.accounts.origin+'/social/';
  if(this.view.webContents.getURL()!==messages)await this.view.webContents.loadURL(messages);
  this.assert(epoch,id);
 }
 async openConference(){
  if(this.resumeConference())return;
  if(!this.accounts.origin)throw Error('尚未配置云舱帐号服务。');
  const path='/social/conferences/',url=new URL(path,this.accounts.origin).href;
  if(!this.accounts.data||this.accounts.data.account.activation==='pending'){
   await this.openExternal(url);return;
  }
  const epoch=this.epoch,id=this.accounts.data.account.id;
  await this.open(true);this.assert(epoch,id);
  if(!this.conferencePage())await this.view.webContents.loadURL(url);
  this.assert(epoch,id);
 }
 async openFuel(){
  await this.open();const id=this.accounts.data?.account.id,epoch=this.epoch;this.assert(epoch,this.accountId);
  const url=new URL('/social/#fuel',this.accounts.origin),deviceId=this.localFuelDevice?.();
  if(deviceId&&this.accounts.data?.hosts?.some(h=>h.id===deviceId))url.searchParams.set('device',deviceId);
  await this.view.webContents.loadURL(url.href);this.assert(epoch,id);
 }
 async draftSpace(card){if(typeof card!=='string'||card.length>16000||!card.startsWith('网页空间：')||!card.includes('\ncloustra-space/1:'))throw Error('空间卡片无效');await this.open();const id=this.accounts.data?.account.id,epoch=this.epoch;await this.view.webContents.loadURL(this.accounts.origin+'/social/#space-draft='+Buffer.from(card).toString('base64url'));this.assert(epoch,id);}
 reload(){this.view?.webContents.reload();}
 hide(){
  ++this.epoch;
  if(!this.opened)return;
  this.opened=false;
  if(this.window.isDestroyed?.())return;
  this.view?.setVisible(false);this.onVisibility(false);
 }
 async clear(){
  this.accountId=null;this.hide();
  this.setupVersion++;this.lastStart=null;
  if(this.setupContents&&!this.setupContents.isDestroyed())this.setupContents.close({waitForBeforeUnload:false});
  this.setupContents=null;this.setup=null;
  this.dispose(this.view);this.dispose(this.other);
  this.view=null;this.other=null;this.sessionId=null;this.accountOrigin=null;
  const ses=this.ses;this.ses=null;await clearLogin(ses);
 }
}
