import sharp from 'sharp';
import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import type {UwDocumentEdit,UwDocumentSave} from '../src/shared/uw-documents';
it('supports iPad layouts, Pencil pressure, palm rejection and a width-preserving save payload',async()=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:820,height:1180},hasTouch:true,isMobile:true,deviceScaleFactor:2});page.setDefaultTimeout(5000);
  const errors:string[]=[];page.on('pageerror',error=>{errors.push(error.message);console.error('fixture error:',error.message);});
  const base='/api/uw/codex/sessions/11111111-1111-4111-8111-111111111111/documents/22222222-2222-4222-8222-222222222222';
  let revision=0,saved:UwDocumentSave|undefined;let capability=true;
  const doc=()=>({id:'22222222-2222-4222-8222-222222222222',threadId:'11111111-1111-4111-8111-111111111111',name:'测试.ntb',kind:'pdf',pageCount:1,revision,sourcePath:'/fixture.ntb',downloadUrl:`${base}/download?revision=${revision}`,notabilityFormat:'ntb',...(capability?{inkVersion:1}:{})});
  const image=await sharp({create:{width:600,height:800,channels:3,background:'#ffffff'}}).png().toBuffer();
  await page.route('**/api/**',async route=>{
   if(new URL(route.request().url()).pathname==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'Legacy fixture does not implement the directory'}});
   const path=new URL(route.request().url()).pathname;let value:unknown=doc();
   if(path.endsWith('/image')){await route.fulfill({contentType:'image/png',body:image});return;}
   if(path.endsWith('/page-sizes'))value={pages:[{page:1,width:600,height:800}]};
   else if(path.endsWith('/pages/1'))value={page:1,width:600,height:800,blocks:[],imageUrl:`${base}/pages/1/image?revision=${revision}`};
   else if(route.request().method()==='POST'){saved=route.request().postDataJSON();revision++;value=doc();}
   await route.fulfill({contentType:'application/json',body:JSON.stringify(value)});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/notability-ink.html`);
  await page.getByRole('button',{name:'打开笔记',exact:true}).click();await page.locator('.uw-document-page>img').waitFor();
  await page.waitForFunction(()=>(document.querySelector<HTMLImageElement>('.uw-document-page>img')?.naturalWidth??0)>0);
  await page.getByRole('button',{name:'自由画笔',exact:true}).click();await page.getByRole('button',{name:'手写设置',exact:true}).click();
  expect(await page.getByRole('checkbox',{name:'手指书写'}).isChecked()).toBe(false);
  await page.getByLabel('笔画粗细',{exact:true}).fill('8');
  await page.getByLabel('笔迹平滑',{exact:true}).fill('60');
  await page.getByRole('button',{name:'收起设置',exact:true}).click();
  const canvas=page.locator('.uw-document-page'),cdp=await page.context().newCDPSession(page);
  const box=(await canvas.boundingBox())!,x=box.x+70,y=box.y+100;
  const pen=async(type:'mousePressed'|'mouseMoved'|'mouseReleased',px:number,pressure=.5)=>cdp.send('Input.dispatchMouseEvent',{type,x:px,y,button:type==='mouseMoved'?'none':'left',buttons:type==='mouseReleased'?0:1,clickCount:1,pointerType:'pen',force:pressure});
  // Unwanted finger contact in default Pencil mode never creates ink.
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  expect(await canvas.locator('.uw-document-ink').count()).toBe(0);
  await pen('mousePressed',x,.2);await pen('mouseMoved',x+40,.2);
  // Two palms during an active pen must neither commit nor cancel that stroke.
  await canvas.evaluate(element=>{for(const id of [20,21])element.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true,pointerType:'touch',pointerId:id,isPrimary:id===20,clientX:150,clientY:300,width:60,height:60}));});
  await pen('mouseMoved',x+90,.9);
  expect(await canvas.locator('.uw-document-ink').count()).toBe(0);
  expect(await canvas.locator('canvas').evaluate(e=>(e as HTMLCanvasElement).width)).toBeGreaterThan(0);
  await pen('mouseReleased',x+140,.9);
  await page.waitForFunction(()=>document.querySelectorAll('.uw-document-ink').length===1);
  expect(await canvas.locator('canvas').evaluate(e=>(e as HTMLCanvasElement).width)).toBe(0);
  // A resize that changes the page's coordinate scale cancels an in-progress stroke.
  await pen('mousePressed',x,.5);await pen('mouseMoved',x+40,.5);
  const liveCanvas=canvas.locator('canvas');
  expect(await liveCanvas.evaluate(e=>(e as HTMLCanvasElement).width)).toBeGreaterThan(0);
  await page.setViewportSize({width:700,height:1180});
  await expect.poll(()=>canvas.evaluate(e=>e.getBoundingClientRect().width)).toBeLessThan(box.width);
  await expect.poll(()=>liveCanvas.evaluate(e=>(e as HTMLCanvasElement).width)).toBe(0);
  await pen('mouseReleased',x+70,.5);
  expect(await canvas.locator('.uw-document-ink').count()).toBe(1);
  for(const size of [{width:1024,height:768},{width:1180,height:820},{width:768,height:1024},{width:820,height:1180},{width:507,height:900},{width:390,height:844}]){
   await page.setViewportSize(size);
   await page.waitForFunction(height=>Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--mobile-viewport-height'))-height)<1,size.height);
   const bounds=await page.getByRole('dialog').boundingBox();expect(bounds!.x).toBeGreaterThanOrEqual(0);expect(bounds!.width).toBeLessThanOrEqual(size.width);expect(bounds!.height).toBeLessThanOrEqual(size.height);
   const height=await page.locator('.uw-document-canvas-scroll').evaluate(e=>e.clientHeight);expect(height).toBeGreaterThan(bounds!.height*.5);
   await page.getByRole('button',{name:'笔记信息',exact:true}).click();
   expect(await page.locator('.uw-document-canvas-scroll').evaluate(e=>e.clientHeight)).toBe(height);
   await page.getByRole('button',{name:'关闭信息',exact:true}).click();await page.getByRole('button',{name:'手写设置',exact:true}).click();
   expect(await page.locator('.uw-document-canvas-scroll').evaluate(e=>e.clientHeight)).toBe(height);
   await page.getByRole('button',{name:'收起设置',exact:true}).click();
   if(size.width===1024)await page.screenshot({path:'.local/ipad-normal-1024.png'});
   await page.getByRole('button',{name:'专注书写',exact:true}).click();
   if(size.width===1024)await page.screenshot({path:'.local/ipad-focus-1024.png'});
   expect(await page.locator('.uw-document-canvas-scroll').evaluate(e=>e.clientHeight)).toBeGreaterThan(size.height*.75);
   await page.getByLabel('缩放',{exact:true}).selectOption('page');
   await page.waitForFunction(()=>{const sheet=document.querySelector('.uw-document-sheet')!,scroll=document.querySelector('.uw-document-canvas-scroll')!;return sheet.getBoundingClientRect().height<=scroll.clientHeight;});
   await page.getByLabel('缩放',{exact:true}).selectOption('100');
   await page.getByRole('button',{name:'完成书写',exact:true}).click();
  }
  await page.setViewportSize({width:820,height:1180});
  await page.getByRole('button',{name:'仅保存',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('header small')?.textContent?.includes('版本 1')).catch(async error=>{console.error({revision,saved,errors,text:await page.getByRole('dialog').innerText()});throw error;});
  expect(saved?.edits).toHaveLength(1);const edit=saved!.edits[0] as UwDocumentEdit;
  expect(edit.strokeWidth).toBe(8);expect(Math.max(...edit.points!.map(p=>p.width!))).toBeGreaterThan(Math.min(...edit.points!.map(p=>p.width!))*2);
  expect(errors).toEqual([]);
  // A 1200-sample gesture must stay on the incremental canvas until commit.
  await page.waitForFunction(()=>{const img=document.querySelector<HTMLImageElement>('.uw-document-page>img');return !!img?.complete&&img.naturalWidth>0;});
  await canvas.evaluate(element=>{
   const state=window as unknown as {inkPointer:number;inkArcs:number;inkTime:number};state.inkArcs=0;
   element.addEventListener('pointerdown',event=>{state.inkPointer=(event as PointerEvent).pointerId;state.inkTime=event.timeStamp;},{once:true});
   const arc=CanvasRenderingContext2D.prototype.arc;CanvasRenderingContext2D.prototype.arc=function(...args){state.inkArcs++;return arc.apply(this,args);};
  });
  const next=(await canvas.boundingBox())!,px=next.x+30,py=next.y+60;
  await cdp.send('Input.dispatchMouseEvent',{type:'mousePressed',x:px,y:py,button:'left',buttons:1,clickCount:1,pointerType:'pen',force:.5});
  await canvas.evaluate(async(element,{px,py})=>{
   const state=window as unknown as {inkPointer:number;inkTime:number};
   for(let chunk=0;chunk<100;chunk++){
    const samples=Array.from({length:12},(_,i)=>{
     const index=chunk*12+i+1,event=new PointerEvent('pointermove',{bubbles:true,pointerId:state.inkPointer,pointerType:'pen',clientX:px+index/6,clientY:py+Math.sin(index/40)*12,pressure:.5,buttons:1});
     Object.defineProperty(event,'timeStamp',{value:state.inkTime+index*1000/120});return event;
    });
    const event=samples.at(-1)!;Object.defineProperty(event,'getCoalescedEvents',{value:()=>samples});element.dispatchEvent(event);
    await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
   }
  },{px,py});
  expect(await canvas.locator('.uw-document-ink').count()).toBe(0);
  const arcs=await page.evaluate(()=>(window as unknown as {inkArcs:number}).inkArcs);expect(arcs).toBeGreaterThan(1100);expect(arcs).toBeLessThanOrEqual(1201);
  await cdp.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:px+200,y:py,button:'left',buttons:0,clickCount:1,pointerType:'pen',force:0});
  await page.waitForFunction(()=>document.querySelectorAll('.uw-document-ink').length===1);
  expect(await canvas.locator('canvas').evaluate(e=>(e as HTMLCanvasElement).width)).toBe(0);
  await page.getByRole('button',{name:'仅保存',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('header small')?.textContent?.includes('版本 2'));
  const longStroke=saved!.edits[0];expect(longStroke.points!.length).toBeLessThan(1200);
  expect(longStroke.points!.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=1&&p.y>=0&&p.y<=1)).toBe(true);
  // A reduced visual viewport must retain a usable focus canvas without clipping.
  await page.getByRole('button',{name:'专注书写',exact:true}).click();
  // Simulate the browser input rather than racing the viewport hook's CSS output.
  await page.evaluate(()=>{
   const viewport=window.visualViewport!;
   Object.defineProperties(viewport,{height:{configurable:true,value:360},offsetTop:{configurable:true,value:80}});
   viewport.dispatchEvent(new Event('resize'));
  });
  await page.waitForFunction(()=>{const bounds=document.querySelector('[role=dialog]')!.getBoundingClientRect();return bounds.y>=80&&bounds.bottom<=440&&bounds.height>300;});
  const reduced=(await page.getByRole('dialog').boundingBox())!;expect(reduced.y).toBeGreaterThanOrEqual(80);expect(reduced.y+reduced.height).toBeLessThanOrEqual(440);expect(reduced.height).toBeGreaterThan(300);
  const reducedCanvas=await page.locator('.uw-document-canvas-scroll').evaluate(e=>e.clientHeight);if(reducedCanvas<=reduced.height*.6)console.error('writing heights',await page.getByRole('dialog').evaluate(element=>[...element.querySelectorAll('.tool-window-header,.tool-window-body,.uw-document-dialog,.uw-document-dialog>*')].map(node=>({cls:node.className,height:node.getBoundingClientRect().height,display:getComputedStyle(node).display,text:node.textContent?.slice(0,65)}))));expect(reducedCanvas).toBeGreaterThan(reduced.height*.6);
  await page.getByRole('button',{name:'完成书写',exact:true}).click();
  // An older host must not expose unsupported width controls or send new fields.
  capability=false;await page.reload();await page.getByRole('button',{name:'打开笔记',exact:true}).click();await page.getByRole('button',{name:'自由画笔',exact:true}).click();await page.getByRole('button',{name:'手写设置',exact:true}).click();
  await page.getByText('主机升级后可使用粗细和笔锋。',{exact:false}).waitFor();expect(await page.getByLabel('笔画粗细',{exact:true}).count()).toBe(0);
  expect(await page.getByLabel('笔迹平滑',{exact:true}).count()).toBe(0);
 }finally{await browser.close();await server.close();}
},60000);
