/* Push only. No fetch interception, page cache or business credentials. */
function target(value) {
 const scope=new URL(self.registration.scope);
 try{const url=new URL(value,scope);if(url.origin===scope.origin&&url.pathname===scope.pathname&&!url.username&&!url.password)return url.href;}catch{}
 return scope.href;
}
async function workspaceWindows(){
 const scope=new URL(self.registration.scope);
 const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
 return clients.filter(client=>{
  try{
   const url=new URL(client.url);
   return url.origin===scope.origin&&url.pathname===scope.pathname&&client.frameType!=='nested'&&
    !['collaborationFrame','officeSession','hostBrowser','wordProjection'].some(key=>url.searchParams.has(key));
  }catch{return false;}
 }).sort((a,b)=>Number(!!b.focused)-Number(!!a.focused));
}
function openInPlace(client,url){
 if(!client.postMessage||typeof MessageChannel==='undefined')return Promise.resolve(false);
 return new Promise(resolve=>{
  const channel=new MessageChannel();
  const finish=ok=>{clearTimeout(timer);channel.port1.close();resolve(ok);};
  const timer=setTimeout(()=>finish(false),500);
  channel.port1.onmessage=event=>finish(event.data==='opened');
  try{client.postMessage({type:'cloustra-notification-open',url},[channel.port2]);}
  catch{channel.port2.close();finish(false);}
 });
}
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('push',event=>{
 let payload;try{payload=event.data.json();}catch{}
 const valid=payload&&payload.version===1&&typeof payload.body==='string';
 const id=valid&&typeof payload.id==='string'?payload.id.slice(0,80):'status';
 const body=valid?payload.body.slice(0,400):'会话有新的状态，请打开云舱查看。';
 const url=target(valid?payload.url:'');
 const shown=self.registration.showNotification('云舱',{body,tag:'butler-'+id,renotify:false,icon:new URL('icons/cloustra-octopus-192.png?v=octopus-v2',self.registration.scope).href,data:{id,url}});
 const warm=async()=>{
  if(!valid||new URL(url).searchParams.get('notificationSource')!=='codex')return;
  for(const client of await workspaceWindows())client.postMessage?.({type:'cloustra-notification-ready',url});
 };
 event.waitUntil(Promise.all([shown,warm().catch(()=>{})]));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();const url=target(event.notification.data&&event.notification.data.url);
 event.waitUntil((async()=>{
  const [app]=await workspaceWindows();
  if(app?.postMessage){
   try{await app.focus();if(await openInPlace(app,url))return;}catch{}
  }
  if(app&&app.navigate){try{const opened=await app.navigate(url);if(opened)return opened.focus();}catch{}}
  return self.clients.openWindow(url);
 })());
});
