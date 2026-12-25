const viewText=(window.localizeShareShell??(()=>zh=>zh))({
  "M 空间 · 共享工作空间": "Magic Space · Shared workspace",
  "正在接收空间…": "Loading space…",
  "文件在共享主机 · agent 属于你": "Files on the shared host · Your own agent",
  "共享试验版": "Sharing beta",
  "空间文件": "Space files",
  "刷新文件": "Refresh files",
  "＋ 添加文件": "＋ Add files",
  "正在读取共享方式…": "Checking permissions…",
  "打开一个文件开始": "Open a file to start",
  "一个空间，一起完成": "Work together in one space",
  "查看附带文件，或连接自己的 Codex 帮你处理。": "View the files or connect your own Codex to work on them.",
  "文件内容": "File contents",
  "共享图片预览": "Shared image preview",
  "保留原格式的文件": "Original format",
  "可下载后编辑，再替换回共享空间；也可以让自己的 agent 处理。": "Download and edit the file, then replace it here or use your own agent.",
  "保存到共享空间": "Save to shared space",
  "下载文件": "Download file",
  "替换文件": "Replace file",
  "共享交流与修改记录": "Discussion and change history",
  "交给我的 agent": "Give to my agent",
  "下载一份接入文件，交给正在使用的 agent；对话与权限确认继续留在它原来的会话。": "Download the connection file for your agent. Chat and approvals stay in its original session.",
  "参与者显示名": "Participant display name",
  "显示名（自行填写）": "Enter a display name",
  "共享交流": "Discussion",
  "发布问题、反馈或修改说明…": "Post a question, feedback or change summary…",
  "发送到交流区": "Post",
  "这里保存主动发布的交流与修改结果。消息不会自动唤醒另一端的 agent；它接入后可读取并回复。": "Only posted messages and changes appear here. Messages won’t wake the other agent. It can read and reply when connected.",
  "我的 Session": "My session",
  "待连接": "Not connected",
  "用你自己的 agent": "Use your own agent",
  "为这个 M 空间建立独立 Codex 会话。模型使用你的登录，聊天记录保存在你的电脑。": "Create a separate Codex session for this Magic Space. It uses your account and saves chats on your computer.",
  "连接我的 Codex": "Connect my Codex",
  "电脑需安装 Node.js 22.22+ 和 Codex CLI，并完成自己的登录。": "Install Node.js 22.22+ and Codex CLI on your computer, then sign in.",
  "下载 M 空间连接器": "Download Magic Space connector",
  "在下载目录执行：": "Run in your downloads folder",
  "粘贴本页分享链接。连接器会给出一个本地页面地址，在该页面开始会话。": "Paste this page’s share link. The connector will give you a local URL where you can start a session.",
  "首次连接需启动本地连接器。只打开网页还不能直接启动你电脑上的 Codex。": "Start the local connector first. This page alone can’t launch Codex on your computer.",
  "会话记录保存在本机 · 文件完成后同步到共享空间": "Sessions stay local · Finished files sync to the shared space",
  "给我的 Codex 发消息": "Message my Codex",
  "让 Codex 处理这个空间的文件…": "Ask Codex to work on files in this space…",
  "发送": "Send",
  "停止": "Stop",
  "同步文件": "Sync files",
  "M 空间只携带文件。你的模型授权与个人会话留在你这里。": "Magic Space shares files only. Model credentials and personal sessions stay with you."
});
const $=id=>document.getElementById(id),local=new URLSearchParams(location.search).has('local');
const id=new URLSearchParams(location.search).get('space'),key=new URLSearchParams(location.hash.slice(1)).get('key');
const headers={Authorization:'Bearer '+(key??''),...local?{}:{'X-Mspace-Token':key??''}};
let manifest,selected,loadedBytes,blobUrl,dirty=false,busy=false,fileBusy=false,word,attempt,uncertain=false,refreshing=false,commentAttempt;
let activityCursor=0;const activities=new Map();
const error=message=>{$('error').hidden=!message;$('error').textContent=message??'';};
async function request(path='',options={}){
 const response=await fetch(local?'/remote'+path:`./api/${id}${path}`,{...options,headers:{...headers,...options.headers},credentials:'omit'});
 if(!response.ok){const result=await response.json().catch(()=>({}));throw Object.assign(Error(result.error??`连接失败 ${response.status}`),{status:response.status});}return response;
}
async function action(fn){try{error('');await fn();}catch(e){error(e.message);}}
function lockFiles(locked){fileBusy=locked;document.querySelectorAll('#files button,#save,#refresh,#upload,#replace').forEach(element=>{element.disabled=locked;});$('editor').readOnly=locked||manifest?.permission!=='edit';word?.state(locked||uncertain||manifest?.permission!=='edit');if(word)$('save').disabled=locked||!word.ready||!dirty||manifest?.permission!=='edit';}
async function fileAction(fn){if(fileBusy)return;lockFiles(true);try{await action(fn);}finally{lockFiles(false);}}
async function refresh(reloadSelected=true){
 if(refreshing)return;refreshing=true;try{
 manifest=await(await request()).json();$('title').textContent=manifest.title;
 $('subtitle').textContent=`${manifest.permission==='edit'?viewText('可编辑',"Editable"):viewText('只读',"Read only")} · ${viewText('','Expires ')}${new Date(manifest.expiresAt).toLocaleDateString(document.documentElement.lang)}${viewText(' 到期','')}`;
 $('file-count').textContent=`${manifest.files.length}${viewText(' 个文件 · 主机存储',' files · Host storage')}`;$('files').replaceChildren();
 for(const file of manifest.files){const button=document.createElement('button');button.textContent=file.name;button.disabled=fileBusy;button.setAttribute('aria-current',String(selected?.id===file.id));const small=document.createElement('small');small.textContent=`${(file.size/1024).toFixed(1)} KB · v${file.revision}`;button.append(small);button.onclick=()=>void fileAction(()=>openFile(file));$('files').append(button);}
 $('upload').parentElement.hidden=manifest.permission!=='edit';
 if($('sharing-note'))$('sharing-note').textContent=manifest.files.some(file=>file.mode==='live')?viewText('Word 已连接主机 M 空间原文档，保存会更新同一份文件。',"Word is connected to the original document in Magic Space. Saving updates that file."):viewText('这里是共享副本，后续修改保存在这个空间。',"This is a shared copy. Edits are saved here.");
 if(!local&&$('shared-interaction')){$('shared-interaction').hidden=false;$('comment-send').disabled=!selected||manifest.permission!=='edit';await refreshActivity();}
 const latest=selected&&manifest.files.find(file=>file.id===selected.id);
 if(reloadSelected&&latest&&(latest.revision!==selected.revision||latest.sha256!==selected.sha256)){
  if(dirty)$('notice').textContent=viewText('主机文件已有新版本，当前未保存修改已保留；保存时会检查冲突。',"A newer version is available. Your unsaved edits are preserved. Saving will check for conflicts.");else await openFile(latest);
 }
 }finally{refreshing=false;}
}
function clearPreview(){if(blobUrl)URL.revokeObjectURL(blobUrl);word?.dispose();word=undefined;attempt=undefined;uncertain=false;for(const name of ['empty','editor','image','binary','word-host'])if($(name))$(name).hidden=true;}
const isText=name=>/\.(?:txt|md|c|h|cpp|hpp|py|[cm]?[jt]sx?|json|ya?ml|toml|csv|tsv|xml|html?|css|scss|sh|tex|bib|rs|go|java|swift|sql|log)$/i.test(name);
async function openFile(file){
 if(dirty&&!confirm(viewText('当前修改尚未保存。放弃修改并打开另一个文件？',"Discard unsaved changes and open another file?")))return;
 const bytes=await(await request('/files/'+file.id)).arrayBuffer();
 const sum=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');if(sum!==file.sha256){await refresh();throw Error(viewText('文件刚有更新，请重新打开。',"File updated. Reopen it."));}
 selected={...file};loadedBytes=bytes;dirty=false;clearPreview();$('filename').textContent=file.name;$('revision').textContent='v'+file.revision;$('dirty').textContent='';$('document-actions').hidden=false;
 const edit=manifest.permission==='edit';$('save').hidden=true;$('replace').parentElement.hidden=!edit;
 if(!local&&/\.docx$/i.test(file.name)&&$('word-host')){
  const {WordView}=await import('./word.js');$('word-host').hidden=false;$('save').hidden=!edit;$('save').disabled=true;
  word=new WordView($('word-host'),bytes,file.name,!edit,{ready:()=>lockFiles(fileBusy),change:()=>{dirty=true;attempt=undefined;$('dirty').textContent=viewText('未保存',"Unsaved");lockFiles(fileBusy);},save:()=>void fileAction(saveWord),error:message=>error(message)});
 }else if(isText(file.name)&&bytes.byteLength<=2*1024*1024){
  try{$('editor').value=new TextDecoder('utf-8',{fatal:true}).decode(bytes);$('editor').hidden=false;$('editor').readOnly=!edit;$('save').hidden=!edit;}
  catch{$('binary').hidden=false;}
 }else if(/\.(?:png|jpe?g|gif|webp)$/i.test(file.name)){blobUrl=URL.createObjectURL(new Blob([bytes]));$('image').src=blobUrl;$('image').hidden=false;}
 else{$('binary').hidden=false;$('binary-note').textContent=/\.docx?$/i.test(file.name)?viewText('Word 原文件已附带。试验版支持下载、替换和通过自己的 Codex 处理，尚未提供在线排版编辑。',"Download or replace the original Word file, or edit it with your own Codex. Online layout editing is unavailable in this beta."):viewText('可下载后编辑，再替换回共享空间；也可以让自己的 agent 处理。',"Download and edit the file, then replace it here or use your own agent.");}
 await refresh(false);
}
async function save(bytes,requestId,revision=selected?.revision){
 if(!selected)return;const updated=await(await request(`/files/${selected.id}?revision=${revision}${requestId?'&requestId='+requestId:''}`,{method:'PUT',body:bytes})).json();
 selected=updated;loadedBytes=bytes instanceof ArrayBuffer?bytes:await new Blob([bytes]).arrayBuffer();dirty=false;$('dirty').textContent=updated.mode==='live'?viewText('已保存到主机原文档',"Saved to the original document"):viewText('已保存',"Saved");$('revision').textContent='v'+updated.revision;
 try{await refresh(false);}catch(e){error(viewText('文件已保存，暂时无法刷新文件与交流记录：',"File saved. Couldn’t refresh files and discussions:")+e.message);}
}
async function saveWord(){
 if(!word||!word.ready||!dirty||manifest.permission!=='edit')return;
 try{attempt??={requestId:crypto.randomUUID(),revision:selected.revision,bytes:await word.bytes()};await save(attempt.bytes,attempt.requestId,attempt.revision);attempt=undefined;uncertain=false;word.saved();}
 catch(e){if(!e.status||e.status>=500){uncertain=true;$('dirty').textContent=viewText('保存结果待核对，请再次保存核对同一次请求',"Save again to check the original request");}else{attempt=undefined;uncertain=false;}throw e;}
}
$('editor').oninput=()=>{dirty=true;$('dirty').textContent=viewText('未保存',"Unsaved");};
$('save').onclick=()=>void fileAction(()=>word?saveWord():save(new TextEncoder().encode($('editor').value)));
$('refresh').onclick=()=>void fileAction(refresh);
$('download').onclick=()=>void fileAction(async()=>{if(!selected||!loadedBytes)return;const bytes=word&&dirty?await word.bytes():dirty?new TextEncoder().encode($('editor').value):loadedBytes;downloadBlob(new Blob([bytes]),selected.name.split('/').at(-1));});
$('replace').onchange=event=>{const file=event.target.files[0];event.target.value='';if(file)void fileAction(async()=>{await save(await file.arrayBuffer());await openFile(selected);});};
$('upload').onchange=event=>{const file=event.target.files[0];event.target.value='';if(file)void fileAction(async()=>{await request('/files?name='+encodeURIComponent(file.name.normalize('NFC')),{method:'POST',body:file});await refresh();});};
$('connect-button').onclick=()=>{$('instructions').hidden=false;$('connect-button').hidden=true;};
function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function refreshActivity(){
 if(local||!$('activity'))return;const events=await(await request('/events?after='+activityCursor)).json(),list=$('activity'),nearEnd=list.scrollHeight-list.scrollTop-list.clientHeight<90;
 for(const event of events.items)activities.set(event.requestId,event);activityCursor=events.nextAfter;list.replaceChildren();
 const visible=[...activities.values()].sort((a,b)=>a.sequence-b.sequence).slice(-200);for(const event of visible){const article=document.createElement('article'),label=document.createElement('strong'),body=document.createElement('p');label.textContent=`${event.actor} · ${event.kind==='edit'?event.status==='saved'?viewText('已保存',"Saved"):event.status==='pending'?viewText('保存中',"Saving"):event.status==='conflict'?viewText('保存冲突',"Save conflict"):event.status==='uncertain'?viewText('保存待核对',"Check save status"):viewText('保存失败',"Save failed"):viewText('交流',"Discussion")}`;body.textContent=event.text+(event.error?'\n'+event.error:'');article.append(label,body);list.append(article);}if(nearEnd)list.scrollTop=list.scrollHeight;
}
if($('comment-form'))$('comment-form').onsubmit=event=>{event.preventDefault();if(!selected)return;const text=$('comment').value.trim();if(!text)return;$('comment-send').disabled=true;void action(async()=>{if(!commentAttempt||commentAttempt.text!==text||commentAttempt.fileId!==selected.id)commentAttempt={requestId:crypto.randomUUID(),fileId:selected.id,actor:$('actor').value.trim()||viewText('网页参与者',"Web participant"),text};await request('/events',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(commentAttempt)});commentAttempt=undefined;$('comment').value='';await refreshActivity();}).finally(()=>{$('comment-send').disabled=manifest.permission!=='edit';});};
if($('agent-access'))$('agent-access').onclick=()=>void action(async()=>{const response=await fetch('./access.txt',{credentials:'omit'});if(!response.ok)throw Error(viewText('接入说明暂不可用。',"Connection instructions unavailable."));const connection={format:'mspace-remote/1',workspace_url:location.origin+location.pathname+'?space='+id+'#key='+key,space_id:id,api_base:new URL('./api/'+id,location.href).href,request_headers:{'X-Mspace-Token':key,Origin:location.origin},expires_at:new Date(manifest.expiresAt).toISOString()};downloadBlob(new Blob([(await response.text()).replace('{{MSPACE_CONNECTION_JSON}}',JSON.stringify(connection,null,2))],{type:'text/plain;charset=utf-8'}),'M空间远程接入说明.txt');});
async function localCall(path,body){const response=await fetch('/local/'+path,{method:body===undefined?'GET':'POST',headers:{...headers,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});const result=await response.json();if(!response.ok)throw Error(result.error??viewText('本地连接器不可用',"Local connector unavailable"));return result;}
function showState(state){
 $('status').textContent=state.status;$('connect').hidden=true;$('session').hidden=false;
 busy=state.busy;$('send').disabled=busy;$('stop').hidden=!state.canStop;$('sync').disabled=busy;
 const messages=$('messages'),nearEnd=messages.scrollHeight-messages.scrollTop-messages.clientHeight<80;
 messages.replaceChildren();for(const message of state.messages){const article=document.createElement('article');article.dataset.role=message.role;const label=document.createElement('strong');label.textContent=message.role==='user'?viewText('你',"You"):message.role==='assistant'?viewText('我的 Codex',"My Codex"):viewText('连接器',"Connector");article.append(label,document.createTextNode(message.text));messages.append(article);}if(nearEnd)messages.scrollTop=messages.scrollHeight;
 $('approvals').replaceChildren();for(const approval of state.approvals){const box=document.createElement('div');box.textContent=approval.summary;for(const [title,decision]of[[viewText('允许这次',"Allow once"),'accept'],[viewText('拒绝',"Deny"),'decline']]){const button=document.createElement('button');button.textContent=title;button.onclick=()=>void action(()=>localCall('approval',{id:approval.id,decision}));box.append(button);}$('approvals').append(box);}
 if(state.syncError)error(state.syncError);
}
$('composer').onsubmit=event=>{event.preventDefault();const text=$('prompt').value.trim();if(!text||busy)return;$('send').disabled=true;void action(async()=>{const result=await localCall('turn',{text});if(result.started)$('prompt').value='';}).finally(()=>{$('send').disabled=busy;});};
$('stop').onclick=()=>void action(()=>localCall('stop',{}));
$('sync').onclick=()=>void action(async()=>{await localCall('sync',{});await refresh();$('notice').textContent=viewText('文件已同步',"Files synced");});
if(local){
 if($('agent-access'))$('agent-access').hidden=true;
 void action(async()=>{showState(await localCall('state'));await refresh();const response=await fetch('/local/events',{headers});if(!response.ok)throw Error(viewText('本地会话连接失败',"Local session failed to connect"));const reader=response.body.getReader(),decoder=new TextDecoder();let pending='';while(true){const {value,done}=await reader.read();if(done)break;pending+=decoder.decode(value,{stream:true});let n;while((n=pending.indexOf('\n'))>=0){const line=pending.slice(0,n);pending=pending.slice(n+1);if(line.trim())showState(JSON.parse(line));}}throw Error(viewText('连接器已断开，请重新启动并刷新。',"Connector disconnected. Restart it and refresh."));});
}else if(!/^[a-f0-9-]{36}$/i.test(id??'')||!(/^[a-f0-9]{64}$/).test(key??'')){error(viewText('缺少有效分享链接。请打开完整接收链接。',"Open the full share link to continue."));$('title').textContent=viewText('M 空间',"Magic Space");}
else void action(refresh);
setInterval(()=>{if(!document.hidden&&!busy&&!fileBusy&&manifest&&(!local||!dirty))void action(refresh);},local?15000:3000);
window.addEventListener('beforeunload',event=>{if(dirty){event.preventDefault();event.returnValue='';}});
