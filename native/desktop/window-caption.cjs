const {ipcRenderer}=require('electron');
window.addEventListener('DOMContentLoaded',()=>{
 document.documentElement.dataset.platform=process.platform;
 const toggle=document.getElementById('maximize');
 ipcRenderer.on('caption:state',(_event,{maximized,theme,language})=>{
  const en=language==='en';
  document.documentElement.lang=en?'en':'zh-CN';
  document.title=en?'Window controls':'窗口控制';
  for(const [id,title] of [['minimize',en?'Minimize':'最小化'],['close',en?'Close':'关闭']]){
   const element=document.getElementById(id);
   element.title=title;element.setAttribute('aria-label',title);
  }
  if(theme==='dark'||theme==='light')document.documentElement.dataset.theme=theme;
  else delete document.documentElement.dataset.theme;
  toggle.title=en?(maximized?'Restore':'Maximize'):(maximized?'还原':'最大化');
  toggle.setAttribute('aria-label',toggle.title);
  toggle.classList.toggle('restoring',maximized);
 });
 for(const button of document.querySelectorAll('button')){
  button.addEventListener('click',()=>ipcRenderer.send('caption:action',button.id));
 }
});
