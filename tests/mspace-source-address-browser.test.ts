import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it('exposes the precise host path by mouse or touch, keeps long paths onscreen and only copies on demand',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
 await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  for(const mobile of [false,true]){
   const page=await browser.newPage({hasTouch:mobile,isMobile:mobile,viewport:mobile?{width:320,height:510}:{width:1000,height:720}});
   page.setDefaultTimeout(6500);
   const sourcePath=mobile?'/Volumes/我的项目/研究 结果/'+'未命名文档'.repeat(29)+'.txt':'D:\\工作 区\\论文 #1\\结果.txt';
   const doc={threadId:'11111111-1111-4111-8111-111111111111',id:'22222222-2222-4222-8222-222222222222',kind:'file',pageCount:0,revision:0,name:'结果.txt',sourceNotDownloaded:true,sourcePath};
   await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async(text:string)=>{(window as any).copied=text;}}}));
   await page.route('**/api/**',route=>route.fulfill({json:{items:[doc]}}));
   await page.goto('http://127.0.0.1:'+(server.httpServer!.address() as {port:number}).port+'/tests/fixtures/file-manager.html');
   await page.getByRole('button',{name:'打开 M 空间',exact:true}).click();
   const card=page.locator('.magic-space-card-open').first();
   await card.waitFor();
   expect(await page.locator('.magic-space-source-note').count()).toBe(0);
   expect(await page.locator('.magic-space-cloud-note').textContent()).toContain('未下载');
   if(mobile){
    const box=(await card.boundingBox())!;
    const session=await page.context().newCDPSession(page);
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+30,y:box.y+28}]});
    await page.getByRole('menu').waitFor();
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   }else await card.click({button:'right'});
   const menu=page.getByRole('menu',{name:'结果.txt 的文件操作'});
   await menu.waitFor();
   expect(await menu.locator('bdi').textContent()).toBe(sourcePath);
   expect(await page.evaluate(()=>(window as any).copied)).toBeUndefined();
   expect(await menu.evaluate(node=>{
    const b=node.getBoundingClientRect();
    return b.top>=0&&b.left>=0&&b.bottom<=innerHeight&&b.right<=innerWidth&&node.scrollWidth<=node.clientWidth;
   })).toBe(true);
   await menu.getByRole('menuitem',{name:'复制地址'}).click();
   await menu.getByText('已复制').waitFor();
   expect(await page.evaluate(()=>(window as any).copied)).toBe(sourcePath);
   await menu.getByRole('menuitem',{name:'移出',exact:false}).scrollIntoViewIfNeeded();
   await page.keyboard.press('Escape');
   await menu.waitFor({state:'hidden'});
   expect(await page.getByRole('dialog',{name:'Magic Space 文件编辑器'}).count()).toBe(0);
   await page.close();
  }
 }finally{await browser.close();await server.close();}
},45000);
