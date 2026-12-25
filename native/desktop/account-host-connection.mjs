/** A login joins only this native host. Browser clients never enroll as hosts. */
export class AccountHostConnection {
 constructor(options){this.options=options;this.hostStatus=options.waitForHost?'starting':'ready';}
 setHostReady(ready){
  this.hostStatus=ready?'ready':'failed';
  const waiting=this.waiting;
  if(!waiting)return;
  const {accounts}=this.options;
  if(this.closed||accounts.generation!==waiting.generation||accounts.data?.account.id!==waiting.accountId){this.waiting=undefined;return;}
  if(!ready){this.reportHostFailure();return;}
  // Only resume an attempt deferred before its first read. Never replay a
  // link ticket, enrollment, preview or restart on a later host notification.
  this.waiting=undefined;
  if(accounts.status!=='online'){
   this.options.onState({status:'failed',message:'帐号服务暂时离线，恢复后可重试本机连接。'});
   return;
  }
  return this.connect();
 }
 reportHostFailure(){
  this.options.onState({status:'failed',message:'本机后台尚未就绪，请重试本机连接。'});
 }
 connect(){
  const {accounts}=this.options,generation=accounts.generation;
  if(this.closed||!accounts.data||accounts.status!=='online')return Promise.resolve();
  if(accounts.data.account.activation==='pending'){clearTimeout(this.timer);this.options.onState({status:'awaiting-activation',message:'请先按提示完成帐号激活。'});return Promise.resolve();}
  if(this.pending?.generation===generation)return this.pending.work;
  if(this.hostStatus!=='ready'){
   this.waiting={generation,accountId:accounts.data.account.id};
   if(this.hostStatus==='failed')this.reportHostFailure();
   else this.options.onState({status:'connecting',message:'已登录，正在等待本机后台就绪…'});
   return Promise.resolve();
  }
  const pending={generation,work:this.run(generation)};this.pending=pending;
  void pending.work.finally(()=>{if(this.pending===pending)this.pending=undefined;});return pending.work;
 }
 async run(generation){
  const {accounts,local,onState,onUpdated}=this.options,accountId=accounts.data.account.id;
  const current=()=>!this.closed&&accounts.generation===generation&&accounts.data?.account.id===accountId;
  const check=()=>{if(!current())throw Error('帐号已切换');};
  const report=(status,message,extra={})=>{if(current())onState({status,message,...extra});};
  report('connecting','已登录，正在连接本机…');
  try{
   const setup=await local('api/computers/setup');check();
   if(this.options.channel&&setup.channel&&this.options.channel!==setup.channel){report('failed','桌面入口与后台构建通道不一致。');return;}
   if(setup.configured&&setup.origin!==accounts.origin)throw Error('本机已连接另一个云端，现有配置已保留。');
   let restartRequired=setup.restartRequired;
   if(!setup.configured||!accounts.data.hosts.some(host=>host.id===setup.hostId)){
    const {ticket}=await accounts.mutate('link-ticket',{action:setup.configured?'claim':'enroll'});check();
    const result=await local('api/computers/account/link',{origin:accounts.origin,ticket},{assertCurrent:check});check();restartRequired=result.restartRequired;
   }
   await onUpdated();check();
   let previewNote='';
   if(setup.channel==='development'){
    try{
     const preview=await local('api/developer/latest',{},{assertCurrent:check});check();
     if(preview.enabled!==true||!preview.selected)throw Error('预览尚未就绪');
    }catch(error){check();previewNote=' 开发预览准备未完成：'+error.message+'。可重试本机连接。';}
   }
   if(restartRequired){
    // The host closes admission and checks all work atomically; a client-side
    // history snapshot cannot decide whether restarting is safe.
    await local('api/computers/restart',{whenIdle:true},{assertCurrent:check});check();report('activating','本机已加入帐号，正在启用连接…'+previewNote);
    this.confirmActivation(current,0,previewNote);
   }else report('ready','本机已加入帐号，其他设备登录同一帐号即可选择。'+previewNote,previewNote?{previewReady:false}:{});
  }catch(error){report('failed','已登录；本机连接未完成：'+error.message);}
 }
 confirmActivation(current,attempt=0,previewNote=''){
  clearTimeout(this.timer);this.timer=setTimeout(async()=>{
   if(!current())return;
   try{
    const setup=await this.options.local('api/computers/setup');if(!current())return;
    if(setup.configured&&setup.restartRequired===false){await this.options.onUpdated();if(current())this.options.onState({status:'ready',message:'本机已加入帐号，其他设备登录同一帐号即可选择。'+previewNote,...(previewNote?{previewReady:false}:{})});return;}
   }catch{/* The local server may be restarting. No enrollment or write is retried. */}
   if(!current())return;
   if(attempt<4)this.confirmActivation(current,attempt+1,previewNote);
   else this.options.onState({status:'pending',message:'本机已加入帐号，连接启用尚未确认。可点击“重试本机连接”检查。'});
  },2000);this.timer.unref?.();
 }
 close(){this.closed=true;this.waiting=undefined;clearTimeout(this.timer);}
}
