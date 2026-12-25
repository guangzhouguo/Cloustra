import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type Locator} from 'playwright-core';
import type {CodexInteraction} from '../src/shared/codex-interactions';

async function reachable(locator:Locator){
 return locator.evaluate(element=>{
  const rect=element.getBoundingClientRect();
  const hit=element.ownerDocument.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
  return !!hit&&(hit===element||element.contains(hit));
 });
}
for(const engine of ['chrome','webkit'] as const)it(`${engine}: inline questions and queue remain reachable through one panel scroll on desktop and mobile`,async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=engine==='chrome'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch({headless:true});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(5000);
  const question:CodexInteraction={id:'async:question',threadId:'inline-test',turnId:'turn',sourceItemId:'request',kind:'question',state:'unanswered',canIgnore:true,title:'等待你的回答',blocking:false,questions:[{id:'location',header:'位置',question:'将修改后的文件保存到哪里？',isOther:true,isSecret:false,options:[{label:'当前目录',description:'保留原文件位置'},{label:'新目录',description:'选择其他保存位置'}]}]};
  question.questions!.push({id:'name',header:'',question:'文件名？',isOther:false,isSecret:false,options:null});
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   const response=path.endsWith('/interactions')?{threadId:'inline-test',items:[],questionHistory:[question]}:path.endsWith('/queue')?{threadId:'inline-test',activeTurnId:'turn',canSteer:true,items:[{id:'queued',text:'继续处理后续内容',imageCount:0,revision:'r',owned:true,canSteer:true,canDelete:true}]}:{};
   await route.fulfill({json:response});
  });
  for(const viewport of [{width:1440,height:900},{width:1080,height:600},{width:390,height:844},{width:390,height:430}]){
   await page.setViewportSize(viewport);
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/inline-interactions.html`);
   if(viewport.width===390&&viewport.height===430)await page.evaluate(()=>{document.documentElement.dataset.mobileKeyboard='true';});
   await page.evaluate(()=>{document.documentElement.dataset.interfaceTheme=innerWidth<500?'classic':'navigator';});
   const host=page.locator('.codex-inline-queue-host');
   await page.getByRole('article',{name:'等待你的回答'}).waitFor();
   const firstChoice=page.getByRole('button',{name:'当前目录',exact:false});
   // A single scroll surface must expose the form, not an independently clipped
   // percentage-height child hidden behind the ignore toolbar.
   await host.evaluate(element=>{
    const choice=element.querySelector('.codex-choice-options button')!;
    element.scrollTop+=choice.getBoundingClientRect().top-element.getBoundingClientRect().top-20;
   });
   expect(await reachable(firstChoice),`question is clipped at ${viewport.width}x${viewport.height}`).toBe(true);
   expect(await page.getByRole('button',{name:'提交选择',exact:true}).count()).toBe(0);
   await firstChoice.click();
   const selected=host.locator('button[aria-pressed="true"]');
   expect(await selected.count()).toBe(1);
   expect(await selected.evaluate(el=>Number(getComputedStyle(el.querySelector('strong')!).fontWeight))).toBeGreaterThanOrEqual(700);
   expect(await selected.locator('svg:visible').count()).toBe(1);
   await host.getByRole('button',{name:'其他',exact:true}).click();
   expect(await firstChoice.getAttribute('aria-pressed')).toBe('false');
   expect(await firstChoice.locator('svg:visible').count()).toBe(0);
   expect(await selected.innerText()).toBe('其他');
   expect(await selected.locator('svg:visible').count()).toBe(1);
   const receipt=page.locator('.message.user .message-bubble');
   expect(await receipt.locator('dt').allTextContents()).toEqual(['要保存到哪里？','要导出哪些格式？','完成后如何提醒？']);
   expect(await receipt.locator('dd').allTextContents()).toEqual(['项目文件夹','PDF 和 Markdown，保留原始排版','只在应用内通知']);
   expect(await receipt.locator('dd svg:visible').count()).toBe(3);
   expect(await receipt.locator('dd p').evaluateAll(nodes=>nodes.map(n=>Number(getComputedStyle(n).fontWeight)))).toEqual([700,700,700]);
   expect(await receipt.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
   await host.evaluate(element=>{element.scrollTop=element.scrollHeight;});
   expect(await reachable(page.getByRole('button',{name:'立即发送',exact:true})),`queue actions must remain accessible at ${viewport.width}x${viewport.height}`).toBe(true);
   expect(await reachable(page.getByRole('textbox',{name:'主会话消息'})),'composer must stay in the viewport').toBe(true);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
 }finally{await browser.close();await server.close();}
},45000);
