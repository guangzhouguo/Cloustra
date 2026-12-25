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
  "云舱任务桥接": "Cloustra task bridge",
  "连接云舱": "Connect to Cloustra",
  "使用你已登录的 ChatGPT 规划新任务。仅操作桥接器创建的任务标签页；不读取 Cookie、旧会话或账户令牌。": "Use your signed-in ChatGPT to plan tasks. The bridge uses only the tabs it creates and does not read cookies, previous chats or account tokens.",
  "桥接端口": "Bridge port",
  "5 分钟配对码": "5-minute pairing code",
  "连接": "Connect",
  "立即检查新任务": "Check for new tasks",
  "Chrome 和云舱需保持运行。登录、真人验证和 ChatGPT 的确认提示仍需本人处理。停止、查看结果与验收都在云舱。": "Keep Chrome and Cloustra running. Complete sign-in, identity checks and ChatGPT confirmations yourself. Stop tasks, check results and review work in Cloustra."
});
const status=document.querySelector('#status');
document.querySelector('#pair').addEventListener('submit',async event=>{event.preventDefault();const form=new FormData(event.target);const result=await chrome.runtime.sendMessage({action:'pair',port:Number(form.get('port')),code:form.get('code')});status.textContent=result?.ok?viewText('已连接。现在可以直接在云舱输入任务。',"Connected. Enter a task in Cloustra."):result?.error||viewText('连接失败',"Connection failed");if(result?.ok)event.target.reset();});
document.querySelector('#wake').addEventListener('click',async()=>{await chrome.runtime.sendMessage({action:'wake'});status.textContent=viewText('已唤醒桥接器，请在云舱查看进度。',"Bridge activated. Check progress in Cloustra.");});
chrome.storage.local.get('message').then(v=>{status.textContent=v.message||viewText('请先在云舱生成一次性配对码。',"Generate a one-time pairing code in Cloustra first.");});
