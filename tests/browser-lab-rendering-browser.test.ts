import {expect,it} from 'vitest';
import {createBrowserLabFixture} from './helpers/browser-lab-fixture';

for(const engine of ['chromium','webkit'] as const)it(engine+': shows only the native pointer when the source pointer moves and local scroll differs',async()=>{
 const f=await createBrowserLabFixture({viewerEngine:engine,viewport:{width:820,height:900}});
 try{
  await f.source.mouse.move(100,150);await f.source.mouse.click(100,150);
  await f.viewer.mouse.move(700,600);
  await expect.poll(()=>f.viewer.locator('.replayer-mouse').count()).toBeGreaterThan(0);
  const visible=()=>f.viewer.locator('.replayer-mouse').evaluateAll(nodes=>nodes.some(node=>{const s=getComputedStyle(node);return s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0';}));
  await expect.poll(visible).toBe(false);
  await f.surface.locator('html').evaluate(el=>el.ownerDocument.defaultView!.scrollTo(0,600));
  await f.source.mouse.move(250,200);
  await expect.poll(visible).toBe(false);
  await f.source.goto(f.source.url()+'?cursor-rebuild=1');
  await f.source.evaluate(()=>{const marker=document.createElement('output');marker.id='cursor-rebuilt-document';marker.textContent='new document';document.body.prepend(marker);});
  await f.surface.locator('#cursor-rebuilt-document').waitFor();
  await f.source.mouse.move(90,100);
  await expect.poll(()=>f.viewer.locator('.replayer-mouse').count()).toBeGreaterThan(0);
  await expect.poll(visible).toBe(false);
  expect(await f.surface.locator('body').evaluate(el=>getComputedStyle(el).cursor)).not.toBe('none');
 }finally{await f.close();}
},30_000);

for(const engine of ['chromium','webkit'] as const){
 it(engine+': decodes image/object URLs, retains background/mask URLs and paints canvas islands',async()=>{
  const f=await createBrowserLabFixture({viewerEngine:engine,viewport:{width:820,height:900}});
  try{
   await f.source.evaluate(()=>{
    const c=document.createElement('canvas');c.width=40;c.height=40;const ctx=c.getContext('2d')!;ctx.fillStyle='rgb(12,180,50)';ctx.fillRect(0,0,40,40);const url=c.toDataURL();
    const group=document.createElement('div');group.id='paint-fixture';group.style.cssText='position:fixed;top:0;right:0;background:white;z-index:999;width:240px;height:80px';
    for(const id of ['image-data','image-object']){const img=document.createElement('img');img.id=id;img.width=40;img.height=40;if(id==='image-data')img.src=url;else{const bytes=Uint8Array.from(atob(url.split(',')[1]),v=>v.charCodeAt(0));img.src=URL.createObjectURL(new Blob([bytes],{type:'image/png'}));}group.append(img);}
    const bg=document.createElement('div');bg.id='paint-background';bg.style.cssText=`display:inline-block;width:40px;height:40px;background-image:url("${url}")`;group.append(bg);
    const mask=document.createElement('div');mask.id='paint-mask';mask.style.cssText=`display:inline-block;width:40px;height:40px;background:rgb(12,180,50);mask-image:url("${url}")`;group.append(mask);
    c.id='paint-canvas';group.append(c);document.body.append(group);
    (window as any).__paintTimer=setInterval(()=>ctx.fillRect(0,0,40,40),100);
   });
   for(const id of ['image-data','image-object'])await expect.poll(()=>f.surface.locator('#'+id).evaluate((el:HTMLImageElement)=>el.complete&&el.naturalWidth===40),{timeout:10_000}).toBe(true);
   await expect.poll(()=>f.surface.locator('#paint-background').evaluate(el=>getComputedStyle(el).backgroundImage),{timeout:5000}).toContain('data:image/png');
   await expect.poll(()=>f.surface.locator('#paint-mask').evaluate(el=>getComputedStyle(el).maskImage),{timeout:5000}).toContain('data:image/png');
   // Canvas media uses a lossy video codec; require a visible green patch, not exact RGB.
   await expect.poll(()=>f.surface.locator('#paint-canvas').evaluate((el:HTMLCanvasElement)=>{const [r,g,b,a]=el.getContext('2d')!.getImageData(10,10,1,1).data;return a===255&&g>130&&g>r+80&&g>b+80;}),{timeout:10_000}).toBe(true);
  }finally{await f.close();}
 },40_000);
}
