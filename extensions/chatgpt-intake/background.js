import {pageStep} from './page.js';
let busy=false;
const read=async()=> (await chrome.storage.local.get('connection')).connection;
async function post(c,path,body){const response=await fetch(c.url+'/browser-intake'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Extension':chrome.runtime.id,...(c.token?{Authorization:'Bearer '+c.token}:{})},body:JSON.stringify(body),cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(15000)});const value=await response.json();if(!response.ok)throw Error(value.code||'连接失败');return value;}
async function note(message){await chrome.storage.local.set({message});}
async function locate(c){const {dispatch:d}=await chrome.storage.session.get('dispatch');if(!d)return;let tab;try{tab=await chrome.tabs.get(d.tabId);}catch{return;}if(!/^https:\/\/chatgpt\.com\/c\/[A-Za-z0-9-]+$/.test(tab.url||'')||d.reportedUrl===tab.url)return;await post(c,'/'+d.id+'/report',{event:'sent',url:tab.url});await chrome.storage.session.set({dispatch:{...d,reportedUrl:tab.url}});}
async function run(){if(busy)return;busy=true;try{
 const c=await read();if(!c)return;
 await locate(c);
 const {task,pluginUrl}=await post(c,'/next',{});if(!task){await note('已连接，等待云舱的新任务');return;}
 if(task.phase==='awaiting_plan'&&task.conversationUrl?.includes('/c/')){await note('ChatGPT 正在规划；结果由 MCP 自动回传');return;}
 let mapping=(await chrome.storage.session.get('dispatch')).dispatch;
 if(!mapping||mapping.id!==task.id){
   if(task.sendIntentAt!==null){await post(c,'/'+task.id+'/report',{event:'tab_missing'});return;}
   if(!/^https:\/\/chatgpt\.com\/plugins\/plugin_[A-Za-z0-9_-]+$/.test(pluginUrl))throw Error('插件地址无效');
   const tab=await chrome.tabs.create({url:pluginUrl,active:false});mapping={id:task.id,tabId:tab.id};await chrome.storage.session.set({dispatch:mapping});await note('已创建本任务的 ChatGPT 后台标签页');return;
 }
 let tab;try{tab=await chrome.tabs.get(mapping.tabId);}catch{if(task.sendIntentAt===null){await chrome.storage.session.remove('dispatch');return;}await post(c,'/'+task.id+'/report',{event:'tab_missing'});return;}
 if(tab.status!=='complete')return;
 if(!tab.url?.startsWith('https://chatgpt.com/')){await post(c,'/'+task.id+'/report',{event:'login'});return;}
 const invoke=async mode=>{const values=await chrome.scripting.executeScript({target:{tabId:mapping.tabId},func:pageStep,args:[task,mode]});return values[0]?.result;};
 let attempted=false,result=await invoke(task.sendIntentAt!==null?'observe':'prepare');
 if(result?.event==='loading'){if(Date.now()-task.updatedAt>90000)await post(c,'/'+task.id+'/report',{event:'page_changed',...(result.url?{url:result.url}:{})});await note('正在等待 ChatGPT 页面就绪');return;}
 if(result?.event==='prepared'){
   // Durable intent before the only send click. If this ACK is lost, never send.
   const allowed=await post(c,'/'+task.id+'/report',{event:'dispatching',url:result.url});
   if(allowed.phase!=='dispatching')return;
   attempted=true;result=await invoke('send');
 }
 if(result&&['sent','login','page_changed','send_unknown'].includes(result.event)){
   // A sent message found without our send intent is ambiguous: never generate another request.
   if(result.event==='sent'&&task.sendIntentAt===null&&!attempted)result.event='send_unknown';
   await post(c,'/'+task.id+'/report',result);await note(result.event==='sent'?'任务已发给 ChatGPT，进度请看云舱':'需要查看 ChatGPT 页面；没有自动重复发送');
 }
 }catch(e){await note('连接或页面需要检查：'+e.message);}finally{busy=false;}}
chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
chrome.alarms.get('intake').then(a=>{if(!a)chrome.alarms.create('intake',{periodInMinutes:0.5});});
chrome.alarms.onAlarm.addListener(a=>{if(a.name==='intake')void run();});
chrome.tabs.onUpdated.addListener((tabId,change)=>{if(change.status==='complete')chrome.storage.session.get('dispatch').then(v=>{if(v.dispatch?.tabId===tabId)void run();});});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(sender.id!==chrome.runtime.id||sender.tab)return;
 if(message?.action==='pair'){
  const port=Number(message.port);if(!Number.isInteger(port)||port<1024||port>65535){reply({error:'端口无效'});return;}
  const c={url:'http://127.0.0.1:'+port};post(c,'/pair',{code:message.code}).then(async value=>{await chrome.storage.local.set({connection:{...c,token:value.token}});reply({ok:true});void run();}).catch(e=>reply({error:e.message}));return true;
 }
 if(message?.action==='wake'){void run();reply({ok:true});}
});
