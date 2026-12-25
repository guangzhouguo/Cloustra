const connectionError='目录连接中断，请刷新核对。';
const website=url=>{try{const value=new URL(url);return ['http:','https:'].includes(value.protocol)&&!value.username&&!value.password;}catch{return false;}};
// Both entry points already have an opaque directory ID. The host resolves
// ownership and eligibility atomically, and returns the current local tab ID
// without transferring anything when the page is already on this device.
export async function takeSharedPage(owner,scope,id,beforeFocus=()=>true){
 const channel=scope.context?.pageChannel;
 if(!channel)throw Error('网页目录尚未连接。');
 const check=()=>{
  const current=owner.getScope();
  if(current.context!==scope.context||current.deviceId!==scope.deviceId||
     scope.context.outdated||scope.context.pageChannel!==channel)throw Error('设备已切换，请重新打开网页目录。');
 };
 check();
 if(channel.ready===false){await channel.available();check();}
 const result=await channel.take(id);
 check();
 if(result.state!=='committed')throw Error(result.message||'接管仍待确认');
 if(!beforeFocus())return;
 const received=owner.tabs.items.find(t=>t.context===scope.context&&t.id===result.id&&!t.handoffPrepared);
 if(received)owner.tabs.select(received.id);
}

// The selected host owns this directory; operator tabs are a secondary group.
export class PageDirectory {
 constructor({tabs,getScope,load,open,onChange=()=>{}}){Object.assign(this,{tabs,getScope,load,openWebsite:open,onChange});this.visible=false;this.generation=0;this.readNumber=0;this.appliedRead=0;this.sources=[];this.requests=[];}
 assertScope(){const current=this.getScope();if(!this.scope?.context||current.context!==this.scope.context||current.deviceId!==this.scope.deviceId||current.context?.outdated)throw Error('设备已切换，请重新打开网页目录。');}
 nativeEntries(){return this.tabs.snapshot().filter(tab=>!tab.home&&!tab.gateway&&!tab.workspace&&!tab.management&&!tab.hostBrowser&&this.tabs.items.find(item=>item.id===tab.id)?.context===this.scope?.context&&tab.deviceId===this.scope?.deviceId).map(tab=>({id:'native:'+tab.id,title:tab.title||'新标签',kind:'native',group:'current',profile:'daily'}));}
 original(source){return this.scope?.context.mode==='local'&&this.tabs.items.find(tab=>tab.id===source.id&&tab.context===this.scope.context);}
 snapshot(){
  if(this.shared)return {legacy:!this.shared,open:this.visible,loading:!!this.loading,error:this.error||'',hostName:this.scope?.name||'所选主机',requests:this.visible?this.requests:[],busy:this.busy,entries:this.visible?this.sources.map(page=>{
   return {...page,id:'shared:'+page.id,shared:true,
    original:page.group==='current'&&!!page.localId,openable:!!page.openable||!!page.retryable,...this.busy?{openable:false}:{}};}):[]};
  const host=this.sources.map(page=>({...page,id:'host:'+page.id,kind:'host',sourceKind:page.kind,loginId:this.requests.find(request=>request.pageId===page.id&&!['lost','done','cancelled'].includes(request.state))?.id,group:'host',original:!!this.original(page),openable:page.profile!=='isolated'||!!this.original(page)}));
  const local=this.nativeEntries().filter(entry=>!host.some(page=>page.original&&page.id==='host:'+entry.id.slice(7)));
  return {legacy:!this.shared,open:this.visible,loading:!!this.loading,error:this.error||'',hostName:this.scope?.name||'所选主机',requests:this.visible?this.requests:[],entries:this.visible?[...host,...local]:[]};
 }
 async show(){
  this.abort?.abort();this.abort=new AbortController();
  const generation=++this.generation;
  this.scope=this.getScope();this.assertScope();
  if(!this.scope.metadataOnly)this.scope.context.warmup?.();
  this.visible=true;this.loading=true;this.error='';
  this.sources=[];this.requests=[];this.devices=[];this.viewerId=undefined;
  this.shared=false;this.updatePending=false;this.onChange();
  try{
   let value;
   try{if(this.scope.context.pageChannel)value=await this.scope.context.pageChannel.list();}catch{}
   if(generation!==this.generation)return;
   const shared=value?.version===1;
   if(!shared)value=await this.load(this.scope,{signal:this.abort.signal});
   if(generation!==this.generation)return;
   this.assertScope();
   if(!Array.isArray(value?.pages)||!value.epoch)throw Error('主机尚未提供完整网页目录，请更新所选主机。');
   this.shared=shared;this.localDelivery=shared&&value.localDelivery===true;
   const devices=shared?value.devices:value.directory?.devices??value.devices;
   this.devices=Array.isArray(devices)?devices:[];
   this.viewerId=shared?value.viewerId:undefined;this.epoch=value.epoch;
   this.requests=Array.isArray(value.requests)?value.requests:[];
   this.sources=value.pages.filter(page=>typeof page.id==='string'&&(shared||website(page.url)));
   if(shared)void this.load(this.scope,{signal:this.abort.signal}).then(legacy=>{
    if(generation===this.generation){this.requests=legacy.requests??[];this.onChange();}
   },()=>{});
  }catch(error){if(generation===this.generation)this.error=error.message;}
  finally{
   if(generation===this.generation){
    this.loading=false;this.onChange();
    if(this.updatePending&&this.scope.context.pageChannel?.ready)void this.update(this.scope.context);
   }
  }
 }
 hide(){++this.generation;this.abort?.abort();this.visible=false;this.loading=false;this.sources=[];this.onChange();}
 // A transfer needs a list requested *after* the receiver registered. A
 // coalesced background update may still be waiting on an older snapshot.
 async readShared(context){
  const generation=this.generation,request=++this.readNumber;
  const value=await context.pageChannel.list();
  if(generation!==this.generation||!this.visible||context.outdated)throw Error(connectionError);
  if(request<this.appliedRead)return;
  this.appliedRead=request;
  this.devices=value.devices??[];this.viewerId=value.viewerId;this.epoch=value.epoch;
  this.localDelivery=value.localDelivery===true;
  this.sources=value.pages;if(this.error===connectionError)this.error='';
 }
 async update(context){
  if(!this.visible||this.scope?.context!==context||context.outdated)return;
  if(this.loading||this.refreshing){this.updatePending=true;return;}
  this.updatePending=false;
  if(!this.shared){
   if(context.pageChannel?.ready)return this.show();
   return;
  }
  const generation=this.generation;this.refreshing=true;
  try{
   await this.readShared(context);
  }catch{if(generation===this.generation)this.error=connectionError;}
  finally{
   this.refreshing=false;
   if(generation===this.generation){
    this.onChange();
    if(this.updatePending&&context.pageChannel?.ready)void this.update(context);
   }
  }
 }
 async open(id){this.assertScope();if(!this.visible)throw Error('请重新打开网页目录');const scope=this.scope;if(id.startsWith('shared:')){const source=this.sources.find(p=>'shared:'+p.id===id);if(!source)throw Error('网页已变化，请刷新目录');if(source.group==='current'&&source.localId){this.hide();this.tabs.select(source.localId);return;}if(this.busy||!source.openable&&!source.retryable)throw Error(source.blocked||'网页当前无法接管');this.busy=id;this.error='';this.onChange();try{
   await takeSharedPage(this,scope,source.id,()=>{
    if(!this.visible||this.scope!==scope)return false;
    this.hide();return true;
   });
  }catch(error){this.error=error.message;}finally{this.busy=undefined;this.onChange();void this.update(scope.context);}return;}if(id.startsWith('native:')){if(!this.nativeEntries().some(tab=>tab.id===id))throw Error('标签已关闭');this.hide();this.tabs.select(id.slice(7));return;}const source=this.sources.find(tab=>'host:'+tab.id===id);if(!source)throw Error('网页已变化，请刷新目录');const original=this.original(source);if(original){this.hide();this.tabs.select(original.id);return;}if(source.profile==='isolated')throw Error('此任务使用独立账号空间，请在运行任务的原设备接管。');const url=source.url;this.hide();await this.openWebsite(url,{...scope,newTab:true});}
 closeTab(id){this.assertScope();if(id.startsWith('shared:')){const page=this.sources.find(p=>'shared:'+p.id===id);if(!this.visible||page?.group!=='current'||!page.localId||this.busy)throw Error('只能在当前设备关闭网页');this.tabs.close(page.localId);this.sources=this.sources.filter(p=>p!==page);this.onChange();return;}const source=this.sources.find(page=>'host:'+page.id===id),original=source&&this.original(source);const nativeId=original?'native:'+original.id:id;if(!this.visible||!this.nativeEntries().some(tab=>tab.id===nativeId))throw Error('只能在原设备关闭原网页');this.tabs.close(nativeId.slice(7));this.sources=this.sources.filter(page=>page!==source);this.onChange();}
}
