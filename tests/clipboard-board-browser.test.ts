import {createServer as http} from 'node:http';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type Page} from 'playwright-core';
import sharp from 'sharp';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';

it('shares the five-item board between desktop and phone using real host storage without touching either system clipboard',async()=>{
 const root=mkdtempSync(join(tmpdir(),'board-')),store=new Store(join(root,'db.sqlite'));
 const app=createApp({store,dataDir:root,projectRoot:root,adapter:new CodexAdapter({codexHome:root}),credentialConfigured:false,
  token:'clipboard-test-token',runtime:{send:async()=>{throw Error('unused')},stop:async()=>{},close:async()=>{}}});
 let split:Buffer|undefined,resume:(()=>void)|undefined;
 const host=http((req,res)=>{
  if(split&&req.url?.includes('/clipboard/board/items/')){
   const contents=split;split=undefined;
   res.writeHead(200,{'Content-Length':contents.length,'Content-Type':'application/octet-stream'});
   res.write(contents.subarray(0,Math.ceil(contents.length/2)));resume=()=>res.end(contents.subarray(Math.ceil(contents.length/2)));return;
  }
  app(req,res);
 });
 await new Promise<void>(ok=>host.listen(0,'127.0.0.1',ok));
 const origin='http://127.0.0.1:'+(host.address() as {port:number}).port;
 const vite=await createServer({server:{host:'127.0.0.1',port:0,proxy:{'/api':{target:origin,changeOrigin:true,headers:{origin}}}},logLevel:'silent'});
 await vite.listen();
 const chrome=await chromium.launch({channel:'chrome'}),safari=await webkit.launch();
 const failures:string[]=[];
 async function open(page:Page){
  page.setDefaultTimeout(7000);page.on('pageerror',error=>failures.push(error.message));
  await page.addInitScript(()=>{
   const log:string[]=[];const record=(value:string)=>{log.push(value);document.body.dataset.copies=log.join('|')};
   Object.defineProperty(navigator,'clipboard',{value:{
    writeText:async(t:string)=>record(t),
    write:async([item]:ClipboardItem[])=>{
     if(document.body.dataset.deny)throw new DOMException('Denied','NotAllowedError');
     if(item.types.includes('image/png')){
      const blob=await item.getType('image/png');
      document.body.dataset.png=btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
      record('png:'+blob.size);
     }
     else {
      if(item.types.includes('text/html'))document.body.dataset.fragment=await (await item.getType('text/html')).text();
      record(await (await item.getType('text/plain')).text());
     }
    },
   }});
  });
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/clipboard.html');
  await page.addStyleTag({path:join(process.cwd(),'src/client/interface-theme.css')});
  await page.evaluate(()=>{
   document.documentElement.dataset.townScenery='classic';
   document.documentElement.style.setProperty('--focus-ring','#dee4ef');
  });
  await page.getByRole('button',{name:'跨设备剪贴板'}).click();
  const editor=page.locator('.cb-compose textarea');
  await editor.click();
  await editor.press('ArrowLeft');
  expect(await editor.evaluate(el=>{
   const field=getComputedStyle(el),wrap=getComputedStyle(el.parentElement!);
   return [field.outlineStyle,field.boxShadow,field.borderWidth,wrap.boxShadow,wrap.borderRightWidth,wrap.borderBottomWidth,wrap.borderLeftWidth,wrap.borderTopWidth];
  })).toEqual(['none','none','0px','none','0px','0px','0px','1px']);
 }
 try{
  const desktop=await chrome.newPage({viewport:{width:1152,height:800}});
  const phone=await safari.newPage({hasTouch:true,isMobile:true,viewport:{width:390,height:844}});
  const originals:string[]=[];
  phone.on('request',request=>{if(request.url().includes('/clipboard/board/items/'))originals.push(request.url());});
  await Promise.all([open(desktop),open(phone)]);
  await desktop.getByText('还没有内容',{exact:false}).waitFor();
  const field=desktop.getByLabel('剪贴板输入栏'),submit=desktop.locator('.cb-send');
  for(let n=1;n<=4;n++){
   await field.fill('周末行程 '+n);await submit.click();
   await desktop.getByText('周末行程 '+n,{exact:true}).waitFor();
  }
  const png=await sharp({create:{width:100,height:120,channels:3,background:'#225bee'}}).png().toBuffer();
  await field.fill('上海周末安排');
  await desktop.locator('input[type=file]').first().setInputFiles([
    {name:'上博.png',mimeType:'image/png',buffer:png},
    {name:'周末.txt',mimeType:'text/plain',buffer:Buffer.from('下午两点')},
  ]);
  await desktop.getByText('发送 3 条').click();
  const names=(p:Page)=>p.locator('.cb-row strong').allTextContents();
  const expected=['上海周末安排','上博.png','周末.txt','周末行程 4','周末行程 3'];
  await expect.poll(()=>names(desktop)).toEqual(expected);
  await phone.getByLabel('刷新剪贴板').click();await expect.poll(()=>names(phone)).toEqual(expected);
  expect(await phone.locator('.cb-list li button').count()).toBe(5);
  expect(await phone.getByRole('button',{name:/查看和管理|保存|删除/}).count()).toBe(0);
  expect(await phone.locator('.cb-badge img').getAttribute('src')).toMatch(/^data:image\/jpeg;base64,/);
  expect(originals).toHaveLength(0);
  // An interrupted transfer must leave the clipboard unchanged and allow retry.
  let release!:()=>void;
  const paused=new Promise<void>(resolve=>{release=resolve;});
  const path='**/api/clipboard/board/items/*';
  await phone.route(path,async route=>{await paused;await route.abort().catch(()=>{});},{times:1});
  await phone.locator('.cb-row').nth(2).click();
  await phone.getByRole('progressbar').waitFor();await expect.poll(()=>originals.length).toBe(1);
  await phone.getByText('取消',{exact:true}).click();release();
  await phone.getByRole('progressbar').waitFor({state:'hidden'});
  expect(await phone.locator('body').getAttribute('data-copies')).toBeNull();
  for(const page of [phone,desktop]){
   expect(await page.locator('.cb-panel').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
   if(process.env.BOARD_SHOTS)await page.screenshot({path:join(process.env.BOARD_SHOTS,page===phone?'mobile.png':'desktop.png')});
   const rows=page.locator('.cb-row');
   await rows.nth(0).click();await rows.nth(0).locator('.cb-ok').waitFor();
   expect(await rows.nth(0).evaluate(el=>getComputedStyle(el,'::before').backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
   if(page===desktop)split=png;
   await rows.nth(1).click();
   if(page===desktop){
    const bar=desktop.getByRole('progressbar');
    await expect.poll(()=>bar.getAttribute('aria-valuenow')).toBe('50');
    expect(await rows.nth(1).evaluate(el=>el.style.getPropertyValue('--cb-fill'))).toBe('50%');
    expect(await rows.nth(1).locator('.cb-ok').count()).toBe(0);
    expect(await desktop.locator('body').getAttribute('data-copies')).toBe('上海周末安排');
    await expect.poll(()=>rows.nth(1).evaluate(el=>getComputedStyle(el,'::before').transform)).toMatch(/^matrix\(0\.5,/);
    if(process.env.BOARD_SHOTS)await desktop.locator('.cb-panel').screenshot({path:join(process.env.BOARD_SHOTS,'progress.png')});
    resume!();
   }
   await rows.nth(1).locator('.cb-ok').waitFor();
   expect(await page.locator('body').getAttribute('data-png')).toBe(png.toString('base64'));
   await rows.nth(2).click();await rows.nth(2).locator('.cb-ok').waitFor();
   await expect.poll(()=>page.locator('body').getAttribute('data-copies')).toMatch(/^上海周末安排\|png:[1-9]\d*\|周末.txt$/);
   expect(await page.evaluate(`import('/src/client/draft-clipboard-data.ts').then(module=>
    module.copiedDraft(document.body.dataset.fragment)?.files[0].text())`)).toBe('下午两点');
   await page.getByLabel('剪贴板输入栏').evaluate(el=>{
    const data=new DataTransfer();
    data.setData('text/html',document.body.dataset.fragment||'');
    const event=new Event('paste',{bubbles:true,cancelable:true});
    Object.defineProperty(event,'clipboardData',{value:data});
    el.dispatchEvent(event);
   });
   const pasted=page.locator('.cb-chips button');
   await pasted.waitFor();expect(await pasted.textContent()).toBe('周末.txt');await pasted.click();
   expect(await names(page)).toEqual(expected);
  }
  expect(originals).toHaveLength(3);
  await phone.route(path,route=>route.fulfill({status:503,body:'{}'}),{times:1});
  await phone.locator('.cb-row').nth(1).click();
  await phone.getByRole('alert').waitFor();
  expect(originals).toHaveLength(4);
  expect(await names(phone)).toEqual(expected);
  expect(await phone.getByText(/保存/).count()).toBe(0);
  expect(await phone.locator('.cb-ok').count()).toBe(0);
  await phone.locator('.cb-row').nth(1).click();await phone.locator('.cb-ok').waitFor();
  await desktop.evaluate(()=>{document.body.dataset.deny='1';});
  await desktop.locator('.cb-row').nth(1).click();
  await desktop.getByRole('alert').waitFor();
  expect(await desktop.getByRole('alert').textContent()).toContain('写入');
  expect(await desktop.locator('.cb-ok,.cb-detail').count()).toBe(0);
  await desktop.evaluate(()=>{delete document.body.dataset.deny;});
  // The native path hands the original bytes to the foreground device. Keep
  // the row pending until the desktop confirms the clipboard commit.
  await desktop.evaluate(()=>{
   window.cloustraClipboardFile={begin:()=>{
    if(!navigator.userActivation.isActive)throw Error('missing gesture');
    return (name,bytes)=>new Promise<void>(resolve=>{
     document.body.dataset.staged=name+' '+new TextDecoder().decode(bytes);
     window.addEventListener('commit-copy',()=>resolve(),{once:true});
    });
   }};
  });
  const fileRow=desktop.locator('.cb-row').nth(2);
  await fileRow.click();
  await expect.poll(()=>desktop.locator('body').getAttribute('data-staged')).toBe('周末.txt 下午两点');
  expect(await desktop.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('99');
  expect(await fileRow.locator('.cb-ok').count()).toBe(0);
  await desktop.evaluate(()=>window.dispatchEvent(new Event('commit-copy')));
  await fileRow.locator('.cb-ok').waitFor();
  const longText='行程'.repeat(800)+'全文结束';
  await field.fill(longText);await submit.click();
  await desktop.locator('.cb-row').first().filter({hasText:'行程行程'}).click();
  await expect.poll(()=>desktop.locator('body').getAttribute('data-copies')).toMatch(new RegExp(longText+'$'));
  await phone.getByLabel('刷新剪贴板').click();
  await phone.locator('.cb-row').first().filter({hasText:'行程行程'}).waitFor();
  await phone.locator('.cb-clear').click();await phone.getByText('确认删除').click();
  await phone.getByText('还没有内容',{exact:false}).waitFor();
  await desktop.route('**/api/clipboard/board/text',r=>r.fulfill({status:503,body:'{"error":"稍后重试"}'}));
  await field.fill('保留草稿');await submit.click();await desktop.getByRole('alert').waitFor();
  expect(await field.inputValue()).toBe('保留草稿');
  await desktop.getByLabel('刷新剪贴板').click();await expect.poll(()=>names(desktop)).toEqual(await names(phone));
  expect(failures).toEqual([]);
 }finally{
  await Promise.all([chrome.close(),safari.close(),vite.close()]);host.closeAllConnections();host.close();
  await app.locals.directManager.close();await app.locals.closeUploadTransfers();store.close();rmSync(root,{recursive:true,force:true});
 }
},60000);
