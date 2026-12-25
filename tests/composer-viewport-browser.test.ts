import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {existsSync} from 'node:fs';
for(const [name,engine] of [[process.platform==='win32'?'Edge':'Chrome',chromium],['WebKit',webkit]] as const){
 it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: resizes a long draft when only the visual viewport changes without moving focus or the caret`,async()=>{
  const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();const browser=await engine.launch({headless:true,...(engine===chromium?{channel:process.platform==='win32'?'msedge':'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(5000);page.setDefaultNavigationTimeout(15000);
   await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/composer-viewport.html`);
   const input=page.getByRole('textbox',{name:'消息草稿',exact:true});
   const before=await input.boundingBox();await input.click();
   await expect.poll(async()=>(await input.boundingBox())!.y).toBe(before!.y);
   const viewport=async(height:number,offsetTop=0)=>{
    await page.evaluate(({height,offsetTop})=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:height},offsetTop:{configurable:true,value:offsetTop}});visualViewport!.dispatchEvent(new Event('resize'));},{height,offsetTop});
    await page.waitForFunction(height=>document.documentElement.style.getPropertyValue('--mobile-viewport-height')===`${height}px`,height);
   };
   await viewport(430,64);
   const text='第一行输入草稿\n第二行继续输入\n第三行继续输入\n第四行继续输入\n第五行继续输入\n第六行完成输入';await input.fill(text);
   await expect.poll(()=>input.evaluate(element=>element.getBoundingClientRect().height)).toBe(92);
   await input.evaluate(element=>(element as HTMLTextAreaElement).setSelectionRange(7,7));
   for(const height of [844,430,844]){
    await viewport(height,height===430?64:0);
    await expect.poll(()=>input.evaluate(element=>element.getBoundingClientRect().height)).toBe(height===430?92:116);
    expect(await input.evaluate(element=>{const input=element as HTMLTextAreaElement;return{focused:document.activeElement===input,start:input.selectionStart,end:input.selectionEnd,text:input.value,rootScroll:document.scrollingElement!.scrollTop};})).toEqual({focused:true,start:7,end:7,text,rootScroll:0});
    expect(await page.getByRole('button',{name:'发送',exact:true}).evaluate((element,bounds)=>{const r=element.getBoundingClientRect();return r.top>=bounds.top&&r.bottom<=bounds.bottom&&element.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));},{top:height===430?64:0,bottom:height+(height===430?64:0)})).toBe(true);
   }
   await input.fill('');await expect.poll(()=>input.evaluate(element=>element.getBoundingClientRect().height)).toBe(44);
  }finally{await browser.close();await server.close();}
 },30000);
}
