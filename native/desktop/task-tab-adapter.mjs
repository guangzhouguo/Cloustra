import {randomUUID} from 'node:crypto';
// The automation interface never reads form values.
function clearForTask(){
 const sensitive='input[type=password],input[autocomplete*="password" i],input[autocomplete~="one-time-code" i],input[name*="captcha" i],input[name="otp" i]';
 for(const element of document.querySelectorAll(sensitive)){
  if(element.getClientRects().length&&getComputedStyle(element).visibility==='visible')return false;
 }
 return true;
}
const safeToResume='('+clearForTask.toString()+')()';
async function checkTaskForm(wc){
 let safe=false;
 try{safe=await wc.executeJavaScriptInIsolatedWorld(4322,[{code:safeToResume}],false);}catch{}
 if(safe!==true)throw Error('当前网页仍在登录或验证，请本人操作。');
}
// Never expose form fields, URL credentials, or links with login callback parameters.
function readTaskPage(){
 const clone=document.body?.cloneNode(true);
 clone?.querySelectorAll('input,textarea,select,[contenteditable],script,style,noscript,iframe,[hidden],[aria-hidden="true"]').forEach(e=>e.remove());
 const text=clone?.textContent||'';
 const links=[];
 for(const anchor of clone?.querySelectorAll('a[href]')||[]){
  let url;try{url=new URL(anchor.href);}catch{continue;}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)continue;
  url.search='';url.hash='';
  links.push({text:(anchor.textContent||'').slice(0,160),url:url.href.slice(0,1024)});
  if(links.length===50)break;
 }
 return {source:'untrusted-website',url:(location.origin+location.pathname).slice(0,2048),title:document.title.slice(0,500),text:text.slice(0,40000),truncated:text.length>40000,links};
}
export const TASK_READ=`(${safeToResume}?(${readTaskPage.toString()})():null)`;

// Handles pin the tab created by this tool. Never fall back to a selected
// tab, a popup, or a different page that happens to have the same URL.
export function createTaskTabAdapter({tabs,blockedOrigins=[],getContext=()=>undefined,bindLogin,verifyLogin}){
 const handles=new Map();
 const allowed=url=>{const u=new URL(url);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||blockedOrigins.includes(u.origin))throw Error('不能将控制工作台作为任务网页');return u.href;};
 function get(id){
  const handle=handles.get(id);
  if(handle){
   let tab=handle.tab;
   if(tab.exported){
    const current=tabs.items.find(t=>t.context===tab.context&&t.homePageId===handle.pageId&&!t.exported&&!t.handoffPrepared&&!t.handoffRecovery);
    if(!current)throw Error('网页已在其他设备打开。');
    handle.tab=tab=current;
   }
   if(tabs.items.includes(tab)&&tab.view&&!tab.view.webContents.isDestroyed()&&!tab.context?.outdated)
    return {tab,wc:tab.view.webContents,handle};
   handles.delete(id);
  }
  throw Object.assign(Error('原网页已关闭。'),{lost:true});
 }
 return {
  async open(taskId,url){
   const tab=tabs.add(allowed(url),{context:getContext()});
   const wc=tab.view.webContents;
   handles.set(taskId,{tab,pageId:tab.id,epoch:randomUUID(),login:bindLogin?.()});
   // tabs.add owns navigation, network tracking and the ordinary profile.
   await new Promise((resolve,reject)=>{
    const finish=error=>{
     clearTimeout(timer);
     wc.removeListener('dom-ready',ready);wc.removeListener('did-fail-load',fail);wc.removeListener('destroyed',gone);
     if(error)reject(error);else resolve();
    };
    const ready=()=>{if(/^https?:/.test(wc.getURL()))finish();};
    const fail=(_event,code,_desc,_url,main)=>{if(main&&code!==-3)finish(Error('网页加载失败。'));};
    const gone=()=>finish(Error('网页已关闭。'));
    const timer=setTimeout(()=>finish(Error('网页加载超时，原标签已保留。')),18000);
    wc.on('dom-ready',ready);wc.on('did-fail-load',fail);wc.once('destroyed',gone);
   }).catch(error=>{handles.delete(taskId);throw error;});
  },
  info(taskId){
   const {wc,handle}=get(taskId);
   const origin=new URL(wc.getURL()).origin;
   return {pageId:handle.pageId,epoch:handle.epoch,origin,pages:[{id:handle.pageId,origin}]};
  },
  async execute(taskId,command,{admit,jobId}={}){
   const {wc,handle,tab}=get(taskId);
   if(handle.ownerOnly)throw Error('此网页已交由本人处理登录。');
   if(command.kind==='websiteLogin'){
    handle.ownerOnly=true;
    const {origin,sessionId}=command,frame=wc.mainFrame,url=wc.getURL(),navigation=tab.navigation;
    const check=()=>{
     admit();
     const current=get(taskId);
     if(!handle.login||!verifyLogin||current.tab!==tab||current.wc!==wc||tab.id!==handle.pageId||
       tab.context!==getContext()||tab.context?.mode!=='local'||tab.handoffPrepared||tab.handoffRecovery||tab.exported||
       tab.popup||tab.home||tab.gateway||tab.workspace||tab.hostBrowser||tab.management||tab.nativeSourceId||tab.loadFailed||
       tab.closing||tab.navigation!==navigation||wc.isLoadingMainFrame()||wc.mainFrame!==frame||frame.url!==url||
       wc.getURL()!==url||!origin.startsWith('https://')||new URL(allowed(url)).origin!==origin)throw Error('请核对原任务网页。');
    };
    if(tab.loginPending||tab.sensitive)throw Error('请在原网页完成验证。');
    check();
    const verifyTask=()=>verifyLogin({taskId,jobId,pageId:tab.id,origin,sessionId},check);
    const protect=()=>{tab.loginPending=true;tab.sensitive=true;tab.taskLogin=true;tabs.onChange();};
    await handle.login({tab,wc,origin,taskId,check,verifyTask,protect});
    return;
   }
   const cdp=async(method,params)=>{if(!wc.debugger.isAttached())wc.debugger.attach('1.3');return wc.debugger.sendCommand(method,params);};
   const evaluate=code=>wc.executeJavaScriptInIsolatedWorld(4322,[{code}],true);
   if(command.kind==='read'){
    const page=await wc.executeJavaScriptInIsolatedWorld(4322,[{code:TASK_READ}],false);
    if(!page)throw Error('此网页含登录或验证表单，请在网页中完成。');
    return page;
   }
   if(command.kind!=='navigate')await checkTaskForm(wc);
   if(command.kind==='navigate'){await wc.loadURL(allowed(command.url));return;}
   if(command.kind==='key'){const codes={Enter:13,Tab:9,Escape:27,Backspace:8,ArrowDown:40,ArrowUp:38},params={key:command.key,code:command.key,windowsVirtualKeyCode:codes[command.key],nativeVirtualKeyCode:codes[command.key]};await cdp('Input.dispatchKeyEvent',{type:'keyDown',...params});await cdp('Input.dispatchKeyEvent',{type:'keyUp',...params});return;}
   // Agent actions also work when the user has switched away from the task.
   await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(command.selector)});if(!e)throw Error('Element not found');if(e.matches('input[type=password],input[autocomplete*=password],input[autocomplete=one-time-code]'))throw Error('Use human handoff for credentials');e.scrollIntoView({block:'center'});${command.kind==='click'?'e.click();':''}})()`);
   if(command.kind==='fill'){await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(command.selector)});if(!e||(!e.matches('input,textarea')&&!e.isContentEditable))throw Error('Not editable');e.focus();if(e.select)e.select();else{const r=document.createRange();r.selectNodeContents(e);const s=getSelection();s.removeAllRanges();s.addRange(r);}})()`);await cdp('Input.insertText',{text:command.text});}
  },
  async close(taskId){
   const {tab}=get(taskId);
   tabs.close(tab.id);handles.delete(taskId);
  },
 };
}
