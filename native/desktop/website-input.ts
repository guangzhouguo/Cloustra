// Sandboxed, isolated world. Field focus carries no values. Browser chrome controls the password manager.
import './page-handoff/input-preload.cjs';
import {ipcRenderer} from 'electron';
import {websiteLoginForm} from '../../src/shared/website-login-form';
if(window===window.top&&location.protocol==='https:'){
  // Defer initialization of the encrypted task channel on ordinary pages.
  const taskForm=()=>import('./task-website-form').then(module=>module.taskWebsiteForm());
  let receiver:ReturnType<typeof taskForm>|undefined;
  ipcRenderer.on('website-password:task',(_event,id,request)=>{
    if(request?.action==='fill'){cancel?.();cancel=undefined;stop();}
    receiver??=taskForm();
    void receiver.then(receive=>receive(request)).catch(()=>false).then(value=>ipcRenderer.send('website-password:task-result',id,value));
  });
  let cancel:(()=>void)|undefined,watch:AbortController|undefined;
  function checkResult(){
    watch?.abort();
    const lifetime=watch=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    function settle(){
      clearTimeout(timer);
      timer=setTimeout(()=>{
        if(document.visibilityState!=='visible'||document.readyState==='loading')return;
        const visible=(el:Element)=>!!el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
        if(Array.from(document.querySelectorAll('input[type=password i],input[autocomplete~="one-time-code" i],input[name*="otp" i],input[name*="captcha" i],iframe[src*="captcha" i],[aria-invalid=true],[role=alert]')).some(visible))return;
        lifetime.abort();ipcRenderer.send('website-password:result-ready');
      },700);
    }
    const observer=new MutationObserver(settle);
    observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','aria-invalid','type']});
    const timeout=setTimeout(()=>lifetime.abort(),15000);
    lifetime.signal.addEventListener('abort',()=>{observer.disconnect();clearTimeout(timeout);clearTimeout(timer);},{once:true});
    window.addEventListener('pagehide',()=>lifetime.abort(),{once:true,signal:lifetime.signal});
    settle();
  }
  // A suggestion contains geometry only. Keep the exact field pair in this
  // isolated document until the user chooses a row in the browser's own window.
  type Target={form:HTMLFormElement;username:HTMLInputElement;password:HTMLInputElement};
  const target=()=>websiteLoginForm('target',location.origin) as Target|null;
  // This identifier is local to one document and one concrete field pair.
  // A framework can replace the entire form without changing the URL.
  let formId:string|undefined,identified:Target|undefined;
  const passwordSelector='input[type=password i]';
  type Box={x:number;y:number;width:number;height:number};
  let selection:(Target&{field:HTMLInputElement;ticket:string;passive:boolean;active:Element|null;box:Box;scale:number})|undefined;
  let frame=0,automatic=true;
  function dismiss(){
    if(selection)ipcRenderer.send('website-password:dismiss',selection.ticket);
    selection=undefined;
  }
  function hint(event?:Event){
    if(event&&!event.isTrusted||document.visibilityState!=='visible'||!document.hasFocus())return;
    const pair=document.querySelector(passwordSelector)&&target();
    if(!pair){
      if(identified&&!identified.form.isConnected)identified=undefined;
      return dismiss();
    }
    if(!identified||identified.form!==pair.form||identified.username!==pair.username||identified.password!==pair.password){
      cancel?.();cancel=undefined;
      identified=pair;formId=crypto.randomUUID();
    }
    const active=document.activeElement;
    // A sign-in button can open a dialog without transferring focus to it.
    const passive=active===document.body||!!active?.matches('button,[role=button]')&&!pair.form.contains(active);
    const field=passive?pair.username:active;
    if(!(field instanceof HTMLInputElement)||field!==pair.username&&field!==pair.password||event&&event.target!==field)return dismiss();
    const {x,y,width,height}=field.getBoundingClientRect();
    if(!width||!height||y+height<=0||x+width<=0||y>=innerHeight||x>=innerWidth)return dismiss();
    const box={x,y,width,height},scale=window.devicePixelRatio;
    // Focusing the already suggested username is the same target. Keep its
    // ticket, including when the initial network request is still in flight.
    if(selection?.field===field&&(selection.active===active||selection.passive&&active===field)&&selection.form===pair.form&&
       selection.username===pair.username&&selection.password===pair.password){
      selection.active=active;selection.passive=passive;
      const before=selection.box;
      const layout=event?.type!=='click';
      if(layout&&scale===selection.scale&&before.x===x&&before.y===y&&before.width===width&&before.height===height)return;
      selection.scale=scale;selection.box=box;
      ipcRenderer.send('website-password:hint',{formId,ticket:selection.ticket,...box,passive,layout});return;
    }
    dismiss();
    const ticket=crypto.randomUUID();
    selection={...pair,field,ticket,active,passive,box,scale};
    ipcRenderer.send('website-password:hint',{formId,ticket,...box,passive});
  }
  function schedule(){
    if(frame||!selection&&!automatic||document.visibilityState!=='visible')return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      if(selection||automatic)hint();
    });
  }
  // A load, autofocus scroll and responsive layout can all happen in different
  // frames. A layout-only hint can move a live menu, never reopen a closed one.
  const resume=()=>{automatic=true;schedule();};
  const stop=()=>{automatic=false;cancelAnimationFrame(frame);frame=0;dismiss();};
  document.addEventListener('focusin',hint,true);
  document.addEventListener('click',hint,true);
  document.addEventListener('pointerdown',event=>{
    if(!event.isTrusted)return;
    if(selection&&event.target!==selection.field)stop();
    else if(!selection&&event.target instanceof Element&&event.target.closest('button,[role=button]'))automatic=true;
  },true);
  document.addEventListener('input',stop,true);
  document.addEventListener('focusout',dismiss,true);
  document.addEventListener('scroll',()=>{if(selection||identified)schedule();},true);
  window.addEventListener('resize',schedule);
  window.addEventListener('blur',stop);
  window.addEventListener('pagehide',stop);
  window.addEventListener('pageshow',resume);
  window.addEventListener('focus',resume);
  document.addEventListener('visibilitychange',()=>document.visibilityState==='visible'?resume():stop());
  // Discover delayed forms without polling. Observe style changes only on
  // login controls and their ancestors, not on every element of every site.
  const visibility=new MutationObserver(schedule);
  const geometry=new ResizeObserver(schedule);
  function watchForms(){
    visibility.disconnect();geometry.disconnect();
    const passwords=document.querySelectorAll<HTMLInputElement>(passwordSelector);
    for(const password of passwords){
      const inputs=password.form?.querySelectorAll('input')??[password];
      for(const input of inputs){
        if(input.type==='hidden')continue;
        geometry.observe(input);
        for(let el:Element|null=input;el;el=el.parentElement){
          visibility.observe(el,{attributes:true,attributeFilter:['style','class','hidden','inert','open',
            'autocomplete','disabled','readonly','method','action','form']});
        }
      }
    }
    if(passwords.length||selection)schedule();
  }
  const changes=new MutationObserver(records=>{
    if(records.some(r=>r.type==='attributes'?r.target instanceof HTMLInputElement
      : [...r.addedNodes,...r.removedNodes].some(n=>n instanceof Element&&
         (n.matches('input,form')||n.querySelector('input')))))watchForms();
  });
  changes.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['type']});
  watchForms();
  ipcRenderer.on('website-password:form',(_event,{id,action,origin,login,ticket,formId:owner})=>{
    if(origin!==location.origin||owner!==undefined&&owner!==formId)return;
    if(action==='autofill'){
      const old=selection,current=target();
      if(!old||old.ticket!==ticket||!cancel||!current||!document.hasFocus()||document.visibilityState!=='visible'||
         old.form!==current.form||old.username!==current.username||old.password!==current.password)return;
      selection=undefined;automatic=false;
      if(old.passive){
        if(document.activeElement!==old.active||current.username.value||current.password.value)return;
        websiteLoginForm('fill',origin,login);
      }else if(old.field===document.activeElement)websiteLoginForm('autofill',origin,login);
      return;
    }
    if(action==='cancel'){cancel?.();cancel=undefined;watch?.abort();return;}
    if(action==='check-result'){checkResult();return;}
    const reply=(kind:string,value?:unknown)=>ipcRenderer.send('website-password:reply',id,kind,value);
    try{
      if(action==='arm'){
        cancel?.();
        const stop=websiteLoginForm('arm',origin,undefined,false,value=>{cancel=undefined;reply('submitted',value);});
        if(typeof stop!=='function')throw Error();
        cancel=stop;reply('armed');return;
      }
      if(action==='read'||action==='fill'){reply('result',websiteLoginForm(action,origin,login));}
    }catch{reply('unavailable');}
  });
}
