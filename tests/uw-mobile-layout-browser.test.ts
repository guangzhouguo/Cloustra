import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser,type Page,type Locator} from 'playwright-core';

let vite:ViteDevServer,chrome:Browser,safari:Browser,origin:string;
beforeAll(async()=>{vite=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}`;chrome=await chromium.launch({channel:'chrome',headless:true});safari=await webkit.launch({headless:true});},30000);
afterAll(async()=>{await chrome?.close();await safari?.close();await vite?.close();});
async function fixture(engine:string,width=390,height=844){
 const context=await(engine==='webkit'?safari:chrome).newContext({viewport:{width,height},isMobile:true,hasTouch:true});context.setDefaultTimeout(5000);
 const page=await context.newPage(),submissions:unknown[]=[];
 await context.route('**/api/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  if(path==='/api/workspace/directory')return route.fulfill({status:404,json:{error:'Legacy test fixture'}});
  let json:unknown={threadId:'thread-test',messages:[],tasks:[],canSend:true};
  if(path.endsWith('/interactions'))json={threadId:'thread-test',items:[],questionHistory:[{id:'async:mobile',threadId:'thread-test',sourceItemId:'mobile-call',kind:'question',title:'选择保存位置',blocking:false,state:'unanswered',questions:[{id:'place',header:'位置',question:'这份文件应该保存到哪里？',isOther:true,isSecret:false,options:['本机','云端','项目文件夹'].map(label=>({label,description:'使用这个位置保存文件，并保留原有内容与连接。'}))}]}]};
  else if(path.endsWith('/queue'))json={threadId:'thread-test',items:[],activeTurnId:null,canSteer:false};
  else if(path.endsWith('/interactions/answer')){submissions.push(route.request().postDataJSON());json={threadId:'thread-test',requestId:'async:mobile',status:'resolved'};}
  await route.fulfill({json});
 });
 await page.goto(origin+'/tests/fixtures/uw-pending.html');
 return {context,page,submissions};
}
async function openInteractions(page:Page){
 await page.getByRole('button',{name:/^会话交互/}).click();
 const panel=page.locator('[data-tool-kind=uw]');await panel.waitFor();return panel;
}
async function drag(page:Page,handle:Locator,dx:number,dy:number){const box=(await handle.boundingBox())!;await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+dx,box.y+box.height/2+dy,{steps:5});await page.mouse.up();}
async function viewport(page:Page,height:number,offsetTop=0){await page.evaluate(({height,offsetTop})=>{Object.defineProperties(visualViewport!,{height:{configurable:true,value:height},offsetTop:{configurable:true,value:offsetTop}});visualViewport!.dispatchEvent(new Event('resize'));},{height,offsetTop});}

for(const engine of ['chrome','webkit']){
 it(`applies a saved layout before the first resize notification (${engine})`,async()=>{
  const {context,page}=await fixture(engine);try{
   const rect={x:18,y:30,width:340,height:690};
   await page.addInitScript(rect=>{
    localStorage.setItem('butler-uw-window-layout:v1',JSON.stringify({rect,maximized:false}));
    // A portal is attached after child layout effects. Delayed observers must
    // not expose the CSS default instead of the user's saved rectangle.
    window.ResizeObserver=class {observe(){}unobserve(){}disconnect(){}};
   },rect);
   await page.reload();const panel=await openInteractions(page);expect(await panel.boundingBox()).toEqual(rect);
  }finally{await context.close();}
 },15000);

 for(const size of [{width:390,height:844},{width:844,height:390}])it(`fits the available phone space below the session interactions button at ${size.width}x${size.height} (${engine})`,async()=>{
  const {context,page}=await fixture(engine,size.width,size.height);try{
   const panel=await openInteractions(page),r=(await panel.boundingBox())!;
   const anchor=(await page.getByRole('button',{name:/^会话交互/}).boundingBox())!;
   expect(r.width).toBeGreaterThan(size.width*.9);
   expect(r.y).toBeGreaterThanOrEqual(anchor.y+anchor.height+8);
   expect(r.height).toBeCloseTo(size.height-anchor.y-anchor.height-16,0);
   expect(r.y+r.height).toBeLessThanOrEqual(size.height-8);
  }finally{await context.close();}
 },15000);

 it(`remembers user size and position across close and refresh (${engine})`,async()=>{
  const {context,page}=await fixture(engine);try{
   let panel=await openInteractions(page);await drag(page,panel.locator('[data-tool-window-resize=n]'),0,110);await drag(page,panel.locator('[data-tool-window-resize=e]'),-44,0);
   // The parent attaches the portal before ResizeObserver applies saved geometry.
   const wanted=(await panel.boundingBox())!;await panel.getByRole('button',{name:'关闭会话交互',exact:true}).click();panel=await openInteractions(page);await expect.poll(()=>panel.boundingBox()).toEqual(wanted);
   await page.reload();panel=await openInteractions(page);await expect.poll(()=>panel.boundingBox()).toEqual(wanted);
   await page.evaluate(()=>{const key='butler-uw-window-layout:v1';const saved=JSON.parse(localStorage.getItem(key)!);localStorage.setItem(key,JSON.stringify({...saved,maximized:true}));});
   await page.reload();panel=await openInteractions(page);
   expect(await panel.getAttribute('data-maximized')).toBe('false');
   await expect.poll(()=>panel.boundingBox()).toEqual(wanted);
  }finally{await context.close();}
 },20000);

 it(`preserves tablet/desktop defaults and restores after a temporary small viewport (${engine})`,async()=>{
  for(const size of [{width:820,height:1180},{width:1440,height:1000}]){
   const {context,page}=await fixture(engine,size.width,size.height);try{
    const panel=await openInteractions(page),before=(await panel.boundingBox())!;expect(before.width).toBe(380);expect(before.height).toBe(540);
    await viewport(page,360,40);await expect.poll(()=>panel.evaluate(node=>{const r=node.getBoundingClientRect();return r.top>=40&&r.bottom<=400;})).toBe(true);
    await viewport(page,size.height);await expect.poll(()=>panel.boundingBox()).toEqual(before);
    await page.setViewportSize({width:size.height,height:size.width});
    await expect.poll(()=>panel.evaluate(node=>{const r=node.getBoundingClientRect();return r.top>=8&&r.left>=8&&r.right<=innerWidth-8&&r.bottom<=innerHeight-8;})).toBe(true);
   }finally{await context.close();}
  }
 },20000);

 it(`keeps an Other answer above the keyboard and restores normal geometry (${engine})`,async()=>{
  const {context,page,submissions}=await fixture(engine);try{
   const panel=await openInteractions(page);await panel.getByRole('button',{name:'其他',exact:true}).click();
   const input=panel.getByRole('textbox',{name:'回答：这份文件应该保存到哪里？',exact:true});await input.fill('另一个保存目录');await input.evaluate(node=>(node as HTMLInputElement).setSelectionRange(3,3));
   const before=(await panel.boundingBox())!,rootScroll=await page.evaluate(()=>document.scrollingElement!.scrollTop);
   await viewport(page,340,64);
   await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.mobileKeyboard)).toBe('true');
   await expect.poll(()=>input.evaluate(node=>{const r=node.getBoundingClientRect(),pane=node.closest('.uw-supervision-pane')!.getBoundingClientRect();return r.top>=Math.max(64,pane.top)&&r.bottom<=Math.min(404,pane.bottom)&&node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
   expect(await input.evaluate(node=>({focus:document.activeElement===node,caret:(node as HTMLInputElement).selectionStart,scroll:document.scrollingElement!.scrollTop}))).toEqual({focus:true,caret:3,scroll:rootScroll});
   expect(await input.inputValue()).toBe('另一个保存目录');expect(submissions).toHaveLength(0);
   await page.screenshot({path:`.local/uw-mobile-layout-20261024/other-input-${engine}.png`});
   await viewport(page,844);await expect.poll(()=>panel.boundingBox()).toEqual(before);
   await expect.poll(()=>page.evaluate(()=>document.documentElement.dataset.mobileKeyboard)).toBe('false');
   await input.evaluate(node=>node.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,cancelable:true,bubbles:true}))).then(allowed=>expect(allowed).toBe(false));
   expect(submissions).toHaveLength(0);await input.press('Enter');await expect.poll(()=>submissions).toEqual([{requestId:'async:mobile',answers:{place:['另一个保存目录']}}]);
  }finally{await context.close();}
 },20000);
}
