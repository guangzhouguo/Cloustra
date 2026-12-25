// Run once on the static shell before any user or device data is inserted.
function localizeShell(labels){
 let language;
 try{language=localStorage.getItem('cloustra:language');}catch{}
 const english=language==='en'||(!language&&navigator.language?.startsWith('en'));
 if(english){
  document.documentElement.lang='en';
  const text=(raw)=>Object.hasOwn(labels,raw.trim())?raw.replace(raw.trim(),()=>labels[raw.trim()]):raw;
  document.title=text(document.title);
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let node=walker.nextNode();node;node=walker.nextNode())if(node.nodeValue)node.nodeValue=text(node.nodeValue);
  for(const el of document.querySelectorAll('[title],[aria-label],[placeholder],[alt]')){
   for(const key of ['title','aria-label','placeholder','alt']){
    const raw=el.getAttribute(key);
    if(raw)el.setAttribute(key,text(raw));
   }
  }
 }
 return (zh,en)=>english?en:zh;
}
const viewText=localizeShell({
  "云舱同步助手": "Cloustra Sync",
  "备份与同步": "Backup and sync",
  "将明确选择的资料保存到自己的主机。": "Save selected content on your host.",
  "连接主机": "Connect to host",
  "HTTPS 电脑入口": "Computer URL (HTTPS)",
  "打开主机并登录": "Open host and sign in",
  "确认连接": "Confirm connection",
  "尚未连接。使用现有帐号或设备配对。": "Disconnected. Use your account or device pairing.",
  "添加来源": "Add source",
  "名称": "Name",
  "方式": "Mode",
  "单向备份：此电脑 → 主机": "One-way backup · This computer → Host",
  "双向同步：此电脑 ↔ 主机": "Two-way sync · This computer ↔ Host",
  "目标文件夹": "Destination folder",
  "新建独立目标文件夹": "Create a separate folder",
  "文件库根目录": "File library root",
  "返回根目录": "Back to root",
  "展开所选目录": "Expand selected folder",
  "读取更多": "Load more",
  "来源删除后，主机仍保留备份。": "The host keeps a backup when files are deleted at the source.",
  "选择本机目录并启用": "Choose a local folder and enable",
  "此电脑的任务": "Tasks on this computer",
  "托盘图标提供暂停和退出操作。关闭本窗口后继续同步；不配置开机启动。": "Pause or quit from the tray. Sync continues when you close this window. Automatic startup is off."
});
const $=id=>document.getElementById(id),api=window.cloustraSync;
let busy=false;
let parentId,nextOffset=null;
async function folders(append=false){const result=await perform('folders',{parentId,offset:append?nextOffset:0});if(!result)return;if(!append)$('folder').replaceChildren(new Option(viewText('新建独立目标文件夹',"Create a separate folder"),''));for(const item of result.items)$('folder').append(new Option(item.name,item.id));nextOffset=result.nextOffset;$('more-folders').disabled=nextOffset==null;$('folder-location').textContent=result.breadcrumbs.map(item=>item.name).join(' / ')||viewText('文件库根目录',"File library root");}
const node=(tag,text)=>{const element=document.createElement(tag);element.textContent=text;return element;};
async function perform(action,input){if(busy)return;busy=true;$('error').textContent='';try{return await api.invoke(action,input);}catch(error){$('error').textContent=error.message;throw error;}finally{busy=false;}}
$('login').onclick=()=>void perform('login',{home:$('home').value}).catch(()=>{});
$('connect').onclick=()=>void perform('connect').then(async result=>{if(!result)return;$('connection').textContent=viewText('已连接 ',"Connected ")+result.home;$('create-button').disabled=false;parentId=undefined;await folders();}).catch(()=>{});
$('root-folders').onclick=()=>{parentId=undefined;void folders().catch(()=>{});};
$('open-folder').onclick=()=>{if(!$('folder').value)return;parentId=$('folder').value;void folders().catch(()=>{});};
$('more-folders').onclick=()=>void folders(true).catch(()=>{});
$('mode').onchange=()=>{$('folder').disabled=$('mode').value==='backup';$('explain').textContent=$('mode').value==='backup'?viewText('来源删除后，主机仍保留备份。',"The host keeps a backup when files are deleted at the source."):viewText('双方修改和删除都会同步，冲突分别保留。本地删除先移入来源目录内的 .cloustra-sync/recycle。',"Changes and deletions sync both ways. Conflicting copies are kept separately. Local deletions go to .cloustra-sync/recycle in the source folder first.");};$('mode').onchange();
$('create').onsubmit=event=>{event.preventDefault();void perform('create',{requestId:crypto.randomUUID(),name:$('name').value,mode:$('mode').value,rootId:$('mode').value==='two-way'?$('folder').value:undefined}).then(()=>api.invoke('state')).catch(()=>{});};
function render(value){
 const elements=value.tasks.map(task=>{const article=document.createElement('article');article.append(node('h3',task.name),node('small',(task.mode==='backup'?viewText('单向备份',"One-way backup"):viewText('双向同步',"Two-way sync"))+' · '+({idle:viewText('等待变化',"Waiting for changes"),running:viewText('正在同步',"Syncing"),paused:viewText('已暂停',"Paused"),error:viewText('需要处理',"Action needed")}[task.state]??task.state)),node('p',task.sourcePath+' → '+task.targetName));if(task.error)article.append(node('p',task.error));if(task.lastSyncAt)article.append(node('small',viewText('上次完成：',"Last completed: ")+new Date(task.lastSyncAt).toLocaleString()));
  const actions=document.createElement('div');actions.className='actions';const button=(label,fn)=>{const b=node('button',label);b.onclick=()=>void fn().then(()=>api.invoke('state')).catch(()=>{});return b;};
  actions.append(button(task.paused?viewText('恢复',"Resume"):viewText('暂停',"Pause"),()=>perform('update',{id:task.id,body:{requestId:crypto.randomUUID(),paused:!task.paused}})),button(viewText('立即核对',"Check now"),()=>perform('update',{id:task.id,body:{requestId:crypto.randomUUID(),runNow:true}})),button(viewText('重新授权',"Authorize again"),()=>perform('reauthorize',{id:task.id,requestId:crypto.randomUUID()})));article.append(actions);return article;});
 $('tasks').replaceChildren(...(elements.length?elements:[node('p',viewText('尚未配置来源。',"No sources configured."))]));
}
api.onState(render);void api.invoke('state').then(render).catch(error=>{$('error').textContent=error.message;});
