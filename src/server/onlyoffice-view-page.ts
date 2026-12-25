import {createRequire} from 'node:module';
import {accessSync,constants} from 'node:fs';
import {randomUUID} from 'node:crypto';
import type {Browser,Page} from 'playwright-core';
import {failure} from './onlyoffice-protocol.js';
import {windowsBrowser} from './browser/executable.js';

export interface HostEditorLaunch {apiScriptUrl:string;config:object}
export interface EditorPageState {ready:boolean;dirty:boolean;ended:boolean;error?:string}
interface EditorWindow extends Window {editorViewState?:EditorPageState;closeEditor?:()=>void}
const apiPath='/web-apps/apps/api/documents/api.js';
const hostPage='http://cloustra-office-view.localhost/';

export function hostChrome(executablePath?:string){
  const paths=executablePath?[executablePath]:[
    '/opt/google/chrome/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ...[windowsBrowser()].filter((path):path is string=>!!path),
  ];
  const runnable=(path:string)=>{try{accessSync(path,constants.X_OK);return true;}catch{return false;}};
  const installed=paths.find(runnable);
  if(installed||executablePath)return installed;
  const {chromium}=createRequire(import.meta.url)('playwright-core') as typeof import('playwright-core');
  const bundled=chromium.executablePath();
  return runnable(bundled)?bundled:undefined;
}

function editorAddress(launch:HostEditorLaunch){
  const api=new URL(launch.apiScriptUrl);
  if(api.protocol!=='http:'||!['127.0.0.1','localhost','[::1]'].includes(api.hostname)||api.username||api.password||api.search||api.hash||!api.pathname.endsWith(apiPath)||[4317,4318,4327].includes(Number(api.port)))throw failure(503,'主机兼容编辑需要独立的本地文档服务。');
  return {origin:api.origin,base:api.pathname.slice(0,-apiPath.length),host:api.host};
}

export async function openEditorPage(launch:HostEditorLaunch,sessionId:string,dimensions:{width:number;height:number},executablePath:string,retain:(browser:Browser)=>void){
  const engine=editorAddress(launch);
  // Chromium also enforces the origin boundary for HTTP redirects and sockets not intercepted by Playwright.
  // Port zero cannot be a listening proxy. Only the configured Docs host:port can use the network directly.
  const enginePort=new URL(engine.origin).port||'80';
  const engineAuthority=`${new URL(engine.origin).hostname}:${enginePort}`;
  const {chromium}=await import('playwright-core');
  const browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,timeout:12000,proxy:{server:'http://127.0.0.1:0',bypass:`<-loopback>,${engineAuthority}`},args:['--disable-quic','--disable-background-networking','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']});
  try{
    retain(browser);
    const context=await browser.newContext({viewport:dimensions,acceptDownloads:false,permissions:[],serviceWorkers:'block'});
    // The isolated local parent needs Chromium's loopback permission. Egress
    // remains constrained to the selected Docs origin and paths below.
    try{await context.grantPermissions(['local-network-access'],{origin:new URL(hostPage).origin});}
    catch(error){if(!/Unknown permission|Invalid parameters/i.test(String(error)))throw error;}
    const page=await context.newPage();page.setDefaultTimeout(12000);
    context.on('page',popup=>{if(popup!==page)void popup.close().catch(()=>{});});
    page.on('filechooser',chooser=>{void chooser.setFiles([]).catch(()=>{});});
    page.on('download',download=>{void download.cancel().catch(()=>{});});
    function enginePath(url:URL,socket=false){
      if(url.username||url.password||url.host!==engine.host||url.protocol!==(socket?'ws:':'http:')||!url.pathname.startsWith(engine.base+'/'))return;
      const path=url.pathname.slice(engine.base.length);
      if(/%(?:25|2f|5c|2e)/i.test(path)||path.includes('//'))return;
      return path.replace(/^\/\d+\.\d+(?:\.\d+)*(?:[-.][\w-]+)?(?=\/)/,'');
    }
    const sameSessionSocket=(path:string)=>path===`/doc/${sessionId}/c`||path.startsWith(`/doc/${sessionId}/c/`);
    await context.routeWebSocket(/.*/,socket=>{
      const path=enginePath(new URL(socket.url()),true);
      if(path&&sameSessionSocket(path))socket.connectToServer();else void socket.close({code:1008});
    });
    await context.route(/.*/,async route=>{
      const request=route.request(),url=new URL(request.url());
      let main=false;
      if(request.isNavigationRequest()){
        try{const frame=request.frame();if(frame.page()!==page){await route.abort();return;}main=frame===page.mainFrame();}
        catch{await route.abort();return;}
      }
      if(url.href===hostPage&&main){
        await route.fulfill({contentType:'text/html',headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':`default-src 'none'; frame-src ${engine.origin}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`},body:'<!doctype html><html><head><style>html,body,iframe{width:100%;height:100%;margin:0;overflow:hidden;border:0;display:block}</style></head><body></body></html>'});return;
      }
      const path=enginePath(url);
      if(!path||main){await route.abort();return;}
      const asset=/^\/(?:web-apps\/|sdkjs\/|sdkjs-plugins\/|fonts\/|dictionaries\/|cache\/files\/)/.test(path)||['/cloustra-editor.html','/cloustra-editor.js','/document_editor_service_worker.js','/meta/formats','/plugins.json','/themes.json','/baseurl'].includes(path);
      const endpoint=sameSessionSocket(path)||['upload','downloadas','savefile','printfile','downloadfile'].some(name=>path===`/${name}/${sessionId}`||path.startsWith(`/${name}/${sessionId}/`));
      if(asset&&['GET','HEAD'].includes(request.method())||endpoint&&['GET','HEAD','POST'].includes(request.method()))await route.continue();else await route.abort();
    });
    await page.goto(hostPage,{waitUntil:'domcontentloaded'});
    const bridge=new URL(engine.base+'/cloustra-editor.html',engine.origin),channel=randomUUID();
    bridge.hash=new URLSearchParams({channel,parent:new URL(hostPage).origin}).toString();
    await page.evaluate(({channel,src,origin,config})=>{
      const state:EditorPageState={ready:false,dirty:false,ended:false};const host=window as EditorWindow;
      host.editorViewState=state;
      const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-same-origin allow-scripts allow-forms allow-modals');
      window.addEventListener('message',event=>{
        if(event.source!==frame.contentWindow||event.origin!==origin||event.data?.channel!==channel)return;
        switch(event.data.type){
          case 'boot':frame.contentWindow?.postMessage({channel,type:'init',data:config},origin);break;
          case 'ready':state.ready=true;break;
          case 'change':if(event.data.data===true)state.dirty=true;break;
          case 'ended':state.ended=true;break;
          case 'failure':state.error='主机编辑器报告错误。';break;
        }
      });
      host.closeEditor=()=>frame.contentWindow?.postMessage({channel,type:'close'},origin);
      frame.src=src;document.body.append(frame);
    },{channel,src:bridge.href,origin:engine.origin,config:launch.config});
    await page.waitForFunction(()=>{const s=(window as EditorWindow).editorViewState;return s?.ready||s?.error||s?.ended;},undefined,{timeout:25000});
    const state=await readEditorState(page);if(!state.ready||state.error||state.ended)throw failure(503,'主机文档编辑器未能就绪。');
    return page;
  }catch(error){await browser.close().catch(()=>{});throw error;}
}
export async function readEditorState(page:Page):Promise<EditorPageState>{
  const state=await page.evaluate(()=>(window as EditorWindow).editorViewState);
  if(!state)throw failure(410,'主机编辑窗口已经关闭。');return state;
}
export async function closeEditorPage(page:Page){
  await page.evaluate(()=>(window as EditorWindow).closeEditor?.());
  return readEditorState(page);
}
