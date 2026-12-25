import {it,expect} from 'vitest';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium,type Page} from 'playwright-core';

async function fixture(mode:'supported'|'unsupported'|'text-only'|'pending'|'error'='supported'){
 const server=createServer(async(req,res)=>{
  if(req.url==='/panel'){
   try{res.setHeader('Content-Type','text/html');res.end(await readFile('diagnostics/uw-ordinary-chat/panel.html'));}
   catch{res.statusCode=404;res.end('Panel missing');}return;
  }
  res.setHeader('Content-Type','text/html');res.end(`<!doctype html><meta charset="utf-8"><iframe title="probe" src="/panel"></iframe><script>
window.calls=[];window.init=null;window.mode=${JSON.stringify(mode)};
window.addEventListener('message',e=>{if(e.source!==document.querySelector('iframe').contentWindow)return;const m=e.data;window.calls.push(m);if(m.method==='ui/initialize'){window.init=m;if(window.mode==='pending')return;answerInit();}else if(m.method==='ui/message'&&window.mode!=='pending'){e.source.postMessage({jsonrpc:'2.0',id:m.id,...(window.mode==='error'?{error:{code:-32000,message:'SECRET_HOST_ERROR'}}:{result:{}})},'*');}});
window.answerInit=()=>{const f=document.querySelector('iframe');f.contentWindow.postMessage({jsonrpc:'2.0',id:window.init.id,result:{protocolVersion:'2026-01-26',hostInfo:{name:'chatgpt',version:'fixture'},hostContext:{platform:'desktop',toolInfo:{secret:'SECRET_METADATA'}},hostCapabilities:window.mode==='unsupported'?{}:{message:{text:{}},...(window.mode==='text-only'?{}:{experimental:{'openai/message':{}}})}}},'*');};
window.reloadProbe=()=>document.querySelector('iframe').contentWindow.location.reload();
</script>`);
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:390,height:844}});
 page.setDefaultTimeout(3000);const url=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 await page.goto(url);const frame=page.frameLocator('iframe[title="probe"]');
 return {page,frame,url,close:async()=>{await browser.close();await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}};
}
const sent=(page:Page)=>page.evaluate(()=>((window as any).calls as any[]).filter(c=>c.method==='ui/message'));

it('initializes without sending and keeps a single explicit creation pending until real native readback',async()=>{
 const f=await fixture();try{
  const button=f.frame.getByRole('button',{name:'创建一次测试会话',exact:true});await expect.poll(()=>button.isEnabled()).toBe(true);
  expect(await sent(f.page)).toEqual([]);expect(await f.frame.locator('body').innerText()).not.toContain('SECRET_METADATA');
  const marker=await f.frame.getByLabel('本次验证标记').inputValue();expect(marker).toMatch(/^【UW Chat 宿主验证 [a-f0-9-]{36}】$/);
  await button.click();await expect.poll(()=>sent(f.page).then(a=>a.length)).toBe(1);
  const [request]=await sent(f.page);expect(request.params).toEqual({role:'user',content:[{type:'text',text:marker+'\n这是 UW 原生普通聊天接入的独立验证，请只回复“UW Chat 验证收到”。'}],_meta:{'openai/message':{target:'new'}}});
  await f.frame.getByRole('status').filter({hasText:'待核对'}).waitFor();expect(await button.isDisabled()).toBe(true);
  await f.page.evaluate(()=>{(window as any).reloadProbe();});
  await f.frame.getByRole('status').filter({hasText:'待核对'}).waitFor();expect(await button.isDisabled()).toBe(true);expect(await sent(f.page)).toHaveLength(1);
  expect(await f.frame.locator('body').evaluate(el=>el.scrollWidth<=window.innerWidth)).toBe(true);
 }finally{await f.close();}
},15000);

it('ignores forged child-window and wrong-ID replies and rejects missing host messaging capability',async()=>{
 const f=await fixture('pending');try{
  const button=f.frame.getByRole('button',{name:'创建一次测试会话',exact:true});await expect.poll(()=>f.page.evaluate(()=>!!(window as any).init)).toBe(true);
  await f.page.evaluate(()=>{
   const w=document.querySelector('iframe')!.contentWindow!,id=(window as any).init.id,result={protocolVersion:'2026-01-26',hostInfo:{name:'chatgpt'},hostContext:{platform:'desktop'},hostCapabilities:{message:{text:{}}}};
   w.postMessage({jsonrpc:'2.0',id:'wrong-id',result},'*');
   const other=document.createElement('iframe');document.body.append(other);const script=other.contentDocument!.createElement('script');script.textContent=`parent.document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify({jsonrpc:'2.0',id,result})},'*')`;other.contentDocument!.body.append(script);
  });
  expect(await button.isDisabled()).toBe(true);expect(await sent(f.page)).toEqual([]);
  await f.page.evaluate(()=>{(window as any).mode='unsupported';(window as any).answerInit();});
  await f.frame.getByRole('status').filter({hasText:'不支持'}).waitFor();expect(await button.isDisabled()).toBe(true);
 }finally{await f.close();}
},15000);

it('does not retry after host errors or timeouts and revokes readiness when host context changes',async()=>{
 const f=await fixture('error');try{
  const button=f.frame.getByRole('button',{name:'创建一次测试会话',exact:true});await expect.poll(()=>button.isEnabled()).toBe(true);await button.click();
  await f.frame.getByRole('status').filter({hasText:'宿主未确认结果'}).waitFor();expect(await f.frame.locator('body').innerText()).not.toContain('SECRET_HOST_ERROR');
  await f.page.evaluate(()=>{(window as any).reloadProbe();});await f.frame.getByRole('status').filter({hasText:'待核对'}).waitFor();expect(await sent(f.page)).toHaveLength(1);
  await f.frame.getByRole('button',{name:'开始另一次独立测试',exact:true}).click();await expect.poll(()=>button.isEnabled()).toBe(true);
  await f.page.clock.install();await f.page.evaluate(()=>{(window as any).mode='pending';});await button.click();await expect.poll(()=>sent(f.page).then(calls=>calls.length)).toBe(2);await f.page.clock.runFor(31000);
  await f.frame.getByRole('status').filter({hasText:'待核对'}).waitFor();expect(await sent(f.page)).toHaveLength(2);expect(await button.isDisabled()).toBe(true);
  await f.frame.getByRole('button',{name:'开始另一次独立测试',exact:true}).click();await expect.poll(()=>button.isEnabled()).toBe(true);
  await f.page.evaluate(()=>document.querySelector('iframe')!.contentWindow!.postMessage({jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params:{hostContext:{platform:'desktop'}}},'*'));
  await f.frame.getByRole('status').filter({hasText:'上下文已变化'}).waitFor();
  expect(await button.isDisabled()).toBe(true);expect(await sent(f.page)).toHaveLength(2);
 }finally{await f.close();}
},15000);

it('does not offer creation in a standalone ordinary webpage',async()=>{
 const f=await fixture();try{await f.page.goto(f.url+'/panel');await f.page.getByRole('status').filter({hasText:'不支持'}).waitFor();expect(await f.page.getByRole('button',{name:'创建一次测试会话',exact:true}).isDisabled()).toBe(true);}finally{await f.close();}
},15000);

it('does not send to a text-only host that could ignore the new-conversation target',async()=>{
 const f=await fixture('text-only');try{
  await f.frame.getByRole('status').filter({hasText:'不支持'}).waitFor();
  expect(await f.frame.getByRole('button',{name:'创建一次测试会话',exact:true}).isDisabled()).toBe(true);expect(await sent(f.page)).toEqual([]);
 }finally{await f.close();}
},15000);
