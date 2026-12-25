import {standaloneLanguage} from '../shared/standalone-language.js';
// Standalone script under the page nonce. All device and user strings are inserted as text.
export const phoneDeskClient=String.raw`
'use strict';
${standaloneLanguage}
for(const button of document.querySelectorAll('#examples button'))button.dataset.command=button.textContent;
const viewText=localizeShell({
  "手机应用": "Phone apps",
  "应用授权": "App permissions",
  "任务记录": "Task history",
  "手机对话 · 云舱": "Phone chat · Cloustra",
  "云舱": "Cloustra",
  "›　设备　›": "› Devices ›",
  "手机对话": "Phone chat",
  "正在连接…": "Connecting…",
  "新任务": "New task",
  "最近任务": "Recent tasks",
  "暂停接收任务": "Pause incoming tasks",
  "执行步骤": "Steps",
  "与手机的对话": "Chat with this phone",
  "想让这部手机做什么？": "What would you like this phone to do?",
  "查手机电量": "Check battery level",
  "让手机振动": "Vibrate phone",
  "查看备份状态": "Check backup status",
  "查看应用列表": "List apps",
  "查明天的高铁": "Check tomorrow’s trains",
  "汇总快递": "Summarize deliveries",
  "手机指令": "Phone command",
  "告诉这部手机要做什么…": "Tell this phone what to do…",
  "选择应用": "Choose app",
  "自动选择应用": "Select automatically",
  "发送": "Send",
  "搜索应用": "Search apps",
  "搜索名称或包名": "Search by name or package",
  "刷新列表": "Refresh list"
});

const el=id=>document.getElementById(id),form=document.querySelector('form'),input=form.querySelector('textarea'),send=form.querySelector('button');
const tabs=Array.from(document.querySelectorAll('nav button')),scope=el('scope'),filter=document.querySelector('#tools input');
const states={planning:viewText('正在理解指令…',"Reading your request…"),waiting:viewText('等待手机执行…',"Waiting for the phone…"),delivered:viewText('手机已接收，等待执行结果…',"Request received. Waiting for results…")};
const labels={planning:viewText('处理中',"Processing"),waiting:viewText('排队中',"Queued"),delivered:viewText('执行中',"Running"),done:viewText('已完成',"Completed"),failed:viewText('未完成',"Incomplete")};
const options={none:viewText('仅应用信息',"App info only"),open:viewText('允许打开与确认点屏',"Allow opening and confirmed taps"),summary:viewText('允许通知统计',"Allow notification counts"),both:viewText('打开、点屏和通知统计',"Open, tap and count notifications")};
let view='chat',current=null,ready=false,phone={},desk={apps:[]},items=[],csrf='',timer,serial=0;
let writing=false,uncertain=null,pending=false,connectionError='',signature='';
function node(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
function button(label,fn){const b=node('button',label);b.type='button';b.onclick=fn;return b;}
function display(t){return t.source?t.source+' · '+t.message:t.message;}
function appTitle(a){return a.name+' · '+a.id;}
function date(time){return new Date(time).toLocaleString(document.documentElement.lang,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});}
function blocked(){return !csrf||!ready||pending||phone.paused||desk.held||writing;}
function update(){
 send.disabled=blocked()||!!scope.selectedOptions[0]?.disabled||!input.value.trim();
 el('hold').disabled=writing||!csrf||!!phone.paused;
 el('hold').textContent=desk.held?viewText('继续接收',"Resume incoming tasks"):viewText('暂停接收任务',"Pause incoming tasks");
 el('info').textContent=connectionError||(phone.paused?viewText('手机端已暂停，请在手机上恢复接收任务。',"Paused on the phone. Resume incoming tasks on your phone."):desk.held?viewText('电脑已暂停向这部手机发送任务。',"This computer has paused tasks for this phone."):!phone.online&&ready?viewText('手机离线。应用列表为上次同步结果，应用指令最多等待 3 分钟。',"Phone offline. Showing the last app list. App commands wait up to 3 minutes."):'');
 document.querySelectorAll('#examples button').forEach(b=>{b.disabled=blocked();if(b.hasAttribute('data-apps'))b.hidden=!desk.shared;});
 document.querySelectorAll('[data-run]').forEach(b=>b.disabled=blocked());
 document.querySelectorAll('[data-permission]').forEach(s=>s.disabled=writing||!csrf);
 el('refresh').disabled=writing||!csrf||!!desk.refresh;
 el('refresh').textContent=desk.refresh?viewText('等待手机同步',"Waiting for the phone to sync"):viewText('刷新列表',"Refresh list");
}
function navigate(dest){
 view=dest;
 for(const b of tabs)if(b.dataset.view===dest)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
 el('chat').hidden=dest!=='chat';
 el('records').hidden=dest!=='records';
 el('directory').hidden=dest!=='apps'&&dest!=='access';
 el('error').textContent='';
 render();
}
function selectTask(id){
 current=id;el('steps').setAttribute('aria-expanded','false');navigate('chat');
 el('history').scrollTop=0;
}
function showDirectory(){
 const permissions=view==='access';
 el('tools').hidden=!desk.shared;
 el('intro').textContent=!desk.shared?
 viewText('请在安卓工作台 0.16.19 或更高版本中，进入「我 → 账号与设备 → 加入或管理这部手机」，打开「共享可启动的应用列表」。',"In Android Workspace 0.16.19 or later, go to Me → Account and devices → Add or manage this phone and enable app list sharing."):
 permissions?viewText('每个应用单独授权。打开应用需要在手机确认，点屏还需手动核对目标。',"Grant access for each app separately. Confirm opening an app on the phone and verify the target before tapping.")+(desk.summaries?viewText('通知只返回计数与物流分类。',"Only counts and delivery categories are returned."):viewText('如需通知统计，请先在手机允许统计并开启通知读取权限。',"Enable notification summaries and grant notification access on the phone.")):
 viewText('这部手机共享了 ',"This phone shares ")+desk.apps.length+viewText(' 个可启动应用 · 更新于 '," apps · Updated ")+date(desk.updated)+viewText('。安装或卸载后可刷新列表。',". Refresh after installing or removing apps.");
 const q=filter.value.trim().toLowerCase(),list=el('list');list.replaceChildren();
 for(const a of desk.apps){
  if(!appTitle(a).toLowerCase().includes(q))continue;
  const row=node('div','');row.className='row';
  const info=node('div','');info.append(node('b',a.name),node('small',a.id+' · '+a.version));row.append(info);
  if(permissions){
   const select=node('select','');select.setAttribute('aria-label',appTitle(a)+viewText(' 授权'," Permissions"));select.dataset.permission=a.id;
   for(const [key,title] of Object.entries(options))if(desk.summaries||key==='none'||key==='open')select.add(new Option(title+((a.id==='com.MobileTicket'&&desk.rail&&['summary','both'].includes(key))?viewText('与车次'," and train details"):''),key));
   select.value=a.access;
   const revision=desk.revision;
   select.onchange=()=>configure({type:'access',id:a.id,revision,access:select.value});
   row.append(select);
  }else{
   function run(label,message){
    const b=button(label,()=>submit(message,a.id,false));b.dataset.run='1';row.append(b);
   }
   run(viewText('查版本',"Check version"),'查版本');
   if(['open','both'].includes(a.access)){
    run(viewText('打开',"Open"),'打开');
    row.append(button(viewText('点屏',"Tap"),()=>{
     if(input.value.trim()){el('error').textContent=viewText('对话中还有未发送的内容，请先处理草稿。',"Finish or clear your draft first.");return;}
     scope.value=a.id;input.value=viewText('点击 ','Tap ');navigate('chat');
     el('info').textContent=viewText('在“点击”后输入要查找的完整按钮文字，然后发送。',"Enter the exact button text after the command and send it.");
    }));
   }
   if(a.id==='com.MobileTicket'&&desk.rail&&['summary','both'].includes(a.access))run(viewText('查车次',"Check trains"),'提取车次');
   if(['summary','both'].includes(a.access))run(viewText('通知统计',"Notification counts"),'查通知');
   row.append(button(viewText('授权',"Permissions"),()=>{filter.value=a.id;navigate('access');}));
  }
  list.append(row);
 }
 if(desk.shared&&!list.childElementCount)list.append(node('p',viewText('没有匹配的应用。',"No matching apps.")));
}
function trainCard(t,result,actions){
 const event=t.event;
 const when=(ms)=>new Date(ms).toLocaleString(document.documentElement.lang,{timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
 result.append(node('p',viewText('铁路 12306 · 可见通知　',"Railway 12306 · Visible notifications　")+when(event.departure)+viewText(' 出发（北京时间）'," Departure (Beijing time)")));
 const route=node('div','');route.className='route';
 route.append(node('b',event.origin),node('strong',event.train),node('b',event.destination));result.append(route);
 if(items.some(x=>x.originTask===t.id&&x.state==='done')){
  result.append(node('p',viewText('已请求预填日历，请在手机上核对保存结果。',"Calendar draft requested. Check that it’s saved on your phone.")));return;
 }
 if(!desk.shared||!desk.rail){result.append(node('p',viewText('请在手机端允许车次提取。',"Allow train detail extraction on your phone.")));return;}
 const apps=desk.apps.filter(a=>a.calendar&&['open','both'].includes(a.access));
 if(!apps.length){
  result.append(node('p',desk.apps.some(a=>a.calendar)?viewText('请先在应用授权中允许打开手机日历。',"Allow the calendar to open under App permissions first."):viewText('手机未提供可创建日程的日历应用。',"No calendar app is available to create an event.")));
  return;
 }
 const calendars=node('select',''),lead=node('select',''),preview=node('p','');
 calendars.setAttribute('aria-label',viewText('日历应用',"Calendar app"));lead.setAttribute('aria-label',viewText('提前时间',"Lead time"));
 for(const app of apps)calendars.add(new Option(appTitle(app),app.id));
 for(const minutes of [15,30,60,120])lead.add(new Option(viewText('提前 ',"Start ")+minutes+viewText(' 分钟'," minutes before"),String(minutes)));
 lead.value='60';
 const confirm=button(viewText('确认预填日历',"Confirm calendar draft"),()=>{
  const minutes=Number(lead.value);
  submit(viewText('预填 ',"Prepare ")+event.train+viewText(' 日历草稿，提前 '," calendar draft starting ")+minutes+viewText(' 分钟开始。'," minutes early."),calendars.value,false,{source:t.id,lead:minutes});
 });
 confirm.dataset.run='1';
 lead.onchange=()=>{preview.textContent=viewText('日程从 ',"The event starts at ")+when(event.departure-Number(lead.value)*60000)+viewText(' 开始，至发车时结束。请在手机日历确认提醒并保存。'," and ends at departure. Check the reminder and save on your phone.");};
 lead.onchange();result.append(preview);
 actions.append(calendars,lead,confirm);
}
function render(){
 const t=items.find(i=>i.id===current);
 const chat=view==='chat',detail=chat&&!!t;
 const ask=detail&&t.state==='delivered'&&['app_tap','app_open','app_calendar'].includes(t.action);
 el('heading').textContent=detail?display(t).slice(0,42):chat?viewText('新任务',"New task"):tabs.find(b=>b.dataset.view===view).textContent;
 el('steps').hidden=!detail;
 el('flow').hidden=!detail||el('steps').getAttribute('aria-expanded')!=='true';
 el('badge').textContent=detail?(ask?viewText('待手机确认',"Awaiting phone confirmation"):t.state==='done'&&t.action==='app_calendar'?viewText('已交给日历',"Sent to calendar"):labels[t.state]):'';
 el('badge').className=detail&&t.state==='done'?'ok':'';
 el('prompts').hidden=!chat||!!t||!ready;
 document.querySelector('article').hidden=!detail;
 el('shortcuts').replaceChildren();
 for(const item of items.slice(-5).reverse()){
  const b=button(display(item),()=>selectTask(item.id));b.setAttribute('aria-current',String(item===t&&chat));el('shortcuts').append(b);
 }
 if(view==='records'){
  const list=el('records');list.replaceChildren();
  if(!items.length)list.append(node('p',viewText('暂无任务。',"No tasks yet.")));
  for(const item of items.slice().reverse()){
   const b=button('',()=>selectTask(item.id));
   b.append(node('b',display(item)),node('small',date(item.created)+' · '+labels[item.state]),node('span',item.reply||states[item.state]));list.append(b);
  }
 }else if(!chat)showDirectory();
 if(detail){
  const reply=ask?viewText('请在手机点开「云舱手机设备」通知，或进入「加入或管理这部手机」核对请求。',"Open the Cloustra device notification or go to Add or manage this phone to review the request.")+(t.action==='app_tap'?viewText('找到唯一按钮后，请在目标应用里确认点一次。',"When there’s one matching button, confirm a single tap in the app."):''):states[t.state]||t.reply;
  const flow=[date(t.created)+viewText('　已提交给 ',"　Sent to ")+phone.name];
  if(t.source)flow.push(viewText('目标应用　',"Target app　")+t.source);
  if(t.state==='delivered')flow.push(viewText('手机已接收',"Received by phone"));
  if(t.state==='done')flow.push(t.action==='app_list'?viewText('已查询共享列表',"Shared list checked"):t.action?viewText('手机已返回执行结果',"The phone returned a result"):viewText('已回复，未执行手机操作',"Replied without taking action on the phone"));
  else flow.push(({failed:viewText('未完成，请核对下方说明。',"Couldn’t finish. See details below."),planning:viewText('正在解析请求',"Reading request"),waiting:viewText('已进入设备队列',"Queued on device"),delivered:ask?viewText('等待本机确认',"Awaiting confirmation"):viewText('等待设备回执',"Waiting for device")})[t.state]);
  el('flow').textContent=flow.join('\n');
  el('user').textContent=t.message;
  el('reply').textContent=reply;
  const result=el('result'),actions=el('actions');result.replaceChildren();actions.replaceChildren();
  if(t.event)trainCard(t,result,actions);
  else if(t.action==='app_summary'&&t.state==='done'){
   el('reply').textContent=viewText('手机返回的通知统计',"Notification counts from phone");
   for(const line of t.reply.split('\n'))result.append(node('p',line));
  }else if(t.source){result.append(node('p',t.source));}
  if(t.action==='app_list')actions.append(button(viewText('手机应用',"Phone apps"),()=>navigate('apps')));
  if(t.source)actions.append(button(viewText('应用授权',"App permissions"),()=>navigate('access')));
 }
 update();
}
function clear(){
 ready=false;csrf='';desk={apps:[]};phone={};items=[];current=null;signature='';uncertain=null;
 scope.replaceChildren(new Option(viewText('自动选择应用',"Select automatically"),''));filter.value='';input.value='';
 for(const id of ['list','shortcuts','records','user','reply','result','actions','flow','intro'])el(id)?.replaceChildren();
 el('name').textContent=viewText('手机对话',"Phone chat");document.title=viewText('手机对话 · 云舱',"Phone chat · Cloustra");el('presence').textContent=viewText('未连接',"Disconnected");
 navigate('chat');
}
async function read(){
 const v=++serial;clearTimeout(timer);
 try{
  const url='chat'+(desk.revision?'?known='+encodeURIComponent(desk.revision):'');
  const res=await fetch(url,{credentials:'same-origin',cache:'no-store'});
  if(v!==serial)return;
  if([401,403,404].includes(res.status)||res.redirected){clear();throw Error(viewText('请重新登录并检查设备授权。',"Sign in again and check device access."));}
  const data=await res.json();
  if(v!==serial)return;
  if(!res.ok||!data.phone||!data.csrfToken)throw Error(viewText('暂时无法读取手机状态。',"Can’t read phone status right now."));
  connectionError='';csrf=data.csrfToken;phone=data.phone;
  el('name').textContent=phone.name;document.title=phone.name+viewText(' · 手机对话'," · Phone chat");
  el('presence').textContent=phone.paused?viewText('已暂停',"Paused"):phone.online?viewText('在线',"Online"):viewText('离线',"Offline");
  el('presence').className=phone.online?'online':'';
  const previous=desk.revision;
  if(data.desk)desk={...desk,...data.desk};
  if(previous!==desk.revision){
   const chosen=scope.value;
   scope.replaceChildren(new Option(viewText('自动选择应用',"Select automatically"),''));
   for(const a of desk.apps)scope.add(new Option(appTitle(a),a.id));
   if(chosen&&desk.apps.some(a=>a.id===chosen))scope.value=chosen;
   else if(chosen){
    const removed=new Option(viewText('原应用已移除，请重新选择',"App removed. Choose another app"),chosen);removed.disabled=true;scope.add(removed);scope.value=chosen;
    el('error').textContent=viewText('原应用已移除，请重新选择应用。',"App removed. Choose another app.");
   }
  }
  const old=items.at(-1)?.id;
  items=data.messages;
  const latest=items.at(-1)?.id;
  pending=items.some(t=>states[t.state]);
  if(!ready||latest!==old&&(!current||current===old))current=latest??null;
  ready=true;
  if(uncertain&&items.some(t=>t.id===uncertain.requestId))ack();
  const next=JSON.stringify([desk.revision,items]);
  if(next!==signature){signature=next;render();}else update();
 }catch(err){
  if(v===serial){connectionError=err instanceof SyntaxError?viewText('连接已失效，请重新登录。',"Connection expired. Sign in again."):err.message;csrf='';update();}
 }finally{
  if(v===serial)timer=setTimeout(read,document.hidden?12000:pending?1300:2600);
 }
}
async function post(route,data){
 const res=await fetch(route,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Butler-Token':csrf},body:JSON.stringify(data)});
 const result=await res.json();
 if(!res.ok)throw Error(result.error||viewText('操作未完成。',"Action incomplete."));
 return result;
}
async function configure(body){
 if(writing||!csrf)return;
 writing=true;el('error').textContent='';update();
 try{await post('desk',body);}
 catch(err){el('error').textContent=err.message;render();}
 finally{writing=false;await read();}
}
function ack(){
 if(uncertain.fromInput&&input.value.trim()===uncertain.message&&scope.value===(uncertain.app||''))input.value='';
 current=uncertain.requestId;uncertain=null;
}
async function submit(message,app,fromInput,draft){
 if(blocked()||!message)return;
 if(!uncertain||uncertain.message!==message||uncertain.app!==app||JSON.stringify(draft)!==JSON.stringify(uncertain.draft)){
  const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  uncertain={requestId:[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-'),message,app,fromInput,draft};
 }
 const job=uncertain;
 writing=true;el('error').textContent='';update();
 try{
  // Keep the phone protocol's command verb and leave the exact button label intact.
  const command=app&&fromInput&&document.documentElement.lang==='en'?message.replace(/^Tap +/i,'点击 '):message;
  const result=await post('chat',{requestId:job.requestId,message:command,app:app||undefined,draft});
  if(!result.accepted)throw Error(viewText('未确认发送结果，请重试。',"Send status unknown. Try again."));
  if(uncertain===job)ack();
  selectTask(job.requestId);
 }catch(err){el('error').textContent=err.message||viewText('发送结果尚未确认。',"Delivery unconfirmed.");}
 finally{writing=false;await read();}
}
tabs.forEach(b=>b.onclick=()=>{filter.value='';navigate(b.dataset.view);});
el('new').onclick=()=>{if(!input.value.trim())scope.value='';selectTask(null);};
el('steps').onclick=()=>{
 const open=el('flow').hidden;el('steps').setAttribute('aria-expanded',String(open));el('flow').hidden=!open;
};
el('hold').onclick=()=>configure({type:'hold',held:!desk.held});
el('refresh').onclick=()=>configure({type:'refresh'});
filter.oninput=()=>{showDirectory();update();};
input.oninput=update;
scope.onchange=()=>{
 update();
 input.placeholder=scope.value?viewText('输入“打开”“查通知”“查版本”或“点击 搜索”',"Choose an app action or type a command"):viewText('告诉这部手机要做什么…',"Tell this phone what to do…");
};
input.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!send.disabled)form.requestSubmit();}};
el('examples').onclick=e=>{if(e.target.tagName==='BUTTON')submit(e.target.dataset.command||e.target.textContent,'',false);};
form.onsubmit=e=>{e.preventDefault();submit(input.value.trim(),scope.value,true);};
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!writing)read();});
navigate('chat');read();
`;
