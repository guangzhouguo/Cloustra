import {indexPageDevices} from './page-devices.mjs';
import {PageDirectory,takeSharedPage} from './page-directory.mjs';

// Each host owns its own channel and page IDs. Never route an action by title,
// display name or the workspace that happens to be selected after loading.
function publicSite(url){
 try{const site=new URL(url);if(['https:','http:'].includes(site.protocol))return site.origin;}catch{}
 return '';
}
// Reuse the session refresh to discover newly enrolled or returning hosts
// while in the background. No new phone inventory or workspace activation.
export async function refreshPageReceivers(accounts,update){
 const owner=accounts.data?.account.id,generation=accounts.generation;
 if(!owner)return;
 await accounts.refresh();
 if(accounts.generation===generation&&accounts.data?.account.id===owner)update();
}

function receiverAction(group){
 const {menu,context}=group;
 if(!group.hostId||group.local||!menu?.shared||!context?.pageChannel?.ready)return;
 const host=menu.devices.find(d=>d.host&&d.online&&d.receiverConnect&&d.ref);
 if(host)return {action:'connect:'+group.key+':'+host.id,ref:host.ref,id:host.id};
}
const receiverError='目标设备暂时无法连接网页所属主机，原网页已保留。';

export class DevicePageDirectory{
 constructor(options){this.options=options;this.getScope=options.getScope;this.groups=[];this.generation=0;}
 get requests(){return this.groups.flatMap(g=>g.menu?.requests??[]);}
 assertScope(){if(!this.visible||!this.groups.some(g=>this.allowed(g)))throw Error('请重新打开网页目录。');}
 allowed(g){return this.visible&&g.generation===this.generation&&(!g.valid||g.valid())&&!g.context?.outdated;}
 hide(){
  this.visible=false;this.generation++;
  for(const g of this.groups)g.menu?.hide();
  this.groups=[];this.options.onChange();
 }
 async show(){
  if(this.busy)return;
  const generation=++this.generation;
  for(const g of this.groups)g.menu?.hide();
  this.visible=true;this.error='';this.notice='';
  this.groups=this.options.scopes().map((scope,i)=>({...scope,key:generation+'-'+i,generation,loading:true}));
  this.options.onChange();
  await Promise.all(this.groups.map(async g=>{
   try{
    g.context=await g.resolve();
    if(!this.allowed(g))return;
    if(!g.context)throw Error('设备未连接');
    const scope={context:g.context,deviceId:g.deviceId,name:g.name,metadataOnly:true};
    const menu=new PageDirectory({...this.options,getScope:()=>scope,onChange:()=>{
     if(this.allowed(g)){if(!menu.visible&&!this.busy)this.hide();else this.options.onChange();}
    }});
    g.menu=menu;
    await menu.show();
   }catch{g.error='暂时无法读取这台设备的网页';}
   finally{g.loading=false;if(this.allowed(g))this.options.onChange();}
  }));
 }
 async update(context){
  const group=this.groups.find(g=>this.allowed(g)&&g.context===context);
  if(!group?.menu)return;
  await group.menu.update(context);
 }
 deviceIndex(){
  const groups=this.groups.filter(g=>this.allowed(g));
  const offline=groups.map(g=>!!g.isOffline?.()&&!g.menu?.devices?.some(d=>d.host&&d.online));
  const index=indexPageDevices(groups.map((g,i)=>({key:g.key,name:g.name,local:g.local,offline:offline[i],
   canConnect:!!g.hostId&&!!g.menu?.localDelivery,receiver:receiverAction(g),
   viewerId:g.menu?.viewerId,devices:g.menu?.devices??[]})));
  return {groups,index,offline};
 }
 snapshot(){
  const {groups,index,offline}=this.deviceIndex();
  const entries=[],requests=[];
  const devices=groups.map((g,i)=>({key:g.key,name:index[i].name,local:!!g.local,offline:offline[i],
   loading:g.loading,error:g.error||g.menu?.error||'',legacy:!!g.menu&&!g.menu.shared}));
  const local=devices.find(d=>d.local);
  for(const [i,g] of groups.entries()){
   const menu=g.menu;if(!menu)continue;
   const {peers,destinations}=index[i];
   const list=menu.snapshot();
   for(const request of list.requests??[])requests.push({...request,id:g.key+':'+request.id,hostName:g.name});
   for(const page of list.entries??[]){
    const here=page.group==='current'&&(page.original||page.kind==='native');
    const current=(here&&local?local:peers.get(page.deviceId))??devices[i];
    const owner=devices[i];
    const transfer=page.shared&&page.kind!=='task'&&page.online&&!page.blocked&&page.profile==='daily'&&!page.transferring;
    const site=publicSite(page.url);
    const choices=transfer?destinations(page.deviceId,page.moved?page.originId:undefined):[];
    entries.push({...page,url:site,site,id:g.key+':'+page.id,hostName:g.name,
      deviceKey:owner.key,deviceName:owner.name,openedOn:current.name,connectionName:current.connectionName,
      originName:owner.name,
      destinations:choices,targets:choices.filter(d=>!d.unavailable&&!d.connect),
      loginId:page.loginId?g.key+':'+page.loginId:undefined});
   }
  }
  return {open:!!this.visible,devices,entries,requests,loading:groups.some(g=>g.loading),busy:this.busy,error:this.error,notice:this.notice};
 }
 route(key){
  if(typeof key!=='string')throw Error('无效网页编号。');
  const i=key.indexOf(':'),g=this.groups.find(group=>group.key===key.slice(0,i));
  if(!g?.menu||!this.allowed(g))throw Error('设备或帐号已变化，请刷新网页目录。');
  return {g,id:key.slice(i+1)};
 }
 async select(g){
  if(g.context!==this.getScope().context)await this.options.activate(g);
  if(!this.allowed(g)||g.context!==this.getScope().context)throw Error('设备连接已变化，请刷新网页目录。');
  this.scope=g.menu.scope;
 }
 async login(key){
  if(this.busy)throw Error('正在处理网页交接。');
  const {g,id}=this.route(key);
  const items=g.menu.requests;
  if(!items.some(t=>t.id===id))throw Error('请刷新登录请求。');
  this.busy=key;this.options.onChange();
  try{await this.select(g);this.hide();return id;}
  finally{this.busy=undefined;this.options.onChange();}
 }
 async perform(key,work){
  if(this.busy)return;
  const {g,id}=this.route(key);
  this.busy=key;this.error='';this.notice='';this.options.onChange();
  try{await work(g,id);}
  catch(e){if(this.allowed(g))this.error=e.message;else throw e;}
  finally{this.busy=undefined;this.options.onChange();}
 }
 // Same directory action, without displaying the device list first.
 async openById(context,id){
  const scope=this.getScope();
  if(!context.pageChannel||context!==scope.context)throw Error('网页目录尚未连接。');
  // Start website session synchronization alongside the transfer. There is
  // no directory UI to populate and no need to probe the route on this click.
  if(context.outdated)throw Error('设备已切换，请重新打开网页目录。');
  context.warmup?.({check:false});
  await takeSharedPage(this.options,scope,id);
 }
 async open(key){
  const {g,id}=this.route(key);
  const p=g.menu.snapshot().entries.find(e=>e.id===id);
  if(p?.retryable&&p.retryDestination&&p.retryDestination!==g.menu.viewerId)return this.send(key,p.retryDestination);
  await this.perform(key,async()=>{
   if(!p)throw Error('网页已变化，请刷新目录。');
   await this.select(g);await g.menu.open(id);
   if(!g.menu.visible&&this.allowed(g))this.hide();
   else this.error=g.menu.error;
  });
 }
 async connectDestination(g,page,action){
  const destination=this.groups.find(group=>this.allowed(group)&&receiverAction(group)?.action===action);
  const receiver=destination&&receiverAction(destination),epoch=g.menu.epoch;
  if(!receiver||!epoch||!g.hostId||!page.destinations.some(d=>d.connect&&d.id===action))throw Error(receiverError);
  const currentURL=()=>g.menu.sources.find(row=>g.key+':shared:'+row.id===page.id)?.url;
  const initialURL=currentURL();
  this.notice='正在连接目标设备…';this.options.onChange();
  try{
   const response=await destination.context.pageChannel.connectReceiver(g.hostId,epoch,receiver.id);
   if(response?.connected!==true||!this.allowed(g)||!this.allowed(destination))throw Error();
   await g.menu.readShared(g.context);
   if(!this.allowed(g)||!this.allowed(destination)||g.menu.epoch!==epoch||!g.menu.localDelivery)throw Error();
   const current=receiverAction(destination);
   if(current?.action!==action||current.ref!==receiver.ref)throw Error();
   const fresh=this.snapshot().entries.find(row=>row.id===page.id);
   if(!fresh||!initialURL||initialURL!==currentURL()||fresh.deviceId!==page.deviceId||fresh.originId!==page.originId||fresh.transferring)throw Error();
   const source=this.deviceIndex().index.find(entry=>entry.key===g.key);
   const matches=g.menu.devices.filter(d=>d.online&&!d.host&&d.ref===receiver.ref);
   if(matches.length!==1||source?.peers.get(matches[0].id)?.key!==destination.key||
      !fresh.targets.some(t=>t.id===matches[0].id))throw Error();
   return matches[0].id;
  }catch{throw Error(receiverError);}
  finally{this.notice='';this.options.onChange();}
 }
 async send(key,to){
  await this.perform(key,async(g,id)=>{
   const menu=g.menu;
   let p=this.snapshot().entries.find(e=>e.id===key);
   if(p?.destinations.some(d=>d.connect&&d.id===to)){
    to=await this.connectDestination(g,p,to);
    p=this.snapshot().entries.find(e=>e.id===key);
   }
   const target=to==='origin'?p?.originId:to;
   if(!p?.shared||p.kind==='task'||!p.deviceId||p.profile!=='daily'||p.blocked||!p.online||
    (to==='origin'&&!p.canReturn)||!menu.devices?.some(d=>d.id===target&&d.online&&d.id!==p.deviceId)||
    (p.transferring?!(p.retryable&&p.retryDestination===target):
     to!=='origin'&&!p.targets.some(t=>t.id===target)))throw Error('请刷新后选择在线的目标设备。');
   try{
    const result=await g.context.pageChannel.sendPage(id.slice('shared:'.length),p.deviceId,to);
    if(this.allowed(g)){
     if(result.state==='committed')this.notice=to==='origin'?'网页已返回原设备。':'网页已发送到目标设备。';
     else this.error=result.message||'接管仍待确认。';
    }
   }finally{await menu.update(g.context);}
  });
 }
 closeTab(key){const {g,id}=this.route(key);if(!this.busy)g.menu.closeTab(id);}
}
