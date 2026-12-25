import {createSuggestions} from './website-suggestions.mjs';
import {fillTaskWebsite} from './task-website-login.mjs';
import {websiteDevice} from './website-device.mjs';
import {readWebsiteGateway} from './website-read.mjs';
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {modelSetupOperation,createModelSetupTransport,webPasswordOperation,validateLogin,openDeviceWebsite,websiteOrigin,callPasswordHost,selectPasswordTransport,callAgentAccessHost,agentAccessOperation} from './generated/owned-browser.mjs';

const expired=()=>Error('账号或网页已变化，请在当前登录页重新打开网页密码。');
const noForm=()=>Error('当前页面没有可用的同站登录表单，可选择手动添加账号。');

function directRequest(accounts,p,url,init){
  return accounts.fetch(url,{...init,headers:{...init.headers,Origin:accounts.origin,Cookie:'__Host-cloustra-account='+accounts.credential(p.binding.accountId).token,'X-Cloustra-Account':'1'}});
}

export function readSshAuthorization(accounts,p){
  return callAgentAccessHost(accounts.origin+'/computers/'+p.binding.brainId+'/',p.binding,p.session,
    {action:'status',continuous:true},(url,init)=>directRequest(accounts,p,url,init));
}

function passwordChannel(accounts,p,check){
  const route=p.route=p.reader??{};
  return (operation,live)=>{
    const reader=live&&p.reader&&['status','list'].includes(operation.action)?p.reader:undefined;
    const gateway=async signal=>(await accounts.request('website-passwords',{body:{binding:p.binding,operation},signal})).value;
    const host=()=>callPasswordHost(accounts.origin+'/computers/'+p.binding.brainId+'/',p.binding,p.session,operation,(url,init)=>{
      check();
      if(reader&&!live())throw expired();
      const request=signal=>{
        check();
        return directRequest(accounts,p,url,{...init,signal});
      };
      // Apply the same bound to each pending host read, not to the whole
      // GET/POST sequence. Never replay the preceding proof negotiation.
      return reader?readWebsiteGateway(operation,request,live,init.signal):request(init.signal);
    },reader);
    // Only a status 404 can negotiate a different transport. The optional
    // live check is supplied by suggestion reads, never by a renderer.
    return selectPasswordTransport(()=>reader?readWebsiteGateway(operation,gateway,live,reader.stop.signal):gateway(),host,route)(operation);
  };
}

// Only the local workbench main frame has this bridge. It carries the same
// encrypted operations as the web client, never the account cookie or key.
export function workbenchKeyring(accounts,assertWorkbench,profile,deviceLabels,onModelSaved,deviceSsh){
  const sessions=new WeakMap();
  return async (event,handle,raw)=>{
    assertWorkbench(event);
    const data=accounts.data;
    if(!data?.account.brainId||!data.hosts.some(h=>h.id===data.account.brainId)||!(data.session.expiresAt>Date.now()))throw expired();
    if(handle===null){
      const p={handle:randomUUID(),binding:{accountId:data.account.id,brainId:data.account.brainId},
        session:data.session.id,generation:accounts.generation,deadline:Date.now()+5*60000};
      sessions.set(event.sender,p);
      return {binding:p.binding,handle:p.handle,owner:data.account.username,
        ...(deviceSsh?.available(p)?{deviceSsh:true}:{}),
        ...(deviceLabels?{devices:deviceLabels(p.binding.brainId)}:{})};
    }
    const p=sessions.get(event.sender);
    const check=()=>{
      assertWorkbench(event);
      const current=accounts.data;
      if(!p||p.handle!==handle||sessions.get(event.sender)!==p||p.deadline<=Date.now()||
         p.generation!==accounts.generation||p.binding.accountId!==current?.account.id||
         p.binding.brainId!==current.account.brainId||p.session!==current.session.id||
         !(current.session.expiresAt>Date.now()))throw expired();
    };
    check();
    if(raw===null)return true;
    if(raw?.action==='device-ssh'){
      const status=p.status;
      if(!deviceSsh||!status?.check||!p.send)throw expired();
      return deviceSsh.manage(p,raw,()=>{
        check();if(p.status!==status||!event.sender.isFocused())throw expired();
      });
    }
    if(raw?.action==='model-setup'){
      const op=modelSetupOperation.safeParse(raw);
      if(!op.success)throw expired();
      const current=()=>{
        check();
        if(op.data.input!==null&&!event.sender.isFocused())throw expired();
      };
      current();
      p.modelSetup??=createModelSetupTransport(accounts.origin+'/computers/'+p.binding.brainId+'/',p.binding,p.session,(url,init)=>{
        check();
        if(init.method==='POST'&&!event.sender.isFocused())throw expired();
        return directRequest(accounts,p,url,init);
      });
      const result=await p.modelSetup(op.data.input);
      current();
      // The same signed transport also carries reads and probes. Only a
      // committed change should refresh the viewer and invalidate its state.
      if(result.configured&&op.data.input!==null&&
         (!result.managed||result.managed.kind==='catalog'&&result.managed.changed))onModelSaved?.();
      return result;
    }
    if(raw?.action==='agent-access'){
      const op=agentAccessOperation.safeParse(raw),status=p.status;
      if(!op.success||!p.send||!status?.check)throw expired();
      const current=()=>{
        check();
        if(p.status!==status||!event.sender.isFocused())throw expired();
      };
      const reply=await callAgentAccessHost(accounts.origin+'/computers/'+p.binding.brainId+'/',p.binding,p.session,op.data.input,(url,init)=>{
        current();return directRequest(accounts,p,url,init);
      });
      current();return reply;
    }
    if(raw?.action==='website-trust'||raw?.action==='website-trusted'){
      if(!profile||!p.send||!p.status||!event.sender.isFocused())throw expired();
      const device=websiteDevice(profile,accounts.safeStorage,accounts.origin,p.binding);
      if(raw.action==='website-trusted'){
        if(!p.status.check)return false;
        return !!device.load(p.status);
      }
      if(!p.status.check||raw.status?.salt!==p.status.salt||raw.status?.check?.iv!==p.status.check.iv||
         raw.status.check.data!==p.status.check.data)throw expired();
      // Validate the scoped grant and the live vault before persisting it.
      // The workbench receives a boolean, never a reusable device token.
      const status=p.status;
      await openDeviceWebsite(p.binding,accounts.origin,status,raw.token,op=>{
        if(op.action!=='status')throw expired();
        check();return p.send(op);
      });
      check();
      if(p.status!==status||!event.sender.isFocused())throw expired();
      device.save(status,raw.token);
      return true;
    }
    const op=webPasswordOperation.parse(raw);
    if(!p.send){
      if(op.action!=='status')throw expired();
      p.send=passwordChannel(accounts,p,check);
    }
    if(op.action==='change-password'){
      const status=p.status;
      const current=()=>{
        check();
        if(!event.sender.isFocused()||p.status!==status||!status?.check||
          status.check.iv!==op.previous.iv||status.check.data!==op.previous.data)throw expired();
      };
      current();
      const result=await passwordChannel(accounts,p,current)(op);
      current();p.status=result;return result;
    }
    const result=await p.send(op);check();
    if(op.action==='status'||op.action==='initialize')p.status=result;
    return result;
  };
}

/** Only the local browser chrome can open this panel. Website IPC only answers a pending form request. */
export function createWebsitePasswords({language=()=>'zh-CN',BrowserWindow,ipc,window,tabs,accounts,root,profile,assertShell,blocked,notify,refresh}){
  const message=(zh,en)=>language()==='en'?en:zh;
  const file=join(root,'web-passwords.html'),url=pathToFileURL(file).href;
  let panel,pending,attempt,reader,closed=false;
  const blockedSites=new Set(),blockedSettings=join(profile,'website-password-muted.json');
  try{const ids=JSON.parse(readFileSync(blockedSettings,'utf8'));if(Array.isArray(ids))for(const id of ids.slice(0,2048))if(/^[a-f0-9]{64}$/.test(id))blockedSites.add(id);}catch{}
  function persist(set,path,id,value){
    const next=new Set(set);
    if(value)next.add(id);else next.delete(id);
    if(next.size>2048)throw Error('已达到本站提示设置的数量上限。');
    writeFileSync(path+'.tmp',JSON.stringify([...next]),{mode:0o600});renameSync(path+'.tmp',path);
    if(value)set.add(id);else set.delete(id);
  }
  const preference=(origin)=>createHash('sha256').update(JSON.stringify([accounts.data?.account.id,accounts.data?.account.brainId,origin])).digest('hex');
  const disabled=()=>blockedSites.has(preference('browser:disabled'));
  const allowed=origin=>!disabled()&&!blockedSites.has(preference(origin));
  const needsDocument=p=>p.stage!=='waiting';
  function source(){
    const tab=tabs.current(),wc=tab?.view?.webContents;
    if(tabs.hidden||!wc||wc.isDestroyed()||tab.home||tab.gateway||tab.workspace||tab.management||tab.phoneURL||tab.hostBrowser||
      tab.taskId||tab.nativeSourceId||tab.loginPending||tab.sensitive||tab.closing||tab.context?.outdated)return;
    const origin=websiteOrigin(wc.getURL());
    if(!origin||blocked(origin)||tab.context?.target?.accountId&&tab.context.target.accountId!==accounts.data?.account.id)return;
    return {tab,wc,origin,navigation:tab.navigation};
  }
  function sameAccount(p){
    const data=accounts.data;
    return data?.account.id===p.binding.accountId&&data.account.brainId===p.binding.brainId&&data.session.id===p.session&&
      data.session.expiresAt>Date.now()&&accounts.generation===p.generation;
  }
  // Pin the signed-in identity when the task opens. Never follow a later
  // change of user, host, session or trusted device into the old task tab.
  function bindTaskLogin(localId){
    const data=accounts.data;
    if(!localId||!data?.account.brainId)return;
    const p={binding:{accountId:data.account.id,brainId:data.account.brainId},session:data.session.id,generation:accounts.generation};
    const owned=()=>accounts.status==='online'&&sameAccount(p)&&[localId,p.binding.brainId].every(id=>accounts.data.hosts.some(h=>h.id===id));
    if(!owned())return;
    return async input=>{
      const {origin,tab}=input;
      const check=()=>{
        input.check();
        if(closed||!owned()||blocked(origin)||!allowed(origin)||panel?.tab===tab||attempt?.tab===tab)throw expired();
      };
      check();
      const device=websiteDevice(profile,accounts.safeStorage,accounts.origin,p.binding);
      const send=passwordChannel(accounts,p,check);
      const openVault=async()=>{
        const status=await send({action:'status'});check();
        const token=device.load(status);
        if(!token)throw expired();
        return openDeviceWebsite(p.binding,origin,status,token,operation=>{
          check();if(!['status','list'].includes(operation.action))throw expired();
          return send(operation);
        });
      };
      const reference=({id,revision})=>({id,revision});
      const authorized=async target=>{
        check();
        const query=Array.isArray(target)?{action:'websites',origin,references:target.map(reference)}
          :{action:'website',origin,reference:reference(target)};
        const result=await callAgentAccessHost(accounts.origin+'/computers/'+p.binding.brainId+'/',p.binding,p.session,
          query,(url,init)=>{check();return directRequest(accounts,p,url,init);});
        check();
        if(!device.present())throw expired();
        return result?.allowed;
      };
      await fillTaskWebsite({...input,check,ipc,openVault,authorized});
      notify(message('已代填账号和密码，请本人在原标签核对并提交登录。','Username and password filled in. Review them in the original tab and sign in yourself.'));
    };
  }
  function forgetReader(){
    if(reader){reader.stop.abort();reader.hostProof=undefined;reader=undefined;}
  }
  function readerFor(p){
    const key=JSON.stringify([accounts.origin,p.binding.accountId,p.binding.brainId,p.generation,p.session]);
    if(reader?.key!==key){
      forgetReader();
      reader={key,stop:new AbortController()};
    }
    return reader;
  }
  // A trusted session can establish its route and vault verifier before any
  // website opens. Do not open the OS keyring or request a site in this step.
  function prepareReader(){
    const data=accounts.data;
    if(closed||disabled()||!data?.account.brainId||!(data.session.expiresAt>Date.now())||
       !data.hosts.some(h=>h.id===data.account.brainId)){
      forgetReader();return;
    }
    const p={binding:{accountId:data.account.id,brainId:data.account.brainId},session:data.session.id,generation:accounts.generation};
    const r=p.reader=readerFor(p);
    if(accounts.status!=='online'||r.started||r.hint)return;
    r.started=true;
    const device=websiteDevice(profile,accounts.safeStorage,accounts.origin,p.binding);
    try{if(!device.present())return;}catch{return;}
    const live=()=>reader===r&&!closed&&sameAccount(p)&&!disabled()&&device.present();
    const send=passwordChannel(accounts,p,()=>{if(!live())throw expired();});
    const start=performance.now();
    r.starting=send({action:'status'},live).then(status=>{
      if(!live())throw expired();
      if(status?.check)r.hint={salt:status.salt,check:{iv:status.check.iv,data:status.check.data},wrapped:status.wrapped};
      return status;
    }).finally(()=>{
      r.warmMs=Math.round(performance.now()-start);
      r.starting=undefined;
    });
    // An attached login menu handles the failure itself. If no menu exists
    // the next user lookup can try normally, without a background retry loop.
    void r.starting.catch(()=>{});
  }
  function check(p,form=true){
    if(panel!==p||!sameAccount(p)||p.tab!==tabs.current()||tabs.hidden||p.tab.context?.outdated)throw expired();
    if(form){const now=source();if(!now||now.wc!==p.wc||now.navigation!==p.navigation||now.origin!==p.origin)throw expired();}
  }
  const suggestions=createSuggestions({window,newWindow,file,url,check,allowed,notify:(zh,en)=>notify(message(zh,en)),manage:()=>open()});
  function cancelRequest(){
    if(!pending)return;
    const old=pending;pending=undefined;clearTimeout(old.timer);
    if(old.action==='arm'&&!old.p.wc.isDestroyed())old.p.wc.mainFrame.send('website-password:form',{action:'cancel',origin:old.p.origin,formId:old.p.formId});
    old.reject(noForm());
  }
  function destroy(){
    if(!panel)return;
    if(attempt?.owner===panel)stopAttempt(true);
    suggestions.dismiss();
    const old=panel;panel=undefined;old.candidate=undefined;cancelRequest();clearTimeout(old.deadline);
    if(old.escape)old.wc.removeListener('before-input-event',old.escape);
    if(old.win&&!old.win.isDestroyed())old.win.destroy();
    if(old.stage==='offered')refresh();
  }
  function changed(){
    if(attempt&&!validAttempt(attempt))stopAttempt();
    if(panel)try{check(panel,needsDocument(panel));}catch{destroy();}
  }
  function place(){
    suggestions.place();
    const p=panel;
    if(!p?.win||p.win.isDestroyed()||window.isDestroyed())return;
    const frame=window.getContentBounds(),inset=Math.min(12,Math.floor(frame.width/24));
    const width=Math.min(p.stage==='offered'?410:490,frame.width-2*inset);
    const top=Math.min(Math.max(0,p.tab.view.getBounds().y),Math.max(0,frame.height-200));
    const height=Math.min(p.height??320,frame.height-top);
    if(width>0&&height>0)p.win.setBounds({x:frame.x+frame.width-width-inset,y:frame.y+top,width,height});
  }
  window.on('move',place);window.on('resize',place);
  function newWindow(menu=false){
    const win=new BrowserWindow({parent:window,focusable:!menu,show:false,width:410,height:320,frame:false,transparent:true,
      resizable:false,skipTaskbar:true,fullscreenable:false,title:language()==='en'?'Website passwords · Cloustra':'主机网页密码 · 云舱',autoHideMenuBar:true,
      webPreferences:{partition:'cloustra-website-password-dialog',preload:join(root,'web-passwords-preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,webSecurity:true,devTools:false}});
    win.setMenu(null);win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());win.webContents.on('will-attach-webview',e=>e.preventDefault());
    win.webContents.on('render-process-gone',()=>{if(panel?.win===win)destroy();else if(menu&&!win.isDestroyed())win.destroy();});
    win.on('closed',()=>{if(panel?.win===win)destroy();});
    return win;
  }
  function open(ask=false,formId){
    const s=source(),data=accounts.data;
    if(!s){
      const tab=tabs.current();
      notify(tab?.taskId||tab?.loginPending||tab?.sensitive?message('此页需要你本人操作。请在原任务页完成登录和验证，再交还控制权。','Sign in and complete verification in the original task tab before returning control to the agent.'):message('请在个人浏览器的 HTTPS 登录页打开网页密码。','Open Website passwords on an HTTPS sign-in page in your personal browser.'));return;
    }
    if(!data?.account.brainId||!data.hosts.some(h=>h.id===data.account.brainId)){notify(message('请先登录自己的云舱账号，并在设备设置中选择主机。','Sign in to Cloustra and choose a host in device settings.'));return;}
    if(!(data.session.expiresAt>Date.now())||ask&&!allowed(s.origin))return;
    if(panel){
      if(ask)return;
      if(panel.stage==='offered'&&panel.hidden){
        panel.hidden=false;panel.handle=randomUUID();panel.load();refresh();return;
      }
      if(panel.win){panel.win.focus();return;}
      destroy();
    }
    const p=panel={...s,handle:randomUUID(),generation:accounts.generation,session:data.session.id,
      binding:{accountId:data.account.id,brainId:data.account.brainId},stage:'open'};
    if(ask){
      // Share only the route and encrypted vault verifier across pages.
      // Grants, sites, rows and credentials never go into this session hint.
      p.reader=readerFor(p);
      p.reader.started=true;
    }
    p.device=websiteDevice(profile,accounts.safeStorage,accounts.origin,p.binding);
    p.send=passwordChannel(accounts,p,()=>check(p,needsDocument(p)));
    p.deadline=setTimeout(destroy,5*60000);
    p.load=()=>{
      if(p.win){p.win.webContents.send('website-password:display',p.handle);return;}
      p.win=newWindow();place();
      void p.win.loadFile(file).catch(()=>{if(panel===p)destroy();});
    };
    // Saved accounts can be suggested before login. The save offer must
    // wait for the submitted page to settle and the user to confirm.
    if(ask){
      p.formId=formId;
      p.arming=form(p,'arm').catch(()=>{if(panel===p)destroy();});
    }else p.load();
  }
  async function form(p,action,login){
    check(p);if(p.stage!=='open')throw expired();cancelRequest();
    const id=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(cancelRequest,4000);
      pending={p,id,action,resolve,reject,timer};
      try{p.wc.mainFrame.send('website-password:form',{id,action,origin:p.origin,login,formId:p.formId});}catch{cancelRequest();}
    });
  }
  function reply(event,id,kind,value){
    const request=pending,p=request?.p;
    if(!p||request.id!==id||event.sender!==p.wc||event.senderFrame!==p.wc.mainFrame||websiteOrigin(event.senderFrame?.url)!==p.origin)return;
    try{
      check(p);
      if(request.action==='arm'&&kind==='armed'&&p.stage==='open'){
        clearTimeout(request.timer);request.timer=setTimeout(destroy,90000);
        p.stage='armed';request.resolve(true);return;
      }
      if(request.action==='arm'&&kind==='submitted'&&p.stage==='armed'){
        if(!allowed(p.origin)||!window.isFocused()||!p.wc.isFocused())throw expired();
        const login=validateLogin(value);clearTimeout(request.timer);pending=undefined;
        suggestions.dismiss();p.stage='waiting';p.candidate=login;waitForResult(p);return;
      }
      if(kind!=='result'||request.action==='arm')throw noForm();
      const result=request.action==='read'?validateLogin(value):value===true;
      if(!result)throw noForm();clearTimeout(request.timer);pending=undefined;request.resolve(result);
    }catch{cancelRequest();}
  }
  function fromMainFrame(event){
    const s=source();
    if(s&&s.wc===event.sender&&event.senderFrame===s.wc.mainFrame&&websiteOrigin(event.senderFrame.url)===s.origin)return s;
  }
  function validAttempt(a){
    const s=source();
    return !!s&&s.wc===a.wc&&s.tab===a.tab&&s.origin===a.origin&&sameAccount(a)&&!s.tab.loadFailed&&allowed(s.origin);
  }
  function stopAttempt(keepPanel=false){
    const a=attempt;if(!a)return;
    attempt=undefined;clearTimeout(a.timer);
    for(const [name,handler] of a.listeners)a.wc.removeListener(name,handler);
    if(a.owner&&!keepPanel&&panel===a.owner)destroy();
  }
  // Wait through the submit redirect. No POST data, response body or cookies
  // are inspected. The user confirms the outcome in the trusted browser UI.
  function waitForResult(owner){
    stopAttempt();
    const a=attempt={...owner,owner,listeners:[],timer:setTimeout(stopAttempt,18000),ready:false};
    const listen=(name,handler)=>{a.listeners.push([name,handler]);a.wc.on(name,handler);};
    const verify=()=>{
      if(a!==attempt)return;
      if(!validAttempt(a))return stopAttempt();
      a.ready=true;
      try{a.wc.mainFrame.send('website-password:form',{action:'check-result',origin:a.origin});}catch{stopAttempt();}
    };
    const redirect=(_e,url,inPlace,main)=>{
      if(!main)return;
      if(websiteOrigin(url)!==a.origin)return stopAttempt();
      if(!inPlace)a.ready=false;
    };
    listen('did-start-navigation',redirect);listen('will-redirect',redirect);
    listen('did-navigate',(_event,url,status)=>{if(websiteOrigin(url)!==a.origin||status>=400)stopAttempt();});
    listen('did-fail-load',(_e,_code,_text,_url,main)=>{if(main)stopAttempt();});
    listen('destroyed',()=>stopAttempt());listen('dom-ready',verify);
    if(!a.wc.isLoadingMainFrame())verify();
  }
  function dismissSuggestion(event,ticket){
    const s=fromMainFrame(event);
    if(s&&s.wc===panel?.wc&&typeof ticket==='string'&&ticket)suggestions.dismiss(panel,ticket);
  }
  function suggest(event,box){
    const s=fromMainFrame(event),data=accounts.data;
    if(!s||!data?.account.brainId||!data.hosts.some(h=>h.id===data.account.brainId)||!allowed(s.origin)||
       !window.isFocused()||!s.wc.isFocused()||!box||typeof box.ticket!=='string'||
       typeof box.formId!=='string'||box.formId.length!==36)return;
    if(box.layout){
      if(panel?.wc===s.wc&&panel.formId===box.formId)suggestions.reposition(panel,box);
      return;
    }
    if(box.passive&&(attempt||panel?.stage==='offered'))return;
    if(attempt)stopAttempt();
    if(panel?.stage==='offered')destroy();
    // A departing page can regain focus after did-start-navigation but before
    // commit. It shares the navigation number and possibly the same main frame
    // with the incoming document. Its pending form request must not own that page.
    if(panel?.arming&&(panel.wc!==s.wc||panel.navigation!==s.navigation||panel.formId!==box.formId))destroy();
    if(!panel)open(true,box.formId);
    const p=panel;
    if(p&&!p.win&&p.arming&&p.wc===s.wc&&p.navigation===s.navigation)
      void suggestions.show(p,box).catch(()=>suggestions.dismiss(p,box.ticket));
  }
  function collapse(p){
    p.hidden=true;p.handle=randomUUID();p.win.hide();
    p.win.webContents.send('website-password:display',null);refresh();
  }
  function resultReady(event){
    const s=fromMainFrame(event),a=attempt;
    if(!a||!s||a.wc!==s.wc||!a.ready||s.wc.isLoadingMainFrame()||!validAttempt(a))return;
    stopAttempt(true);
    const p=a.owner;
    if(panel!==p||p.stage!=='waiting'||!p.candidate)return;
    p.navigation=s.navigation;
    p.handle=randomUUID();p.stage='offered';clearTimeout(p.deadline);
    p.deadline=setTimeout(destroy,60000);
    // showInactive leaves the focus with the original page.
    p.escape=(_event,input)=>{
      if(input.type==='keyDown'&&input.key==='Escape'&&panel===p&&p.win?.isVisible())collapse(p);
    };
    p.wc.on('before-input-event',p.escape);
    p.load();refresh();
  }
  ipc.on('website-password:dismiss',dismissSuggestion);
  ipc.on('website-password:result-ready',resultReady);
  ipc.on('website-password:hint',suggest);ipc.on('website-password:reply',reply);
  ipc.handle('website-password:open',event=>{assertShell(event);open();});
  ipc.handle('website-password:panel',async(event,action,handle,value)=>{
    if(suggestions.handles(event)){
      const result=await suggestions.request(event,action,handle,value);
      return action==='context'?{...result,language:language()}:result;
    }
    const p=panel;if(!p?.win||p.hidden||event.sender!==p.win.webContents||event.senderFrame!==p.win.webContents.mainFrame||event.senderFrame.url!==url)throw expired();
    if(action!=='context'&&p.handle!==handle)throw expired();
    check(p,needsDocument(p));
    if(action==='close'){destroy();return;}
    if(action==='hide'&&p.stage==='offered'){collapse(p);return;}
    if(action==='finish'&&p.stage==='offered'){destroy();notify(message('已将这个网站的登录信息加密保存到主机。','Sign-in details for this site were encrypted and saved on your host.'));return;}
    if(action==='context'&&(p.stage==='open'||p.stage==='offered'))return {language:language(),handle:p.handle,origin:p.origin,binding:p.binding,
      submitted:p.stage==='offered',muted:blockedSites.has(preference(p.origin)),asking:!disabled()};
    if(action==='size'&&(p.stage==='open'||p.stage==='offered')&&Number.isFinite(value)){
      p.height=Math.max(120,Math.min(900,Math.ceil(value)));
      place();
      if(!p.win.isVisible()){
        if(p.stage==='offered'){
          if(window.isFocused())p.win.showInactive();
          else collapse(p);
        }else p.win.show();
      }
      return;
    }
    if(action==='mute'&&typeof value==='boolean'){
      persist(blockedSites,blockedSettings,preference(p.origin),value);return;
    }
    if(action==='preference'&&p.stage==='open'&&typeof value==='boolean'){
      persist(blockedSites,blockedSettings,preference('browser:disabled'),!value);prepareReader();return;
    }
    if(action==='device-clear'&&p.stage==='open'){p.device.clear();forgetReader();return;}
    if(action==='device-load'||action==='device-save'){
      if(!p.status||!value?.status||value.status.salt!==p.status.salt||
         value.status.check?.iv!==p.status.check?.iv||value.status.check?.data!==p.status.check?.data)throw expired();
      if(action==='device-load')return p.device.load(p.status);
      if(!p.win.isVisible()||!p.status.check)throw expired();
      p.device.save(p.status,value.token);
      forgetReader();
      if(!disabled()){
        const r=readerFor(p);
        r.hint={salt:p.status.salt,check:{iv:p.status.check.iv,data:p.status.check.data},wrapped:p.status.wrapped};
        r.direct=p.route?.direct===true;
      }
      return;
    }
    if(action==='read'&&p.stage==='offered'&&p.candidate)return p.candidate;
    if(action==='send'){
      const operation=webPasswordOperation.parse(value);
      // Only the account's personal keyring can change its password.
      if(operation.action==='change-password')throw expired();
      if(p.stage==='offered'&&!allowed(p.origin))throw expired();
      if(p.stage!=='open'&&!(p.stage==='offered'&&operation.action!=='remove'))throw expired();
      const result=await p.send(operation);
      check(p,needsDocument(p));
      if(operation.action==='status'||operation.action==='initialize')p.status=result;
      return result;
    }
    if(p.stage!=='open')throw expired();
    if(action==='read')return form(p,action);
    if(action==='fill'){
      await form(p,'fill',validateLogin(value));check(p);
      notify(message('已填入账号和密码，请核对后亲自提交登录。','Username and password filled in. Review them and sign in yourself.'));return;
    }
    throw expired();
  });
  prepareReader();
  return {open,changed,prepareReader,bindTaskLogin,timing(){
    if(!reader)return {};
    return {warmMs:reader.warmMs,first:reader.first,last:reader.last};
  },state(){
    const s=source();
    return {available:!!s,pending:!!s&&panel?.stage==='offered',multiple:!!s&&!!panel?.multiple};
  },close(){
    closed=true;forgetReader();
    window.removeListener('move',place);window.removeListener('resize',place);stopAttempt();destroy();ipc.removeListener('website-password:result-ready',resultReady);ipc.removeHandler('website-password:open');ipc.removeHandler('website-password:panel');
    ipc.removeListener('website-password:dismiss',dismissSuggestion);
    ipc.removeListener('website-password:hint',suggest);ipc.removeListener('website-password:reply',reply);
  }};
}
