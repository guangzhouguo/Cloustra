import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {expect,it,vi} from 'vitest';
import {WebSocketServer} from 'ws';
import {DevicePageDirectory} from '../native/desktop/device-page-directory.mjs';
import {PageClient} from '../native/desktop/page-handoff/client.mjs';
import {createPageReceiver} from '../native/desktop/page-handoff/receiver.mjs';
import {PageGateway} from '../src/server/native-browser/page-gateway.ts';

// This test supplies its own loopback connections and never loads a desktop profile.
vi.mock('../native/desktop/generated/owned-browser.mjs',()=>({privatePath:()=>false}));

it('sends a taken page from the desktop menu to a third device missing from its network host',async()=>{
 const services=[],clients=[],events=[],owner=randomUUID();
 async function device(name){
  const token=randomUUID(),gateway=new PageGateway({token});
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  await once(server,'listening');
  services.push({server,gateway});
  server.on('connection',(ws,{url,headers})=>{
   if(url==='/host')gateway.attachHost(ws,{authorization:headers.authorization,receiverHeader:headers['x-cloustra-page-receiver']});
   else gateway.attach(ws,{owner,host:false,nativeHeader:headers['x-cloustra-pages'],authorized:()=>true});
  });
  return {name,token,hostId:randomUUID(),clientId:randomUUID(),url:'ws://127.0.0.1:'+server.address().port};
 }
 // Only the physical Chromium tabs are simulated. Each desktop reuses its
 // client ID on all hosts, while each registry issues different endpoint IDs.
 function connect(viewer,network,{pages=[],connectReceiver,localPages=pages}={}){
  const host=viewer===network;
  const endpoint={
   snapshot:()=>pages,close(){},
   async handle(command){
    events.push([viewer.name,command.kind]);
    if(command.kind==='export'){
     const {url,title,revision}=pages.find(p=>p.id===command.id);
     return {url,entries:[{url,title}],index:0,revision};
    }
    if(command.kind==='prepare'||command.kind==='prepare-local'){
     const local=command.kind==='prepare-local';
     this.prepared={...command.document.entries[0],id:randomUUID(),kind:'native',profile:'daily',revision:1};
     return {id:this.prepared.id,revision:1,local};
    }
    if(command.kind==='release'){
     const index=pages.findIndex(p=>p.id===command.id);
     if(index<0)throw Error('Source tab missing');
     pages.splice(index,1);
     return {closed:true};
    }
    if(command.kind==='activate'&&this.prepared?.id===command.id){
     localPages.push(this.prepared);delete this.prepared;
     return {};
    }
    throw Error('Unexpected tab command');
   }
  };
  const pageChannel=new PageClient({endpoint,clientId:viewer.clientId,name:viewer.name,connectReceiver,
   connection:async()=>({url:network.url+(host?'/host':'/events'),headers:host?{Authorization:'Bearer '+network.token}:{}})});
  clients.push(pageChannel);
  return {mode:host?'local':'connected',target:{id:network.url,accountId:owner},pageChannel};
 }
 const scope=(device,resolve,local=false)=>({deviceId:device.url,hostId:device.hostId,name:device.name,local,valid:()=>true,resolve});
 const tab=(id,kind='native')=>({id,url:'https://example.test/'+id,title:'Search',kind,profile:'daily',revision:1});
 let menu;
 try{
  const air=await device('Air'),source=await device('Source'),receiver=await device('Receiver');
  const local=connect(air,air),origin=connect(source,source,{pages:[tab('taken','background')]});
  const received=[];
  const receiverLocal=connect(receiver,receiver,{pages:received,connectReceiver:request=>connectReceiver(request)});
  const onSource=scope(source,()=>connect(receiver,source,{localPages:received}));
  const connectReceiver=createPageReceiver({
   accounts:{data:{account:{id:owner},session:{expiresAt:Date.now()+60_000}},generation:1},
   local:receiverLocal,scopes:()=>[scope(receiver,()=>receiverLocal,true),onSource],
   refresh:async()=>{},acceptsPage:()=>true
  });
  await receiverLocal.pageChannel.available();
  const {pages:[background]}=await origin.pageChannel.list();
  const from=connect(air,source),to=connect(air,receiver,{pages:[tab('other')]});
  await from.pageChannel.take(background.id);
  events.length=0;
  const here=scope(air,()=>local,true);
  menu=new DevicePageDirectory({
   tabs:{snapshot:()=>[],items:[]},getScope:()=>here,load:async()=>({requests:[]}),onChange(){},
   scopes:()=>[here,scope(source,()=>from),scope(receiver,()=>to)]
  });
  await menu.show();
  const rows=menu.snapshot().entries;
  expect(rows).toHaveLength(2);
  const row=rows.find(r=>r.deviceName===source.name);
  expect(row).toMatchObject({openedOn:air.name,moved:true});
  const option=row.destinations.find(d=>d.name===receiver.name);
  expect(option).toMatchObject({connect:true});
  const {devices,viewerId}=await to.pageChannel.list();
  const target=devices.find(d=>d.host);
  expect((await from.pageChannel.list()).devices.some(d=>d.ref===target.ref)).toBe(false);

  await menu.send(row.id,option.id);

  expect(menu.snapshot()).toMatchObject({error:'',notice:'网页已发送到目标设备。'});
  expect(events).toEqual([['Air','export'],['Receiver','prepare-local'],['Air','release'],['Receiver','activate']]);
  const after=await from.pageChannel.list();
  const peer=after.devices.find(d=>d.ref===target.ref);
  expect(peer).toMatchObject({online:true,host:false});
  expect(peer.id).not.toBe(target.id);
  expect(after.pages).toHaveLength(0);
  receiverLocal.pageChannel.publish();
  const final=await receiverLocal.pageChannel.list();
  expect(final.pages).toHaveLength(2);
  expect(final.pages.find(p=>p.url===tab('taken').url)?.deviceId).toBe(target.id);
  expect(final.pages.find(p=>p.url===tab('other').url)?.deviceId).toBe(viewerId);
 }finally{
  menu?.hide();
  for(const client of clients)client.close();
  for(const {server,gateway} of services){
   gateway.close();
   await new Promise(resolve=>server.close(resolve));
  }
 }
});
