import {markEditorWorkbench} from './control-editor-policy.mjs';
import {installNewTabProtocol} from './new-tab-protocol.mjs';
import {app,session,WebContentsView} from 'electron';
import {fileURLToPath} from 'node:url';
const inputPreload=fileURLToPath(new URL('./generated/website-input.cjs',import.meta.url));

// HTTP/3 uses UDP, outside the authenticated TCP carrier.
app.commandLine.appendSwitch('disable-quic');
const proxiedSessions=new WeakSet(),requestMethods=new Map();
export const recordedRequestMethod=wc=>requestMethods.get(wc.id);
export const websiteRequestMethod=wc=>recordedRequestMethod(wc)||'GET';
export function recordWebsiteRequest(details){if(details.resourceType==='mainFrame'&&details.webContentsId)requestMethods.set(details.webContentsId,details.method);}

// Every website view is unprivileged, including new-window views.
// Subframes run only the sandboxed edit observer. Node remains disabled and no
// Electron/IPC capability is exposed to website JavaScript.
export const websitePreferences=ses=>({session:ses,preload:inputPreload,nodeIntegration:false,nodeIntegrationInSubFrames:true,nodeIntegrationInWorker:false,contextIsolation:true,sandbox:true,webSecurity:true,webviewTag:false,plugins:true,allowRunningInsecureContent:false});
export function createWebsiteView(ses,options={}) {
 if(options.webContents&&options.webContents.session!==ses)throw Error('Popup session mismatch');
 const view=new WebContentsView({...options.webContents?{webContents:options.webContents}:{},webPreferences:{...options.webPreferences,...websitePreferences(ses)}});
 const contentsId=view.webContents.id;view.webContents.once('destroyed',()=>requestMethods.delete(contentsId));
 if(proxiedSessions.has(ses))view.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
 return view;
}

export function createAccountSpaceView(ses,preload,origin,language='zh-CN'){return new WebContentsView({webPreferences:{...websitePreferences(ses),preload,nodeIntegrationInSubFrames:false,additionalArguments:['--cloustra-space-social-origin='+origin,'--cloustra-language='+language]}});}

// Only the fixed local workbench receives privileged app/task capabilities.
export function createWorkbenchView(ses,preload,origin){
 return markEditorWorkbench(new WebContentsView({webPreferences:{...websitePreferences(ses),preload,nodeIntegrationInSubFrames:false,additionalArguments:['--cloustra-workbench-origin='+origin]}}));
}
export function createConsoleView(ses,preload,url){
 return markEditorWorkbench(new WebContentsView({webPreferences:{...websitePreferences(ses),preload,nodeIntegrationInSubFrames:false,additionalArguments:['--cloustra-console-url='+url]}}));
}

export function createHostBrowserView(ses,preload,url,homepage=false,windowId){return new WebContentsView({webPreferences:{...websitePreferences(ses),preload,nodeIntegrationInSubFrames:false,additionalArguments:['--cloustra-host-browser='+url,...windowId?['--cloustra-host-window='+windowId]:[],...homepage?['--cloustra-host-homepage']:[]]}});}

export async function createWebsiteSession(partition,proxy) {
 if(!partition.startsWith('persist:'))throw Error('Invalid browser session');
 const ses=session.fromPartition(partition,{cache:true});installNewTabProtocol(ses);
 if(!proxy){ses.webRequest.onBeforeRequest((details,callback)=>{recordWebsiteRequest(details);callback({cancel:false});});await ses.setProxy({mode:'system'});return ses;}
 await installWebsiteProxy(ses,proxy);
 return ses;
}

export async function installWebsiteProxy(ses,proxy) {
 const endpoint=new URL(proxy.server);
 if(endpoint.protocol!=='http:'||endpoint.hostname!=='127.0.0.1'||!endpoint.port||endpoint.username||endpoint.password)throw Error('Invalid browser proxy configuration');
 proxiedSessions.add(ses);
 await ses.setProxy({mode:'fixed_servers',proxyRules:endpoint.origin,proxyBypassRules:'<-loopback>'});
 const authenticate=(event,contents,_details,auth,callback)=>{
  if(contents?.session!==ses||!auth.isProxy||auth.host!==endpoint.hostname||auth.port!==Number(endpoint.port))return;
  event.preventDefault();callback(proxy.username,proxy.password);
 };
 app.on('login',authenticate);
 return ()=>app.removeListener('login',authenticate);
}
