import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser,type Locator,type Page} from 'playwright-core';
let server:ViteDevServer,chrome:Browser,safari:Browser,origin:string;
beforeAll(async()=>{server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;chrome=await chromium.launch({channel:'chrome',headless:true});safari=await webkit.launch({headless:true});});
afterAll(async()=>{await chrome?.close();await safari?.close();await server?.close();});
async function fixture(engine='chrome',generic=false){
 const context=await (engine==='chrome'?chrome:safari).newContext({viewport:{width:1440,height:1000},hasTouch:true});context.setDefaultTimeout(4000);
 const page=await context.newPage();await page.goto(origin+'/tests/fixtures/tool-windows.html?frame'+(generic?'&generic':''));
 const panel=page.getByRole('dialog',{name:'测试工具 session-a',exact:true});await panel.waitFor();
 return {context,page,panel};
}
async function drag(page:Page,handle:Locator,dx:number,dy:number){const r=(await handle.boundingBox())!;await page.mouse.move(r.x+r.width/2,r.y+r.height/2);await page.mouse.down();await page.mouse.move(r.x+r.width/2+dx,r.y+r.height/2+dy,{steps:6});await page.mouse.up();}

it.each(['chrome','webkit'])('drags without blocking the background or turning input into movement (%s)',async engine=>{
 const {context,page,panel}=await fixture(engine);
 try{
  const initial=(await panel.boundingBox())!;expect(initial.width).toBeCloseTo(380,0);expect(initial.height).toBeCloseTo(540,0);
  await drag(page,panel.getByRole('button',{name:'移动窗口',exact:true}),-220,-80);
  const moved=(await panel.boundingBox())!;expect(moved.x).toBeCloseTo(initial.x-220,0);expect(moved.y).toBeCloseTo(initial.y-80,0);
  await panel.getByRole('textbox',{name:'草稿'}).fill('普通输入');await panel.getByRole('textbox',{name:'草稿'}).press('ArrowLeft');
  await drag(page,panel.getByRole('img',{name:'绘画区域'}),30,20);
  expect((await panel.boundingBox())!.x).toBeCloseTo(moved.x,0);expect(await panel.getByRole('img',{name:'绘画区域'}).textContent()).toContain('画布 1');
  await page.getByRole('button',{name:'背景操作 0',exact:true}).click();expect(await page.getByRole('button',{name:'背景操作 1',exact:true}).isVisible()).toBe(true);
 }finally{await context.close();}
},12000);

it.each(['chrome','webkit'].flatMap(engine=>['n','ne','e','se','s','sw','w','nw'].map(edge=>({engine,edge}))))('resizes using the $edge handle ($engine)',async({engine,edge})=>{
 const {context,page,panel}=await fixture(engine);
 try{
  await drag(page,panel.getByRole('button',{name:'移动窗口',exact:true}),-220,-60);const before=(await panel.boundingBox())!;
  await drag(page,panel.locator(`[data-tool-window-resize="${edge}"]`),edge.includes('w')?-32:edge.includes('e')?32:0,edge.includes('n')?-24:edge.includes('s')?24:0);
  const after=(await panel.boundingBox())!;
  expect(after.width).toBeCloseTo(before.width+(/[ew]/.test(edge)?32:0),0);expect(after.height).toBeCloseTo(before.height+(/[ns]/.test(edge)?24:0),0);
 }finally{await context.close();}
},12000);

it.each(['chrome','webkit'])('restores the normal rectangle after maximizing and can reset layout (%s)',async engine=>{
 const {context,page,panel}=await fixture(engine,true);
 try{
  await drag(page,panel.getByRole('button',{name:'移动窗口',exact:true}),-180,-70);const before=(await panel.boundingBox())!;
  await panel.getByRole('button',{name:'最大化窗口',exact:true}).click();expect((await panel.boundingBox())!.width).toBeGreaterThan(1400);
  await panel.getByRole('button',{name:'还原窗口',exact:true}).click();expect((await panel.boundingBox())!.x).toBeCloseTo(before.x,0);expect((await panel.boundingBox())!.width).toBeCloseTo(before.width,0);
  await panel.getByRole('button',{name:'恢复默认布局',exact:true}).click();expect((await panel.boundingBox())!.x).toBeGreaterThan(before.x+100);
 }finally{await context.close();}
},12000);

it.each(['chrome','webkit'])('recovers cancelled touch drags and keeps controls reachable after viewport changes (%s)',async engine=>{
 const {context,page,panel}=await fixture(engine);
 try{
  const handle=panel.getByRole('button',{name:'移动窗口',exact:true});
  await handle.dispatchEvent('pointerdown',{pointerId:91,pointerType:'touch',isPrimary:true,button:0,clientX:1100,clientY:260});
  await handle.dispatchEvent('pointermove',{pointerId:91,pointerType:'touch',isPrimary:true,clientX:900,clientY:180});
  await handle.dispatchEvent('pointercancel',{pointerId:91,pointerType:'touch',isPrimary:true});
  const cancelled=(await panel.boundingBox())!;await drag(page,handle,-50,-20);expect((await panel.boundingBox())!.x).toBeCloseTo(cancelled.x-50,0);
  await page.setViewportSize({width:320,height:640});
  await expect.poll(async()=>{const r=(await panel.getByRole('button',{name:'关闭窗口',exact:true}).boundingBox())!;return r.x>=0&&r.y>=0&&r.x+r.width<=320&&r.y+r.height<=640;}).toBe(true);
  await page.setViewportSize({width:700,height:360});
  await page.evaluate(()=>{Object.defineProperty(window,'visualViewport',{configurable:true,value:{offsetLeft:12,offsetTop:30,width:680,height:260,addEventListener(){},removeEventListener(){}}});window.dispatchEvent(new Event('resize'));});
  await expect.poll(async()=>{const r=(await panel.boundingBox())!;return r.x>=12&&r.y>=30&&r.x+r.width<=692&&r.y+r.height<=290;}).toBe(true);
 }finally{await context.close();}
},12000);

it('uses keyboard movement only on the position handle and raises the clicked window',async()=>{
 const {context,page,panel}=await fixture();
 try{
  const before=(await panel.boundingBox())!;await panel.getByRole('button',{name:'移动窗口',exact:true}).press('ArrowLeft');expect((await panel.boundingBox())!.x).toBeCloseTo(before.x-16,0);
  await page.getByRole('button',{name:'另一个工具',exact:true}).click();const second=page.getByRole('dialog',{name:'测试工具 session-b',exact:true});await second.waitFor();
  await drag(page,second.getByRole('button',{name:'移动窗口',exact:true}),-450,0);await panel.getByRole('img',{name:'绘画区域'}).click();
  const z=async(element:Locator)=>element.evaluate(node=>Number((node.closest('[data-tool-window-mount]') as HTMLElement).style.zIndex));
  expect(await z(panel)).toBeGreaterThan(await z(second));
  await panel.getByRole('textbox',{name:'草稿'}).fill('Esc 不清空输入');await panel.getByRole('textbox',{name:'草稿'}).press('Escape');expect(await panel.isVisible()).toBe(true);expect(await second.isVisible()).toBe(true);
 }finally{await context.close();}
},12000);
