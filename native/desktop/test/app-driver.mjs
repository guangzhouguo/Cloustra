// Development test harness only; not included in the application package.
import {app,webContents} from 'electron';
import {readFileSync,writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {createDesktopApp} from '../app.mjs';
import {connectCloud} from '../network/cloud.mjs';
import {createRemoteContext} from '../browser-context.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));app.setPath('userData',config.profile);
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
async function main(){
 await app.whenReady();const browser=await createDesktopApp({profile:config.profile,homeURL:config.home,restore:false,cloudConnector:config.carrier?(signal,failed)=>connectCloud({url:config.carrier,headers:{}},signal,failed):undefined});
 send({ready:true});
 createInterface({input:process.stdin}).on('line',async line=>{let request;try{
  request=JSON.parse(line);let value;
  if(request.op==='pair'){const invite=JSON.parse(readFileSync(request.path,'utf8'));const r=await browser.homeSession.fetch(new URL('api/mobile/pair',config.home).href,{method:'POST',credentials:'include',headers:{Origin:new URL(config.home).origin,'Content-Type':'application/json'},body:JSON.stringify({invite:invite.token,deviceName:'云舱浏览器桌面版'})});if(!r.ok)throw Error('配对失败 '+r.status);value=true;browser.tabs.items.find(t=>t.home).view.webContents.reload();}
  else if(request.op==='action')value=await browser.window.webContents.executeJavaScript(`window.butlerBrowser.action(${JSON.stringify(request.action)})`);
  else if(request.op==='task-state')value=browser.taskBrowser.state();
  else if(request.op==='human-input'){const wc=browser.tabs.current().view.webContents;if(request.text!==undefined)wc.insertText(request.text);else wc.sendInputEvent(request.event);value=true;}
  else if(request.op==='tabs')value=browser.tabs.snapshot();
  else if(request.op==='status')value=await browser.window.webContents.executeJavaScript("document.getElementById('route').textContent");
  else if(request.op==='parallel-direct'){
   const contexts=[],tabs=[];
   try{
    for(const id of ['first','second']){const context=await createRemoteContext({target:{id:config.home+'#'+id,url:config.home,name:id},profile:config.profile});contexts.push(context);await context.changeRoute('direct');}
    const deadline=Date.now()+12000;while(contexts.some(c=>!c.state.endsWith('已连接'))){if(Date.now()>deadline)throw Error(contexts.map(c=>c.state).join('; '));await new Promise(r=>setTimeout(r,50));}
    for(const context of contexts){const tab=browser.tabs.add('about:blank',{context});tabs.push(tab);browser.tabs.select(tab.id);await tab.view.webContents.loadURL('http://app.test/');}
    const first=await tabs[0].view.webContents.executeJavaScript("fetch('/large').then(r=>r.arrayBuffer()).then(b=>b.byteLength)");
    browser.tabs.close(tabs[0].id);await contexts[0].close();
    const second=await tabs[1].view.webContents.executeJavaScript("fetch('/large').then(r=>r.arrayBuffer()).then(b=>b.byteLength)");
    value={first,second};
   }finally{for(const tab of tabs)browser.tabs.close(tab.id);await Promise.allSettled(contexts.map(c=>c.close()));}
  }
  else if(request.op==='wake')value=browser.reconnect();
  else if(request.op==='select-local-save'){
   browser.homeSession.once('will-download',(_event,item)=>item.setSavePath(config.download));value=true;
  }
  else if(request.op==='pdf-download'){
   const wc=browser.tabs.current().view.webContents;
   const button="document.querySelector('pdf-viewer')?.shadowRoot.querySelector('viewer-toolbar')?.shadowRoot.querySelector('viewer-download-controls')?.shadowRoot.querySelector('cr-icon-button')";
   let ready=false;
   for(let i=0;i<100;i++){
    const frame=wc.mainFrame.frames.find(f=>f.url.startsWith('chrome-extension:'));
    if(frame&&await frame.executeJavaScript(`!!(${button})`).catch(()=>false)){await frame.executeJavaScript(`(${button}).click();true`,true);ready=true;break;}
    await new Promise(resolve=>setTimeout(resolve,100));
   }
   if(!ready)throw Error('PDF toolbar not ready');value=true;
  }
  else if(request.op==='contents-count')value=webContents.getAllWebContents().length;
  else if(request.op==='read')value=await browser.tabs.read(request.tab);
  else if(request.op==='evaluate'){
   const wc=browser.tabs.items.find(t=>t.id===(request.tab??browser.tabs.active)).view.webContents;
   if(!wc.debugger.isAttached())wc.debugger.attach('1.3');
   const result=await wc.debugger.sendCommand('Runtime.evaluate',{expression:request.script,returnByValue:true,awaitPromise:true,userGesture:true});
   if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);value=result.result.value;
  }else if(request.op==='screenshot'){writeFileSync(request.path,(await browser.tabs.current().view.webContents.capturePage()).toPNG());value=true;}
  else if(request.op==='frames')value=browser.tabs.current().view.webContents.mainFrame.frames.map(frame=>({url:frame.url,name:frame.name}));
  else if(request.op==='quit'){await browser.close();send({id:request.id,value:true});app.exit();return;}
  else throw Error('Unsupported test command');send({id:request.id,value});
 }catch(error){send({id:request?.id,error:error.message});}});
}
void main().catch(error=>{process.stderr.write(error.stack+'\n');app.exit(1);});
