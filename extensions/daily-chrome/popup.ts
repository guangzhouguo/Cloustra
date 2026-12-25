// Run once on the static shell before any user or device data is inserted.
function localizeShell(labels:Record<string,string>){
 let language;
 try{language=localStorage.getItem('cloustra:language');}catch{}
 const english=language==='en'||(!language&&navigator.language?.startsWith('en'));
 if(english){
  document.documentElement.lang='en';
  const text=(raw:string)=>Object.hasOwn(labels,raw.trim())?raw.replace(raw.trim(),()=>labels[raw.trim()]):raw;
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
 return (zh:string,en:string)=>english?en:zh;
}
const viewText=localizeShell({
  "云舱 Cloustra浏览器连接": "Cloustra browser connection",
  "正在检查连接…": "Checking connection…",
  "在手机云舱中打开网页后，由这个 Chrome 配置处理。你在主机上另外打开的标签不会同步到手机。": "This Chrome profile handles pages opened from Cloustra on your phone. Other tabs opened on the host stay on the host.",
  "刷新状态": "Refresh status"
});
declare const chrome:{runtime:{sendMessage(message:unknown):Promise<{connected:boolean;sourceCount:number;lastError:string}|undefined>}};
async function refresh(){const state=document.querySelector('#state')!,count=document.querySelector('#count')!;try{const value=await chrome.runtime.sendMessage({type:'dailyChrome.status'});state.textContent=value?.connected?viewText('已连接 云舱 Cloustra',"Connected to Cloustra"):viewText('尚未连接 云舱 Cloustra',"Not connected to Cloustra");count.textContent=value?.connected?viewText('云舱网页：',"Cloustra tabs: ")+value.sourceCount:viewText('请在 云舱 Cloustra中完成浏览器连接设置。',"Finish browser setup in Cloustra.");}catch{state.textContent=viewText('连接暂不可用',"Connection unavailable");count.textContent=viewText('请检查 云舱 Cloustra是否正在运行。',"Check that Cloustra is running.");}}
document.querySelector('#refresh')?.addEventListener('click',()=>void refresh());void refresh();
