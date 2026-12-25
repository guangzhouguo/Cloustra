import '../browser-compat';
import {readInterfaceLanguage} from '../language';
if(readInterfaceLanguage()==='en'){
  document.documentElement.lang='en';
  document.title='Cloustra tools';
  const opening=document.querySelector('#root [role="status"]');
  if(opening)opening.textContent='Opening tools…';
}
// Session windows reuse the authenticated same-origin tool document.
if(['officeSession','butlerToolWindow','collaborationFrame'].some(key=>new URLSearchParams(location.search).has(key))){
 void import('../main');
}else{
// Hashed editor files use the ordinary HTTP cache. A custom worker must not
// intercept the entry module before its recovery code can execute.
void import('./frame').catch(error=>{
  console.error('Word editor startup failed',error);
  const english=readInterfaceLanguage()==='en';
  const message=english?'Couldn’t start the Word editor. Reload it or switch to lightweight mode.':'Word 编辑器未能启动，请重试加载或切换轻量模式。';
  const root=document.getElementById('root');if(root)root.textContent=english?'The editor couldn’t start. Select Retry at the top of the window.':'编辑器未启动，请使用窗口上方的重试按钮。';
  window.parent.postMessage({channel:'butler-office-v3',type:'startup-error',message},window.location.origin);
});

}
