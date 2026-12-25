import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,webkit,type Browser} from 'playwright-core';

let server:ViteDevServer,browser:Browser,safari:Browser,origin:string;
beforeAll(async()=>{
 server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'silent'});await server.listen();
 origin=`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}`;
 browser=await chromium.launch({channel:'chrome',headless:true});
 safari=await webkit.launch({headless:true});
});
afterAll(async()=>{await safari?.close();await browser?.close();await server?.close();});

// These viewport boundaries caught the disappearing tablet clipboard and the
// controls consuming most of the drawer before the first project was visible.
it.each(['chrome','webkit'].flatMap(engine=>[[320,740],[390,844],[820,1180],[1024,768],[1366,1024],[844,390]].map(([width,height])=>({engine,width,height}))))('keeps clipboard and the project list usable on touch screens ($engine, $width × $height)',async({engine,width,height})=>{
 const context=await (engine==='webkit'?safari:browser).newContext({viewport:{width,height},hasTouch:true,isMobile:true});
 try{
  const page=await context.newPage();
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/computers')return route.fulfill({json:{computers:[{id:'main',name:'开发 Mac',url:'/',online:true},{id:'11111111-1111-4111-8111-111111111111',name:'另一台 Mac',url:'/computers/11111111-1111-4111-8111-111111111111/',online:true}]}});
   if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[{id:'22222222-2222-4222-8222-222222222222',name:'测试项目',roots:['/synthetic'],nativeProjectId:null}],sessions:Array.from({length:16},(_,i)=>({id:`33333333-3333-4333-8333-${String(i).padStart(12,'0')}`,projectId:'22222222-2222-4222-8222-222222222222',title:`会话 ${i}`,cwd:'/synthetic',nativeThreadId:null,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-10-21',summary:null})),observedAt:'2026-10-21',sync:{available:true,note:'synthetic'}}});
   if(path==='/api/clipboard/status')return route.fulfill({json:{available:true,maxBytes:262144}});
   return route.fulfill({status:404,json:{error:'合成接口未提供'}});
  });
  await page.goto(origin+'/tests/fixtures/compact-navigation.html');
  const menu=page.getByRole('button',{name:'打开 项目 会话目录',exact:true,includeHidden:true});await menu.waitFor({state:'attached'});
  if(await menu.isVisible())await menu.click();
  const sidebar=page.getByRole('complementary',{name:'项目 会话目录',exact:true});
  await sidebar.getByRole('button',{name:'项目 测试项目',exact:true}).waitFor();
  await sidebar.getByRole('combobox',{name:'切换电脑'}).waitFor();
  const clipboard=sidebar.getByRole('button',{name:'跨设备剪贴板',exact:true});
  expect(await clipboard.isVisible()).toBe(true);
  for(const name of ['切换到邮箱','切换到 Codex Server','切换到PS'])expect(await sidebar.getByRole('button',{name,exact:true,includeHidden:true}).count()).toBe(0);
  for(const name of ['切换到工作流','切换到应用中心','切换到项目'])expect(await sidebar.getByRole('button',{name,exact:true}).isVisible()).toBe(true);
  const layout=await sidebar.evaluate(element=>{
   const bounds=element.getBoundingClientRect(),tree=element.querySelector('.codex-sidebar-tree')!.getBoundingClientRect();
   return {offset:tree.top-bounds.top,usable:tree.height,overflow:element.scrollWidth>element.clientWidth};
  });
  await page.screenshot({path:`.local/compact-nav/${engine}-${width}.png`});
  expect(layout.offset).toBeLessThanOrEqual(240);
  expect(layout.usable).toBeGreaterThanOrEqual(height*.45);
  expect(layout.overflow).toBe(false);
  await clipboard.click();await page.getByRole('dialog',{name:'跨设备剪贴板'}).waitFor();
  await page.getByRole('button',{name:'关闭剪贴板',exact:true}).click();
  if(await menu.isVisible())await menu.click();
  const more=sidebar.getByText('更多',{exact:true});await more.click();
  const panel=sidebar.locator('.mobile-connection-status');await panel.waitFor({state:'visible'});
  expect(await panel.getByRole('link',{name:'开发规则',exact:true}).isVisible()).toBe(true);
  for(const name of ['邮箱','Codex Server']){
   const tool=panel.getByRole('button',{name,exact:true});
   await tool.scrollIntoViewIfNeeded();
   expect(await tool.evaluate(el=>{
    const {x,y,width,height}=el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x+width/2,y+height/2));
   })).toBe(true);
  }
  const status=panel.getByRole('button',{name:'查看本机可用功能'});await status.click();
  await page.getByRole('dialog',{name:'功能状态',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await expect.poll(()=>page.getByRole('dialog',{name:'功能状态',exact:true}).count()).toBe(0);
  expect(await panel.isVisible()).toBe(true);
  expect(await status.evaluate(element=>element===document.activeElement)).toBe(true);
  await panel.getByRole('button',{name:'夜晚主题'}).click();
  expect(await page.locator('html').getAttribute('data-theme')).toBe('dark');
  await more.press('Escape');expect(await panel.isVisible()).toBe(false);
  const search=sidebar.getByRole('textbox',{name:'搜索 项目 会话'});await search.fill('会话 15');
  await sidebar.getByRole('button',{name:'会话 15',exact:false}).waitFor();
  expect(await sidebar.getByRole('button',{name:'会话 0',exact:false}).count()).toBe(0);
  await sidebar.getByRole('button',{name:'切换到ZCode 历史',exact:true}).click();
  expect(await page.getByLabel('所选应用').textContent()).toBe('zcode');
 }finally{await context.close();}
},30000);

it('keeps desktop sidebar headings readable beside the account controls',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 try{
  await page.route('**/api/**',route=>route.fulfill({status:404,json:{error:'合成接口未提供'}}));
  await page.goto(origin+'/tests/fixtures/compact-navigation.html');
  await page.getByRole('button',{name:'Codex 账户与额度设置',exact:true}).waitFor();
  const heading=page.locator('.source-sidebar-head .brand strong');
  expect((await heading.boundingBox())!.height).toBeLessThanOrEqual(48);
  expect(await page.locator('.mobile-workspace-navigation').isVisible()).toBe(false);
  expect(await page.getByRole('button',{name:'刷新 项目 会话',exact:true}).isVisible()).toBe(true);
 }finally{await page.close();}
});

it('retains application switching in the desktop PS menu',async()=>{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 try{
  await page.route('**/api/**',route=>route.fulfill({status:404,json:{error:'合成接口未提供'}}));
  await page.goto(origin+'/tests/fixtures/compact-navigation.html?paint');
  await page.getByRole('button',{name:'切换绘画应用',exact:true}).click();
  for(const name of ['切换到邮箱','切换到 Codex Server','切换到PS'])expect(await page.getByRole('button',{name,exact:true}).isVisible()).toBe(true);
  await page.getByRole('button',{name:'切换到项目',exact:true}).click({timeout:2000});
  expect(await page.getByLabel('所选应用').textContent()).toBe('codex');
 }finally{await page.close();}
});
