import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {offlineSession} from '../src/client/cloud-session';

it('bounds automatic backfill of a tool-heavy turn but lets the reader fetch more',async()=>{
 const app=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await app.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(8000);
  const threadId='01999999-1111-7111-8111-111111111111';
  const item=(i:number)=>({id:String(i),role:'assistant',kind:'agentMessage',text:'记录 '+i,timestamp:'2026-01-01T00:00:00Z'});
  const detail={...offlineSession({id:threadId,title:'自动回读'}),items:[item(5)],historyPage:{before:'5',hasMore:true}};
  let pages=0;
  await page.route('**/api/**',route=>{
   const {pathname,searchParams}=new URL(route.request().url());
   if(pathname.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:'head',detail}});
   if(pathname.endsWith('/history')){
    pages++;const i=Number(searchParams.get('before'))-1;
    return route.fulfill({json:{threadId,items:[item(i)],nextCursor:i>1?String(i):null,hasMore:i>1,observedAt:'now'}});
   }
   return route.fulfill({json:pathname.endsWith('/deliveries')?[]:{items:[],threadId}});
  });
  await page.goto('http://127.0.0.1:'+(app.httpServer!.address() as {port:number}).port+'/tests/fixtures/history-pages.html');
  await page.getByText('记录 3',{exact:true}).waitFor();
  const more=page.getByRole('button',{name:'加载更早消息',exact:true});
  await page.locator('.history-page-control').getByText(/加载更早消息|已到最早的消息/).waitFor();
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
  expect(pages).toBe(2);
  await more.click();
  await page.getByText('记录 2',{exact:true}).waitFor();
  expect(pages).toBe(3);
 }finally{await browser.close();await app.close();}
},30000);

it('loads older pages with retry/end states, preserves a visible anchor and keeps offline history bounded',async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(5000);
    const item=(n:number)=>({id:String(n),turnId:'turn',role:'assistant',kind:'agentMessage',text:`History message ${n}`,timestamp:null});
    const detail={...offlineSession({id:'01999999-1111-7111-8111-111111111111',title:'历史分页测试'}),items:Array.from({length:100},(_,n)=>item(n+101)),historyPage:{before:'101',hasMore:true},totalItems:200};
    detail.session.stateSource='native';
    let requests=0;let release!:()=>void;
    const held=new Promise<void>(resolve=>{release=resolve;});
    await page.route('**/api/**',async route=>{
      const path=new URL(route.request().url()).pathname;let value:unknown={};
      if(path.endsWith('/history')){
        requests++;if(requests===1){await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'synthetic retry'})});return;}
        await held;value={threadId:'01999999-1111-7111-8111-111111111111',items:Array.from({length:100},(_,n)=>item(n+1)),nextCursor:null,hasMore:false,observedAt:'now'};
      }else if(path.endsWith('/sync'))value={type:'snapshot',cursor:'recent',detail};
      else if(path.endsWith('/sidebar'))value={sections:[],total:1,loaded:1,partial:false,note:'',observedAt:'',preferences:{}};
      else if(path.endsWith('/bridge'))value={state:'unavailable',canSend:false,reason:'fixture'};
      else if(path.endsWith('/deliveries'))value=[];
      else if(path.endsWith('/interactions'))value={threadId:'01999999-1111-7111-8111-111111111111',items:[],questionHistory:[]};
      else if(path.endsWith('/queue'))value={threadId:'01999999-1111-7111-8111-111111111111',activeTurnId:null,canSteer:false,items:[]};
      else if(path.endsWith('/artifacts'))value={items:[]};
      else if(path.includes('/api/uw/'))value={threadId:'01999999-1111-7111-8111-111111111111',messages:[],tasks:[],canSend:false};
      await route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
    });
    await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/history-pages.html`);
    await page.getByText('History message 200',{exact:true}).waitFor();expect(requests).toBe(0);
    await page.getByRole('button',{name:'加载更早消息',exact:true}).click();
    await page.getByRole('button',{name:'重试加载更早消息',exact:true}).click();
    await page.getByText('正在加载更早消息…',{exact:true}).waitFor();
    await page.getByRole('textbox',{name:'给 Codex 会话 历史分页测试 发送消息'}).focus();
    const before=await page.evaluate(()=>{
      const viewport=document.querySelector<HTMLElement>('.main-body')!;
      const item=document.querySelector<HTMLElement>('[data-conversation-key="message:turn:101"]')!;
      viewport.scrollTop+=item.getBoundingClientRect().top-viewport.getBoundingClientRect().top-30;
      return {offset:item.getBoundingClientRect().top-viewport.getBoundingClientRect().top,body:document.scrollingElement!.scrollTop,focus:document.activeElement?.tagName};
    });
    release();await page.getByText('已到最早的消息',{exact:true}).waitFor();
    const after=await page.evaluate(()=>({offset:document.querySelector('[data-conversation-key="message:turn:101"]')!.getBoundingClientRect().top-document.querySelector('.main-body')!.getBoundingClientRect().top,body:document.scrollingElement!.scrollTop,focus:document.activeElement?.tagName}));
    expect(Math.abs(after.offset-before.offset)).toBeLessThan(2);expect(after.body).toBe(before.body);expect(after.focus).toBe(before.focus);expect(requests).toBe(2);
    expect(await page.locator('[data-conversation-key]').count()).toBe(200);
    const saved=await page.evaluate("import('/src/client/offline-sessions.ts').then(async module=>(await module.readOfflineSessionsPersistent())['01999999-1111-7111-8111-111111111111']?.items.length)");
    expect(saved).toBe(100);
  }finally{await browser.close();await server.close();}
},30000);
