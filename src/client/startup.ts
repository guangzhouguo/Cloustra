import './abort-signal-compat';
import {stableWorkspace} from './workspace-release';
import {isConferencePage} from '../shared/conference-route';
// Keep the boot entry small and free of application/CSS imports. The static
// shell remains usable even if this entry or the much larger app never arrives.
const root=document.getElementById('root');
const shell=document.getElementById('butler-startup');
const message=document.getElementById('butler-startup-message');
const reloadButton=document.getElementById('butler-startup-reload');
// Keep recovery usable even if the main app or its translation bundle fails.
let english=false;
try{english=(window.cloustraKeyringOverlay?.language??window.cloustraCommunity?.language??localStorage.getItem('cloustra:language'))==='en';}catch{/* Storage may be blocked. */}
if(stableWorkspace&&document.title==='云舱 Cloustra · 个人工作台')document.title=english?'Cloustra':'云舱';
if(english){
  document.documentElement.lang='en';
  if(document.title==='云舱 Cloustra · 个人工作台')document.title='Cloustra · Personal workspace';
  const heading=shell?.querySelector('h1');
  if(heading)heading.textContent='Opening Cloustra…';
  if(message)message.textContent='Loading the page. If it takes too long, try refreshing your browser.';
  if(reloadButton)reloadButton.textContent='Reload';
}
// Access setup consumes the invitation during module evaluation. Retain it
// only in memory until mount, so a failed evaluation cannot lose the grant.
let pendingInvite=/^#invite=[A-Za-z0-9_-]{43}$/.test(location.hash)?location.hash:'';
const retryKey='butler-startup-retry:'+new URL(import.meta.url).pathname;
let complete=false,stalled=false;
let timer:ReturnType<typeof setTimeout>;

function mounted(){return !shell||!root?.contains(shell);}
function finish(){
  if(complete)return;
  complete=true;clearTimeout(timer);
  if(mounted()){pendingInvite='';observer.disconnect();}
  window.removeEventListener('online',resume);
  document.removeEventListener('visibilitychange',resume);
  try{sessionStorage.removeItem(retryKey);}catch{/* Recovery also works without storage. */}
}
function reload(){
  if(mounted())return;
  if(pendingInvite&&!location.hash)history.replaceState(history.state,'',location.pathname+location.search+pendingInvite);
  window.location.reload();
}
function show(text:string,state='failed'){
  if(complete||mounted())return;
  if(message)message.textContent=text;
  shell?.setAttribute('data-startup-state',state);
}
function resume(){
  if(complete)return;
  if(mounted()){finish();return;}
  if(!stalled||document.hidden)return;
  if(navigator.onLine===false){show(english?'You’re offline. Loading will resume when you reconnect.':'手机当前未联网。连接恢复后会再尝试加载。','offline');return;}
  // A navigation cancels the old module download. Never append a second entry
  // script, resend an operation, or reload after React has taken over the page.
  // Persist the budget before navigating; blocked storage disables auto retry.
  try{
    if(sessionStorage.getItem(retryKey)!=='1'){
      sessionStorage.setItem(retryKey,'1');
      show(english?'The connection timed out. Reloading…':'连接等待过久，正在重新加载页面…','retrying');
      reload();return;
    }
  }catch{/* Keep the normal link available instead of creating a reload loop. */}
  show(english?'The page could not load. Select Reload to try again. Your saved chats are safe.':'页面未能加载完成。请点“重新加载”重试，已保存的会话不会丢失。');
}
const observer=new MutationObserver(()=>{if(mounted()){pendingInvite='';observer.disconnect();finish();}});
if(root)observer.observe(root,{childList:true});
if(reloadButton){reloadButton.addEventListener('click',reload);reloadButton.hidden=false;}
window.addEventListener('online',resume);
document.addEventListener('visibilitychange',resume);
timer=setTimeout(()=>{stalled=true;resume();},15000);
const socialRoute=/^\/social(?:\/|\/meet\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?)?$/i.test(location.pathname);
// Keep each split entry in its own await. Vite associates the stylesheet
// preload with the import expression for that particular route.
async function loadEntry(){
  if(isConferencePage(location.pathname)){await import('./meetings/conference-entry');return;}
  if(socialRoute){await import('./account-social/entry');return;}
  await import('./main');
}
void loadEntry().then(()=>{
  // React's first commit may be scheduled for a later task. Once evaluation
  // succeeds, no timeout may race it and reload an already initialized app.
  finish();
}).catch(()=>{
  if(mounted())finish();
  else show(english?'Loading was interrupted. Waiting for a connection. You can also select Reload.':'页面文件加载中断，正在等待重新连接。也可以点“重新加载”。');
});
