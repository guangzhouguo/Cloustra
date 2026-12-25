import {session} from 'electron';
import {readFile,writeFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {temporaryMailSession} from './temporary-mail-session.mjs';
import {createWebsiteSession,installWebsiteProxy,recordWebsiteRequest} from './engine.mjs';
import {createClientProxy} from './network/proxy.mjs';
import {BrowserConnection} from './network/connection.mjs';
import {connectCloud,openOnlyOfficeCloudStream} from './network/cloud.mjs';
import {createOnlyOfficeRelay} from './onlyoffice-relay.mjs';
import {startDirect} from './network/direct.mjs';
import {watchCredentials} from './network/credentials.mjs';
import {startClientSessionSync} from './session-sync/transport.mjs';
import {targetPartition} from './browser-target.mjs';
import {controlEditorPolicy} from './control-editor-policy.mjs';
import {installDesktopWorkspaceAssets} from './workspace-assets.mjs';

export function restrictControlSession(ses,url,{account=false,relayOrigin}={}){
 const policy=controlEditorPolicy(url,async()=>{
   const response=await ses.fetch(new URL('api/onlyoffice/status',url).href,{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(7000)});
   if(!response.ok)return null;
   return response.json();
 },{relayOrigin});
 ses.webRequest.onBeforeRequest((details,callback)=>{
   void policy.allow(details).then(allow=>callback({cancel:!allow}),()=>callback({cancel:true}));
 });
 ses.webRequest.onBeforeSendHeaders((details,callback)=>{
   try{callback({requestHeaders:policy.requestHeaders(details,account)});}catch{callback({cancel:true});}
 });
 ses.webRequest.onHeadersReceived((details,callback)=>{
   try{callback({responseHeaders:policy.responseHeaders(details)});}catch{callback({cancel:true});}
 });
}

export async function createRemoteContext({target,profile,cloudConnector,onChange=()=>{},onDownload=()=>{},isBusy=()=>false,legacy=false,account,workspaceAssets,configureMail=()=>{}}){
 const key=targetPartition(target),home=new URL(target.url),file=join(profile,'connection-'+key+'.json');
 if(target.accountId&&account?.id!==target.accountId)throw Error('请重新登录云舱帐号');
 const controlSession=session.fromPartition(account?'cloustra-account-control-'+key:legacy?'persist:butler-home-'+createHash('sha256').update(home.origin).digest('hex').slice(0,16):'persist:cloustra-connection-'+key,{cache:true});
 let officeHost='',officeBase='';
 const officeRelay=await createOnlyOfficeRelay({
  upstreamHost:()=>officeHost,basePath:()=>officeBase,
  openStream:async signal=>openOnlyOfficeCloudStream(await credentials(),signal),
 });
 restrictControlSession(controlSession,home.href,{relayOrigin:officeRelay.origin,account:!!account});
 if(account)await controlSession.cookies.set({url:home.origin,name:'__Host-cloustra-account',value:account.token,path:'/',secure:true,httpOnly:true,sameSite:'strict'});
 let network,closed=false,switching=false,route='cloud',state='连接网页版 · 尚未连接',writes=Promise.resolve();
 try{const saved=JSON.parse(await readFile(file,'utf8'));if(['cloud','direct'].includes(saved.route))route=saved.route;}catch{}
 const pending=new Set(),pages=new Map(),queued=new Map();
 const proxy=await createClientProxy(async(hostname,port,signal)=>{activate();return network.open(hostname,port,signal);});
 // A replica must never clear the local profile or an older independent profile.
 const websiteSession=await createWebsiteSession('persist:cloustra-host-session-'+key,proxy);
 async function credentials(){
  const cookies=await controlSession.cookies.get({url:home.href});
  if(!cookies.some(c=>c.httpOnly&&c.secure&&(account?c.name==='__Host-cloustra-account':/^__Host-butler-(public|preview)(-|$)/.test(c.name))))throw Error('请先在连接网页版完成配对');
  const eventURL=new URL('events',home);eventURL.protocol=home.protocol==='https:'?'wss:':'ws:';
  return {url:eventURL.href,headers:{Origin:home.origin,...(account?{'X-Cloustra-Account':'1'}:{}),Cookie:cookies.map(c=>`${c.name}=${c.value}`).join('; ')}};
 }
 const sessionSync=startClientSessionSync({cookies:websiteSession.cookies,connection:credentials,onState:()=>onChange()});
 websiteSession.webRequest.onBeforeRequest((details,callback)=>{
  recordWebsiteRequest(details);pending.add(details.id);
  if(!/^https?:|^wss?:/.test(details.url)){callback({cancel:closed});return;}
  if(switching&&!closed&&queued.size<256){queued.set(details.id,callback);return;}
  if(closed||switching){callback({cancel:true});return;}
  // Give host identity a bounded head start before Chromium assembles headers.
  // If sharing is unavailable, browse after clearing the partial replica; the
  // independent website carrier still checks the selected host authorization.
  void sessionSync.prepareBrowsing().then(()=>callback({cancel:closed}),()=>callback({cancel:true}));
 });
 websiteSession.webRequest.onCompleted(details=>{pending.delete(details.id);});
 websiteSession.webRequest.onErrorOccurred(details=>{pending.delete(details.id);queued.delete(details.id);});
 // webRequest completes a WebSocket at the handshake, not at socket close.
 // Observe only native lifecycle IDs; never inspect frames or inject page code.
 function track(contents,{popup=false,restore=false}={}){
  const id=contents.id,debug=contents.debugger;
  if(pages.has(id))return pages.get(id).ready;
  const entry={sockets:new Set(),unknown:true};pages.set(id,entry);
  const event=(_event,method,params)=>{if(method==='Network.webSocketCreated')entry.sockets.add(params.requestId);else if(method==='Network.webSocketClosed')entry.sockets.delete(params.requestId);};
  const detached=()=>{entry.unknown=true;};
  const cleanup=()=>{debug.removeListener('message',event);debug.removeListener('detach',detached);pages.delete(id);};
  entry.cleanup=cleanup;debug.on('message',event);debug.on('detach',detached);contents.once('destroyed',cleanup);
  try{if(!debug.isAttached())debug.attach('1.3');const enable=debug.sendCommand('Network.enable');if(!popup&&!restore)void contents.loadURL('about:blank').catch(()=>{});entry.ready=enable.then(()=>{entry.unknown=false;},()=>{});}
  catch{entry.ready=Promise.resolve();}
  return entry.ready;
 }
 const capture=(event,item,contents)=>onDownload(event,item,'host',target,contents);
 const mail=temporaryMailSession({session,proxy,installProxy:installWebsiteProxy,startSync:startClientSessionSync,connection:credentials,
  configure:configureMail,capture,record:recordWebsiteRequest,pending,available:()=>!closed&&!switching});
 const captureControl=(event,item,contents)=>onDownload(event,item,'client',target,contents);
 websiteSession.on('will-download',capture);controlSession.on('will-download',captureControl);
 function persistRoute(){const snapshot=JSON.stringify({version:1,route});writes=writes.catch(()=>{}).then(async()=>{await writeFile(file+'.tmp',snapshot,{mode:0o600});await rename(file+'.tmp',file);});void writes.catch(()=>{});}
 function activate(){
  if(closed)throw Error('连接已关闭');if(network)return;
  network=new BrowserConnection({connect:async(signal,failed,available)=>{
   if(route==='direct')return startDirect({home,homeSession:controlSession,accountAuthorization:!!account,onFailure:error=>failed(Error(error)),onAvailability:available,signal});
   if(cloudConnector)return cloudConnector(signal,failed,target);
   return connectCloud(await credentials(),signal,failed);
  },onState:status=>{
   if(closed)return;
   state=`${target.name} · ${route==='direct'?'直连':'云端'} · ${status.status==='connected'?'已连接':status.status==='connecting'?'正在连接…':`正在重连（${status.attempt}）`}`;
   if(status.error?.includes('完成配对'))state=status.error;
   if(status.status==='connected')persistRoute();onChange();
  }});
 }
 const stopCredentials=await watchCredentials(controlSession.cookies,home.href,()=>{sessionSync.reconnect();mail.reconnect();proxy.disconnect();void websiteSession.closeAllConnections().catch(()=>{});if(network)network.resume();});
 async function officeRelayOrigin(){
  const response=await controlSession.fetch(new URL('api/onlyoffice/status',home).href,{redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok||closed)throw Error('请重新连接主机后打开编辑器。');
  const status=await response.json(),url=new URL(status.editorOrigin);
  if(!status.available||url.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||url.origin!==status.editorOrigin){
   throw Error('主机尚未启用可通过云舱转发的 ONLYOFFICE 服务。');
  }
  const bridge=new URL(status.bridgeUrl);
  if(bridge.origin!==url.origin||!bridge.pathname.endsWith('/cloustra-editor.html'))throw Error('主机编辑器地址无效。');
  officeHost=url.host;officeBase=bridge.pathname.slice(0,-'/cloustra-editor.html'.length);
  return officeRelay.origin;
 }
 const prepareWorkspace=workspaceAssets?contents=>installDesktopWorkspaceAssets(contents,home.href,workspaceAssets,officeRelay.origin):undefined;
 return {prepareWorkspace,officeRelayOrigin,pageConnection:credentials,id:key,mode:'connected',target,session:websiteSession,controlSession,proxy,
  get mailSession(){return mail.session;},get mailReady(){return mail.ready;},prepareMailWebsite:()=>mail.prepare(),
  get route(){return route;},get state(){return sessionSync.active&&!sessionSync.ready?sessionSync.degraded?`${state} · ${sessionSync.error||'主机登录正在自动同步'}`:sessionSync.state:state;},get switching(){return switching;},get active(){return !!network;},get carrierReady(){return !closed&&!switching&&!!network?.available;},activate,track,warmup({check=true}={}){activate();if(check)network.check();if(!sessionSync.active)void sessionSync.prepare().catch(()=>{});},prepareWebsite:()=>sessionSync.prepare(),flushWebsiteSession:()=>sessionSync.flush(),
  async changeRoute(value){
   if(!['cloud','direct'].includes(value))throw Error('无效连接方式');if(switching)throw Error('正在切换连接方式，请稍候');
   if(route===value){if(sessionSync.degraded)sessionSync.reconnect();activate();network.check();return;}
   if(isBusy()||pending.size||network?.waiters.size||[...pages.values()].some(page=>page.unknown||page.sockets.size))throw Error('网页、下载或任务仍在使用连接，请完成操作或关闭相关网页后再切换。');
   switching=true;onChange();
   try{await Promise.all([websiteSession.closeAllConnections(),mail.disconnect()]);network?.close();network=undefined;proxy.disconnect();route=value;activate();}
   finally{switching=false;const waiting=[...queued.values()];queued.clear();for(const callback of waiting)callback({cancel:closed});onChange();}
  },
  reconnect(){if(sessionSync.degraded)sessionSync.reconnect();if(network)network.check();},
  check(){if(network)network.check();},resume(){if(network)network.resume();},
  async close(){if(closed)return;closed=true;await officeRelay.close();this.pageChannel?.close();stopCredentials();network?.close();await Promise.all([sessionSync.close(),mail.close()]);for(const callback of queued.values())callback({cancel:true});queued.clear();for(const entry of [...pages.values()])entry.cleanup();websiteSession.removeListener('will-download',capture);controlSession.removeListener('will-download',captureControl);websiteSession.webRequest.onBeforeRequest(null);websiteSession.webRequest.onCompleted(null);websiteSession.webRequest.onErrorOccurred(null);await proxy.close();if(account){await controlSession.closeAllConnections();await controlSession.clearStorageData();}await writes.catch(()=>{});},
 };
}
