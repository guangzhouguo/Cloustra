import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {wordProjectionAssetHeaders} from '../src/server/word-projection-assets';
const computer='/computers/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',framePath='/tools/word-projection/1/';
for(const [name,engine]of [['Chrome',chromium],['WebKit',webkit]]as const)it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: paired parent bridge preserves local input across delayed writes and clears on revoke`,async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(7000);
  await page.addInitScript(()=>{(window as any).__bridgeMessages=[];window.addEventListener('message',event=>{(window as any).__bridgeMessages.push({origin:event.origin,type:event.data?.type,channel:event.data?.channel});});if(window===window.parent)return;const original=window.addEventListener.bind(window);let dropped=false;window.addEventListener=((type:string,listener:EventListenerOrEventListenerObject,options?:boolean|AddEventListenerOptions)=>{if(type!=='message'||typeof listener!=='function')return original(type,listener,options);original(type,event=>{const message=event as MessageEvent;if(!dropped&&message.data?.channel==='butler-word-projection-v1'&&message.data.type==='init'){dropped=true;return;}listener(event);},options);}) as typeof window.addEventListener;});
  let revision=0,text='手机编辑测试',writes=0,writeResponses=0,delayNextPoll=false,pollCaptured=false,rejectNextWrite=false;let releasePoll:(()=>void)|undefined;const receipts=new Map<string,unknown>(),errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const snapshot=()=>({fileId:'fixture-word',name:'测试.docx',revision:String(revision).padStart(64,'0'),blocks:[{id:'p:0011AA02',text,editable:true,align:'left',heading:false,spans:[{text}]}],layout:[{type:'paragraph',id:'p:0011AA02'}]});
  await page.route('**'+framePath+'*',async route=>{const file=new URL(route.request().url()).pathname.split('/').pop()!;if(file==='app.js')await new Promise(r=>setTimeout(r,100));return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html',headers:file==='index.html'?wordProjectionAssetHeaders(framePath+file)!:{},body:readFileSync(new URL('../public'+framePath+file,import.meta.url))});});
  await page.route('**/api/**',async route=>{
   const request=route.request(),url=new URL(request.url()),path=url.pathname.replace(computer,'');
   if(path==='/api/bootstrap')return route.fulfill({contentType:'application/json',body:JSON.stringify({csrfToken:'fixture',applications:[],sessions:[],messages:[],tasks:[]})});
   if(path==='/api/experiments/word-projection'){const body=JSON.stringify(delayNextPoll?snapshot():url.searchParams.get('since')===snapshot().revision?{unchanged:true,revision:snapshot().revision}:snapshot());if(delayNextPoll){delayNextPoll=false;pollCaptured=true;await new Promise<void>(resolve=>{releasePoll=resolve;});}return route.fulfill({contentType:'application/json',body});}
   if(path.endsWith('/word-projection/operations')){
    expect(request.headers()['x-butler-token']).toBe('fixture');const body=request.postDataJSON();if(rejectNextWrite){rejectNextWrite=false;return route.fulfill({status:422,contentType:'application/json',body:JSON.stringify({error:'上次写回状态不确定，请核对 Mac 测试文件；本编号不会再次执行。'})});}let result=receipts.get(body.requestId);
    if(!result){const op=body.operations[0];expect(op.beforeHash).toBe(createHash('sha256').update(text).digest('hex'));const points=Array.from(text);points.splice(op.start,op.deleteCount,...Array.from(op.insertText as string));text=points.join('');revision++;writes++;result=snapshot();receipts.set(body.requestId,result);}
    await new Promise(r=>setTimeout(r,750));writeResponses++;return route.fulfill({contentType:'application/json',body:JSON.stringify(result)});
   }
   return route.fulfill({status:404,body:'{}'});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address()as{port:number}).port}/tests/fixtures/word-projection.html`);
  const frame=page.frameLocator('iframe[title="Word 投影实验"]'),paragraph=frame.getByRole('textbox');
  try{await paragraph.waitFor();}catch(error){console.error(JSON.stringify({errors,frames:await Promise.all(page.frames().map(async f=>({url:f.url(),messages:await f.evaluate(()=>(window as any).__bridgeMessages),scripts:await f.evaluate(()=>performance.getEntriesByType('resource').map(v=>v.name)),text:await f.locator('body').innerText().catch(()=>'<unreadable>')})))}));throw error;}
  await paragraph.fill('第一批😀');await expect.poll(()=>writes).toBe(1);await paragraph.fill('第一批😀，继续输入');expect(await paragraph.innerText()).toBe('第一批😀，继续输入');
  await expect.poll(()=>text,{timeout:8000}).toBe('第一批😀，继续输入');await expect.poll(()=>frame.locator('html').getAttribute('data-sync-state'),{timeout:8000}).toBe('saved');expect(writes).toBe(2);
  delayNextPoll=true;await expect.poll(()=>pollCaptured).toBe(true);await paragraph.fill('迟到轮询期间发送');await expect.poll(()=>writes).toBe(3);await paragraph.fill('迟到轮询期间发送，继续输入');await expect.poll(()=>writeResponses,{timeout:8000}).toBe(3);releasePoll!();await expect.poll(()=>text,{timeout:8000}).toBe('迟到轮询期间发送，继续输入');await expect.poll(()=>frame.locator('html').getAttribute('data-sync-state'),{timeout:8000}).toBe('saved');expect(writes).toBe(4);
  rejectNextWrite=true;await paragraph.fill('需要人工核对的草稿');await frame.getByRole('button',{name:'核对 Mac 当前内容',exact:true}).click();await frame.getByRole('button',{name:'采用 Mac 内容',exact:true}).click();await paragraph.blur();await expect.poll(()=>paragraph.innerText()).toBe('迟到轮询期间发送，继续输入');expect(writes).toBe(4);
  expect(await frame.locator('body').evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('/computers/')))).toBe(true);
  await paragraph.fill('重连前尚未提交');await page.getByRole('button',{name:'模拟连接重建',exact:true}).click();expect(await page.locator('iframe').count()).toBe(1);
  await expect.poll(()=>text,{timeout:8000}).toBe('重连前尚未提交');await expect.poll(()=>frame.locator('html').getAttribute('data-sync-state'),{timeout:8000}).toBe('saved');
  await page.getByRole('button',{name:'撤销测试连接',exact:true}).click();await expect.poll(()=>page.locator('iframe').count()).toBe(0);
  expect(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.includes('word-projection-v1:')))).toBe(false);expect(errors).toEqual([]);
 }finally{await browser.close();await server.close();}
},45000);
