// The menu belongs to browser chrome. No account labels, grants or candidate
// lists pass through the website. Only a chosen, revalidated login can be filled.
import {randomUUID} from 'node:crypto';
import {openWebsiteSuggestions} from './generated/owned-browser.mjs';

const cap=(n,low,high)=>Math.max(low,Math.min(high,n));
export function menuBounds(parent,view,box,zoom,height){
 if(![box.x,box.y,box.width,box.height,zoom].every(Number.isFinite)||box.width<=0||box.height<=0||zoom<=0)return;
 const left=Math.max(0,view.x),right=Math.min(parent.width,view.x+view.width);
 const top=Math.max(0,view.y),bottom=Math.min(parent.height,view.y+view.height);
 const x=view.x+box.x*zoom,y=view.y+box.y*zoom,end=y+box.height*zoom;
 if(x>=right||x+box.width*zoom<=left||y>=bottom||end<=top||right-left<190)return;
 const width=Math.min(right-left,cap(Math.round(box.width*zoom)+16,290,390));
 const below=bottom-end,above=y-top;
 const up=below<height&&above>below;
 const h=Math.floor(Math.min(height,up?above:below));
 if(h<100)return;
 return {x:parent.x+cap(Math.round(x)-8,left,right-width),y:parent.y+(up?Math.floor(y)-h:Math.ceil(end)),width,height:h};
}

export function createSuggestions({window,newWindow,file,url,check,allowed,notify,manage}){
 let current;
 function dismiss(p,ticket){
  const m=current;
  if(!m||p&&p!==m.p||ticket&&m.box.ticket!==ticket)return;
  current=undefined;clearTimeout(m.timer);clearTimeout(m.loading);clearTimeout(m.warm);
  m.wake?.();
  const wc=m.p.wc;
  wc.removeListener('before-input-event',m.key);
  wc.removeListener('blur',m.hide);
  wc.removeListener('did-start-navigation',m.hide);
  window.removeListener('blur',m.hide);
  if(m.win&&!m.win.isDestroyed())m.win.destroy();
 }
 function valid(m){
  const p=m.p;
  if(current!==m||p.wc.isDestroyed()||!window.isFocused()||!p.wc.isFocused()||
     p.wc.mainFrame!==m.frame||p.stage!=='armed'||!allowed(p.origin))return false;
  try{check(p);return true;}catch{return false;}
 }
 function reposition(p,box){
  const m=current;
  if(!m||p!==m.p||box.ticket!==m.box.ticket||box.formId!==m.box.formId)return;
  m.box=box;place();
 }
 function resetReader(p){
  // On the next user attempt rediscover the route with a status read.
  // Never switch routes or repeat an operation that has just failed.
  p.reader.hint=undefined;p.reader.direct=false;p.reader.hostProof=undefined;
 }
 function place(){
  const m=current;
  if(!m?.win)return;
  if(!valid(m))return dismiss();
  const b=menuBounds(window.getContentBounds(),m.p.tab.view.getBounds(),m.box,m.p.wc.getZoomFactor(),m.height);
  if(!b)return dismiss();
  m.win.setBounds(b);
 }
 async function choose(m,index){
  if(!valid(m)||!m.win?.isVisible()||m.busy||!Number.isInteger(index)||!m.rows[index])return;
  m.busy=true;
  const p=m.p;
  try{
   // Recheck both the device authorization and the exact revision. Another
   // computer can edit or remove the account while this menu is visible.
   if(p.device.load(m.status)!==m.token)throw Error();
   const login=await m.vault.readCurrent(m.rows[index]);
   if(!valid(m))return;
   if(!login||p.device.load(m.status)!==m.token)throw Error();
   m.frame.send('website-password:form',{action:'autofill',origin:p.origin,formId:p.formId,ticket:m.box.ticket,login});
  }catch{
   if(valid(m)){resetReader(p);notify('未能核对已保存的账号，请重新点击登录框。','Could not check saved accounts. Click the sign-in field again.');}
  }finally{if(current===m)dismiss();}
 }
 function keyboard(m,event,input){
  if(input.type!=='keyDown'||input.isComposing||input.control||input.alt||input.meta||!valid(m))return;
  if(input.key==='Escape'){dismiss();return;}
  if(!m.win?.isVisible()||!m.rows.length)return;
  if(input.key==='ArrowDown'||input.key==='ArrowUp'){
   event.preventDefault();
   const count=m.rows.length;
   m.index=input.key==='ArrowDown'?(m.index+1)%count:m.index<=0?count-1:m.index-1;
   m.win.webContents.send('website-password:highlight',m.index);
  }else if(input.key==='Enter'&&m.index>=0){
   event.preventDefault();
   if(!input.isAutoRepeat)void choose(m,m.index);
  }else if(input.key==='Tab'||input.key==='Enter')dismiss();
 }
 function prepare(m){
  if(!valid(m)||m.win)return;
  m.win=newWindow(true);
  m.win.on('closed',m.hide);
  place();
  if(valid(m))void m.win.loadFile(file).catch(m.hide);
 }
 function display(m,state,rows=[]){
  if(!valid(m))return m.hide();
  clearTimeout(m.warm);clearTimeout(m.loading);clearTimeout(m.timer);
  const first=!m.state;
  m.state=state;m.rows=rows;m.index=-1;
  // Give the user the full selection interval after the host actually responds.
  m.timer=setTimeout(m.hide,state==='loading'?60000:30000);
  m.height=state==='ready'?Math.min(350,66+56*rows.length):120;
  if(!m.win)return prepare(m);
  place();
  if(!valid(m))return;
  if(first){m.wake?.();return;}
  const wc=m.win.webContents;
  const refresh=()=>{if(valid(m)&&m.state===state)wc.send('website-password:display',m.handle);};
  if(wc.isLoading())wc.once('did-finish-load',refresh);
  else refresh();
 }
 async function find(p,frame){
  const live=()=>current?.p===p&&current.frame===frame&&valid(current);
  const send=async op=>{
   if(!live()||!['status','list'].includes(op.action))throw Error();
   const result=await p.send(op,live);
   if(!live())throw Error();
   return result;
  };
  const hint=p.reader.hint;
  let status=hint??await (p.reader.starting??send({action:'status'}));
  if(!live())throw Error();
  let token;
  try{token=p.device.load(status);}catch{return;}
  // The workbench may have trusted a replacement vault in this session.
  if(!token&&hint){
   status=await send({action:'status'});
   try{token=p.device.load(status);}catch{return;}
  }
  if(!token)return;
  const siteStart=performance.now();
  const vault=await openWebsiteSuggestions(p.binding,p.origin,status,token,send);
  if(!live()||p.device.load(status)!==token)throw Error();
  p.reader.hint={salt:status.salt,check:{iv:status.check.iv,data:status.check.data},wrapped:status.wrapped};
  return {status,token,vault,siteStart,siteEnd:performance.now()};
 }
 async function lookup(m){
  const p=m.p;
  // Focus may move between fields while the request is pending. Share only
  // that in-flight read for the same document and form, never a finished list.
  const pending=p.finding??=find(p,m.frame);
  try{
   const result=await pending;
   if(!valid(m))return m.hide();
   if(!result){p.reader.hint=undefined;return display(m,'unlock');}
   const {rows,hasRecords}=result.vault;
   if(!rows.length)return hasRecords?display(m,'unlock'):m.hide();
   Object.assign(m,result);
   display(m,'ready',rows);
  }catch{
   if(valid(m)){resetReader(p);display(m,'retry');}
  }finally{if(p.finding===pending)p.finding=undefined;}
 }
 async function show(p,box){
  if(!box||typeof box.ticket!=='string'||box.ticket.length!==36||box.formId!==p.formId)return;
  if(current?.p===p&&current.box.ticket===box.ticket){reposition(p,box);return;}
  dismiss();
  if(!menuBounds(window.getContentBounds(),p.tab.view.getBounds(),box,p.wc.getZoomFactor(),110))return;
  const m=current={p,box,frame:p.wc.mainFrame,handle:randomUUID(),index:-1,height:140,rows:[],start:performance.now()};
  m.key=(event,input)=>keyboard(m,event,input);
  m.hide=()=>{if(current===m)dismiss();};
  window.on('blur',m.hide);
  p.wc.on('blur',m.hide);
  p.wc.on('did-start-navigation',m.hide);
  p.wc.on('before-input-event',m.key);
  await p.arming;
  if(!valid(m))return m.hide();
  try{if(!p.device.present())return m.hide();}catch{return display(m,'unlock');}
  // Overlap renderer startup with the network. The window stays hidden until
  // there is a verified result or the usual progress delay has elapsed.
  m.warm=setTimeout(()=>{try{prepare(m);}catch{m.hide();}},40);
  // Fast lookups and sites without a saved login don't need a spinner.
  m.loading=setTimeout(()=>display(m,'loading'),550);
  await lookup(m);
 }
 function handles(event){return !!current?.win&&event.sender===current.win.webContents;}
 async function request(event,action,handle,value){
  const m=current;
  if(!handles(event)||event.senderFrame!==event.sender.mainFrame||event.senderFrame.url!==url||
     !valid(m)||action!=='context'&&handle!==m.handle)throw Error('账号建议已过期。');
  if(action==='context'){
   if(!m.state)await (m.ready??=new Promise(resolve=>{m.wake=resolve;}));
   if(!valid(m))throw Error('账号建议已过期。');
   return {handle:m.handle,origin:m.p.origin,suggestionState:m.state,
    suggestions:m.rows.map(({username,alias})=>({username,alias}))};
  }
  if(action==='close')return dismiss();
  if(action==='retry'&&m.state==='retry'&&m.win.isVisible()){
   display(m,'loading');void lookup(m).catch(m.hide);return;
  }
  if(action==='unlock'&&m.state==='unlock'&&m.win.isVisible())return manage();
  if(action==='choose'&&m.state==='ready')return choose(m,value);
  if(action==='size'&&Number.isFinite(value)){
   m.height=cap(Math.ceil(value),110,350);place();
   if(valid(m)&&!m.win.isVisible())m.win.showInactive();
   if(valid(m)&&m.state==='ready'&&!m.measured){
    // Expose elapsed times only to the local control socket. Never include
    // an origin, account, counts, form values, or wall-clock timestamps.
    m.measured=true;
    const reader=m.p.reader,now=performance.now(),siteStart=Math.max(m.start,m.siteStart);
    reader.last={setupMs:Math.round(siteStart-m.start),lookupMs:Math.round(m.siteEnd-siteStart),
      renderMs:Math.round(now-m.siteEnd),totalMs:Math.round(now-m.start)};
    reader.first??=reader.last;
   }
   return;
  }
  throw Error('此操作不适用于账号建议。');
 }
 return {show,dismiss,handles,request,place,reposition};
}
