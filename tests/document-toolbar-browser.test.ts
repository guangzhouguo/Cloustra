import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {existsSync} from 'node:fs';
import sharp from 'sharp';

const thread='11111111-1111-4111-8111-111111111111',id='22222222-2222-4222-8222-222222222222',base=`/api/uw/codex/sessions/${thread}/documents/${id}`;
for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const){
 for(const scenario of ['navigation','return from text editing'] as const)it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: keeps drawing tools reachable during ${scenario}`,async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});page.setDefaultTimeout(5000);
   const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
   const image=await sharp({create:{width:842,height:595,channels:3,background:'#ffffff'}}).png().toBuffer();
   let offline=false;
   await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path===base&&offline)return route.abort('failed');
    if(path.endsWith('/image'))return route.fulfill({contentType:'image/png',body:image});
    let body:unknown={id,threadId:thread,name:'six-page-document.pdf',kind:'pdf',revision:0,pageCount:6,inkVersion:1,documentFormat:'ink-v1',ink:{version:1,objects:[]},marks:[],comments:[],sourcePath:'/fixture.pdf',downloadUrl:base+'/download?revision=0'};
    if(path.endsWith('/page-sizes'))body={pages:Array.from({length:6},(_,i)=>({page:i+1,width:842,height:595}))};
    if(/\/pages\/\d+$/.test(path)){const number=Number(path.split('/').at(-1));body={page:number,width:842,height:595,blocks:[{id:'text-1',text:'用于聚焦与切换的文字块',fontSize:14,rect:{x:.1,y:.1,width:.8,height:.1}}],imageUrl:base+`${path.includes('/background/')?'/background':''}/pages/${number}/image?revision=0`};}
    return route.fulfill({contentType:'application/json',body:JSON.stringify(body)});
   });
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/document-toolbar.html`);
   const open=async()=>{await page.getByRole('button',{name:'打开文档',exact:true}).click();await page.getByRole('navigation',{name:'文档工具',exact:true}).waitFor();};
   const coreVisible=async()=>{
    for(const label of ['浏览','自由画笔','高亮']){
     const button=page.getByRole('button',{name:label,exact:true});
     const visible=await button.evaluate(element=>{const r=element.getBoundingClientRect(),bar=element.closest('.uw-document-toolbar')!.getBoundingClientRect();return r.width>0&&r.left>=bar.left&&r.right<=bar.right&&element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));});if(!visible)console.error('toolbar geometry',await button.evaluate(element=>{const r=element.getBoundingClientRect(),ancestors=[];for(let node:HTMLElement|null=element as HTMLElement;node;node=node.parentElement)ancestors.push({tag:node.tagName,cls:node.className,scrollLeft:node.scrollLeft,scrollWidth:node.scrollWidth,clientWidth:node.clientWidth,rect:node.getBoundingClientRect().toJSON()});return {rect:r.toJSON(),hit:document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.outerHTML.slice(0,250),ancestors};}));expect(visible,label+' must stay visible without scrolling back').toBe(true);
    }
   };
   await open();
   for(const width of [390,320,820]){
    await page.setViewportSize({width,height:844});
    if(scenario==='navigation')await page.getByLabel('缩放',{exact:true}).scrollIntoViewIfNeeded();await coreVisible();
    if(scenario==='return from text editing'){
     await page.getByRole('button',{name:'编辑文字',exact:true}).click();await page.getByRole('textbox',{name:'第 1 页文字块 1',exact:true}).focus();
     await page.evaluate(()=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:430},offsetTop:{configurable:true,value:64}});visualViewport!.dispatchEvent(new Event('resize'));});
     await page.waitForFunction(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-height')==='430px');
     await page.getByRole('button',{name:'浏览与批注',exact:true}).click();
     await page.evaluate(()=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:844},offsetTop:{configurable:true,value:0}});visualViewport!.dispatchEvent(new Event('resize'));});
     await page.waitForFunction(()=>document.documentElement.style.getPropertyValue('--mobile-viewport-height')==='844px');await coreVisible();
     await page.locator('[data-document-page="1"] img').waitFor();
    }
    await page.getByRole('button',{name:'自由画笔',exact:true}).click();
    expect(await page.getByRole('button',{name:'自由画笔',exact:true}).getAttribute('aria-pressed')).toBe('true');
    await page.getByLabel('缩放',{exact:true}).selectOption('150');await coreVisible();
    await page.getByRole('button',{name:'专注书写',exact:true}).click();await coreVisible();await page.getByRole('button',{name:'完成书写',exact:true}).click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   }
   await page.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();offline=true;
   // Local reads now fail quietly. Verify that the cached six-page document
   // actually remains usable after the network read fails.
   const failed=page.waitForEvent('requestfailed',request=>new URL(request.url()).pathname===base);
   await open();await failed;
   await page.getByText('six-page-document.pdf',{exact:true}).waitFor();
   await page.locator('[data-document-page="1"] img').waitFor();
   await coreVisible();
   expect(errors).toEqual([]);
  }finally{await browser.close();await server.close();}
 },45000);
}
