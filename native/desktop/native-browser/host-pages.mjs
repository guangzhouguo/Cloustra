import {randomUUID} from 'node:crypto';

function publicURL(value){
 try{
  const url=new URL(value);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)return;
  if(/(?:login|signin|oauth|authorize|callback|session)/i.test(url.pathname)||[...url.searchParams.keys()].some(key=>/token|secret|code|state|ticket|password/i.test(key))){url.search='';url.hash='';}
  return url.href;
 }catch{}
}

/** Metadata of this host's native pages; unrelated connected profiles never enter it. */
export class NativeHostPages {
 constructor({tabs,context,background=()=>new Map(),session}){Object.assign(this,{tabs,context,background,session});this.epoch=randomUUID();this.logins=new Map();}
 list(){
  const pages=[];
  const append=(id,wc,fallback,extra)=>{
   try{
    if(wc?.isDestroyed())return;const url=publicURL(wc?.getURL()||fallback.url);if(!url)return;
    // The app and control surfaces are never website directory entries.
    if(this.context.home&&new URL(url).origin===new URL(this.context.home).origin)return;
    pages.push({id,url,title:(wc?.getTitle()||fallback.title||new URL(url).hostname).slice(0,300),...extra});
   }catch{/* A closing tab must not break the rest of the directory. */}
  };
  for(const tab of this.tabs.items){
   if(tab.context!==this.context||tab.home||tab.gateway||tab.workspace||tab.management||tab.hostBrowser||tab.officialMail)continue;
   append(tab.id,tab.view?.webContents,tab,{kind:'native',profile:'daily',state:'available'});
  }
  for(const[id,page]of this.background())append(id,page.wc,{}, {kind:'background',profile:'daily',state:'available'});
  return {epoch:this.epoch,pages};
 }
 async handle(command){
  if(command?.kind==='pages')return this.list();
  if(command?.kind==='login-open'){
   if(command.epoch&&command.epoch!==this.epoch)throw Error('主机已重新启动');
   if(typeof command.requestId!=='string'||command.requestId.length>100)throw Error('无效登录请求');
   let tab=this.logins.get(command.requestId);
   if(tab&&!this.tabs.items.includes(tab))return {epoch:this.epoch,pageId:tab.id,available:false};
   if(!tab){tab=this.tabs.add('https://github.com/login',{context:this.context,deviceId:'local'});tab.loginPending=true;tab.sensitive=true;this.logins.set(command.requestId,tab);this.tabs.onChange?.();}
   return {epoch:this.epoch,pageId:tab.id};
  }
  const tab=this.logins.get(command?.requestId),available=command?.epoch===this.epoch&&tab?.id===command?.pageId&&this.tabs.items.includes(tab)&&!tab.view?.webContents?.isDestroyed();
  if(command?.kind==='login-check')return {available:!!available};
  if(!available)throw Error('主机原页已关闭或重新启动');
  if(command.kind==='login-release'){tab.loginPending=false;this.tabs.onChange?.();return {released:true};}
  if(command.kind==='login-verify'){
   // Read-only verification uses the HOST jar. The page body never leaves it.
   const response=await this.session.fetch('https://github.com/settings/profile',{credentials:'include',cache:'no-store',redirect:'follow',signal:AbortSignal.timeout(10000)});
   if(response.url&&response.url!=='https://github.com/settings/profile'||response.status!==200||!response.headers.get('content-type')?.includes('text/html')){await response.body?.cancel();return {authenticated:false};}
   const reader=response.body?.getReader();if(!reader)return {authenticated:false};let bytes=0;const chunks=[];
   try{for(;;){const {done,value}=await reader.read();if(done)break;bytes+=value.length;if(bytes>4*1024*1024)throw Error('网站响应过大');chunks.push(value);}}finally{await reader.cancel();}
   const html=Buffer.concat(chunks).toString('utf8');
   return {authenticated:/<meta\b(?=[^>]*\bname=["']user-login["'])(?=[^>]*\bcontent=["'][A-Za-z0-9][A-Za-z0-9-]{0,38}["'])[^>]*>/i.test(html)};
  }
  throw Error('不支持的主机网页操作');
 }
}
