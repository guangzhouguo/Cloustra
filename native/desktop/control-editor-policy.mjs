import {allowsControlURL} from './browser-target.mjs';

const loopback=url=>['127.0.0.1','localhost','[::1]'].includes(url.hostname);
function parsed(value){try{return new URL(value);}catch{return null;}}
function httpOrigin(url){
 if(!url)return '';
 if(url.protocol==='wss:')return 'https://'+url.host;
 if(url.protocol==='ws:')return 'http://'+url.host;
 return url.origin;
}
function address(value){const url=parsed(value);if(!url)return '';url.hash='';return url.href;}
function sameFrame(a,b){return a&&b&&a.frameTreeNodeId===b.frameTreeNodeId;}
function trustedTop(home,frame){
 const url=parsed(frame?.url);
 if(!url||url.origin!==home.origin||url.username||url.password)return false;
 return url.pathname===home.pathname||home.pathname==='/'&&/^\/_developer-preview\/(?:r\/[a-zA-Z0-9_-]+\/)?$/.test(url.pathname);
}

const controlPages=new WeakSet();
export function markEditorWorkbench(view){controlPages.add(view.webContents);return view;}

const chartModule=/^https:\/\/persistent\.oaistatic\.com\/plugins\/visualize\/charts\/(?:(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}|[a-f0-9]{64})\/(?:plot|controls|dashboard)\.js$/;

function trustedRelay(value){
 if(!value)return null;
 const relay=parsed(value);
 if(!relay||relay.origin!==value||relay.protocol!=='http:'||!relay.port||!(/^[a-f0-9]{32}\.localhost$/.test(relay.hostname)))throw Error('无效的本机 ONLYOFFICE 转发入口。');
 return relay.origin;
}
function addFrameSource(policy,origin){
 const directives=policy.split(';').map(item=>item.trim()).filter(Boolean);
 const find=name=>directives.findIndex(value=>value.split(/\s+/,1)[0].toLowerCase()===name);
 const index=find('frame-src');
 const base=index!==-1?index:[find('child-src'),find('default-src')].find(value=>value!==-1);
 // If frames aren't restricted by this policy, there is nothing to widen.
 if(base===undefined)return policy;
 const sources=directives[base].split(/\s+/).slice(1).filter(s=>s!=="'none'");
 const frameDirective='frame-src '+[...new Set([...sources,origin])].join(' ');
 if(index===-1)directives.push(frameDirective);else directives[index]=frameDirective;
 return directives.join('; ');
}

function declaredBridge(status,home,relay){
 const url=parsed(status?.bridgeUrl);
 if(!status?.configured||!status.available||!url||url.origin!==status.editorOrigin||url.origin===home.origin||
   url.username||url.password||url.hash||url.search||!url.pathname.endsWith('/cloustra-editor.html'))return null;
 if(relay&&url.protocol==='http:'&&loopback(url))return new URL('/cloustra-editor.html',relay);
 if(url.protocol!=='https:'&&!(url.protocol==='http:'&&loopback(url)&&home.protocol==='http:'&&loopback(home)))return null;
 return url;
}

function originOfFrame(frame){
 const url=parsed(frame?.url);
 return httpOrigin(url);
}

/** Only this host's authenticated control surface can start an editor. A new
 * bridge load obtains the exact allowed URL from the host, never from the page. */
export function controlEditorPolicy(homeURL,readStatus,{relayOrigin}={}){
 const home=new URL(homeURL),grants=new Map(),relay=trustedRelay(relayOrigin);
 function controls(details){
   if(!allowsControlURL(home.href,details.url,{resource:details.method==='GET'&&['script','stylesheet','image','font','other'].includes(details.resourceType)}))return false;
   const origin=details.initiatorOrigin;
   if(origin&&origin!==home.origin&&origin!=='null')return false;
   // Never send a control request from an editor/third-party descendant, even
   // if it tries to navigate a child frame back into the paired host.
   let frame=details.frame;
   while(frame){
     const origin=originOfFrame(frame);
     if(origin&&origin!=='null'&&origin!==home.origin)return false;
     frame=frame.parent;
   }
   // Opaque frame-less workers can't prove they belong to the workbench.
   return !(origin==='null'&&!details.frame);
 }
 function currentTop(wc){
   if(!controlPages.has(wc)||wc.isDestroyed())return null;
   const top=wc.mainFrame;
   return trustedTop(home,top)?top:null;
 }
 // Only the direct, sandboxed visualization runner may import chart code.
 // Keep these requests outside controls() so they never receive host credentials.
 function allowsChart(details){
   const {webContents:wc,webContentsId,frame}=details;
   if(details.method!=='GET'||details.resourceType!=='script'||details.initiatorOrigin!=='null'||
      frame?.origin!=='null'||!chartModule.test(details.url))return false;
   const top=currentTop(wc);
   if(!top||!sameFrame(frame.parent,top)||(webContentsId!==undefined&&webContentsId!==wc.id))return false;
   const base=home.origin+home.pathname;
   if(!frame.url.startsWith(base))return false;
   const path=frame.url.slice(base.length);
   if(path==='tools/visualization/1/index.html')return true;
   const prefix=home.pathname==='/'?'_developer-preview/r/':'_client/';
   return path.startsWith(prefix)&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/tools\/visualization\/1\/index\.html$/.test(path.slice(prefix.length));
 }
 function eligibleBridge(details,url){
   const top=currentTop(details.webContents),frame=details.frame;
   if(details.method!=='GET'||details.resourceType!=='subFrame'||!top||!frame||
      details.initiatorOrigin!==home.origin||url.search||!url.pathname.endsWith('/cloustra-editor.html'))return false;
   return sameFrame(frame,top)||sameFrame(frame.parent,top);
 }
 function hasBridgeAncestor(frame,top,bridge){
   for(let child=frame;child&&!sameFrame(child,top);child=child.parent){
     if(sameFrame(child.parent,top)&&address(child.url)===bridge)return true;
   }
   return false;
 }
 function allowsEditor(details,url){
   for(const [id,grant] of grants){
     const {wc,bridge}=grant,top=currentTop(wc);
     if(!top||wc.isDestroyed()||!sameFrame(top,grant.top)){grants.delete(id);continue;}
     if(httpOrigin(url)!==grant.origin||details.resourceType==='mainFrame'||url.username||url.password)continue;
     if(details.webContentsId!==undefined&&details.webContentsId!==id)continue;
     if(details.initiatorOrigin&&details.initiatorOrigin!==grant.origin&&details.initiatorOrigin!=='null')continue;
     const frame=details.frame;
     if(frame&&hasBridgeAncestor(frame,top,bridge))return true;
     // Chromium may omit the frame for editor-origin worker/socket requests.
     // In that case require the browser-reported origin AND a live bridge.
     if(!frame&&details.initiatorOrigin===grant.origin&&details.resourceType!=='subFrame'&&
        top.framesInSubtree.some(child=>hasBridgeAncestor(child,top,bridge)))return true;
   }
   return false;
 }
 return {
   controls,
   async allow(details){
     if(controls(details))return true;
     const url=parsed(details.url);
     if(!url||!['http:','https:','ws:','wss:'].includes(url.protocol)||url.username||url.password||httpOrigin(url)===home.origin)return false;
     if(allowsChart(details))return true;
     if(eligibleBridge(details,url)){
       const wc=details.webContents,top=currentTop(wc);
       const bridge=declaredBridge(await readStatus(),home,relay);
       if(!bridge||address(url.href)!==bridge.href||!sameFrame(currentTop(wc),top)||!eligibleBridge(details,url))return false;
       if(!grants.has(wc.id))wc.once('destroyed',()=>grants.delete(wc.id));
       grants.set(wc.id,{wc,top,bridge:bridge.href,origin:bridge.origin});
       return true;
     }
     return allowsEditor(details,url);
   },
   requestHeaders(details,account){
     const control=controls(details);
     const url=parsed(details.url);
     const editorAuth=!control&&url&&details.initiatorOrigin===httpOrigin(url)&&allowsEditor(details,url);
     const chart=!control&&chartModule.test(details.url);
     const headers={...details.requestHeaders};
     for(const name of Object.keys(headers)){
       if(chart&&/^(?:proxy-authorization|referer)$/i.test(name))delete headers[name];
       if(/^x-cloustra-account$/i.test(name)||!control&&/^(?:cookie2?|x-butler-.+|x-cloustra-.+)$/i.test(name))delete headers[name];
       // A Docs-origin SDK request may carry its own editor JWT; don't forward
       // Authorization from the embedding host or a redirect to the editor.
       if(!control&&/^authorization$/i.test(name)&&!(editorAuth&&/^Bearer /i.test(String(headers[name]))))delete headers[name];
     }
     if(control&&account)headers['X-Cloustra-Account']='1';
     return headers;
   },
   responseHeaders(details){
     const headers=details.responseHeaders??{};
     if(httpOrigin(parsed(details.url))!==home.origin){
       return Object.fromEntries(Object.entries(headers).filter(([name])=>!/^set-cookie2?$|^clear-site-data$/i.test(name)));
     }
     if(!relay||details.resourceType!=='mainFrame'||!controlPages.has(details.webContents)||!trustedTop(home,{url:details.url}))return headers;
     const type=Object.entries(headers).find(([name])=>name.toLowerCase()==='content-type')?.[1];
     if(!type?.some(value=>/^text\/html(?:;|$)/i.test(value)))return headers;
     return Object.fromEntries(Object.entries(headers).map(([name,values])=>[
       name,name.toLowerCase()==='content-security-policy'?values.map(value=>addFrameSource(value,relay)):values,
     ]));
   },
 };
}
