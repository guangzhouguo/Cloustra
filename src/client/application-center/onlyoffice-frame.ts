export interface OnlyOfficeSession {
  sessionId:string;
  apiScriptUrl:string;
  config:Record<string, unknown>;
  name:string;
  revision:number;
}
export interface OnlyOfficeReceipt {
  sessionId:string;
  revision:number;
  state:'editing'|'saved'|'closed'|'error'|'conflict';
  finalized:boolean;
  canRecover?:boolean;
  message?:string;
}

declare global {
  interface Window {cloustraOfficeRelay?:{origin():Promise<string>}}
}
const localHosts=['127.0.0.1','localhost','[::1]'];
const scriptPath='/web-apps/apps/api/documents/api.js';

async function nativeOrigin(editor:URL,parent:URL,relay?:Window['cloustraOfficeRelay']){
  if(!localHosts.includes(editor.hostname)||localHosts.includes(parent.hostname))return;
  if(editor.protocol!=='http:')throw Error('远程控制无法直接访问主机的本地 HTTPS 地址，请为文档服务配置独立的 HTTPS 入口。');
  if(!relay)throw Error('此主机的 ONLYOFFICE 使用本机地址。请升级当前控制电脑的云舱桌面客户端，或为文档服务配置独立的 HTTPS 地址。');
  try{
    const value=await relay.origin(),url=new URL(value);
    if(url.origin!==value||url.protocol!=='http:'||!url.port||!(/^[a-f0-9]{32}\.localhost$/.test(url.hostname)))throw Error();
    return url.origin;
  }catch{throw Error('无法建立到主机的 ONLYOFFICE 转发，请重新连接该主机，或配置独立 HTTPS 编辑服务。');}
}

/** The host needs the browser-facing origin before issuing a signed session.
 * Resolve it once, then use that exact origin for the frame and its callback binding. */
export async function openEditorSession(editorOrigin:string,parentOrigin:string,channel:string,
    relay:Window['cloustraOfficeRelay'],open:(relayOrigin?:string)=>Promise<OnlyOfficeSession>,
    capabilities:{hostView?:number;restrictedConsole?:boolean;preferHostView?:boolean}={}){
  const editor=new URL(editorOrigin),parent=new URL(parentOrigin);
  if(editor.origin!==editorOrigin||editor.origin===parent.origin||editor.protocol!=='https:'&&!(editor.protocol==='http:'&&localHosts.includes(editor.hostname))){
    throw Error('ONLYOFFICE 需要独立的 HTTPS 服务地址；本机调试可使用独立的回环端口。');
  }
  // Old desktop consoles also block an independent HTTPS editor iframe. Normal
  // browsers can use that same URL directly, without a desktop relay.
  const remote=!localHosts.includes(parent.hostname);
  const canUseHost=capabilities.hostView===1&&remote;
  if(capabilities.preferHostView&&!canUseHost)throw Error('主机编辑画面暂不可用，请重新检测。');
  let hostView=canUseHost&&(capabilities.preferHostView===true||capabilities.restrictedConsole===true&&!relay);
  let relayOrigin:string|undefined;
  if(!hostView){
    try{relayOrigin=await nativeOrigin(editor,parent,relay);}
    catch(error){
      if(!canUseHost)throw error;
      hostView=true;
    }
  }
  const session=await open(relayOrigin),api=new URL(session.apiScriptUrl);
  if(api.origin!==editor.origin||api.username||api.password||api.search||api.hash||!api.pathname.endsWith(scriptPath)){
    throw Error('编辑服务地址已改变，请重新检测。');
  }
  const frame=new URL(api.pathname.slice(0,-scriptPath.length)+'/cloustra-editor.html',relayOrigin??editor.origin);
  frame.hash=new URLSearchParams({channel,parent:parent.origin}).toString();
  return {session,frame,hostView};
}
