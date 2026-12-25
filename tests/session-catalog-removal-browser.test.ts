import {openMspaceCollections,openMspaceSource} from './fixtures/mspace-navigation';
import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

it.each(['file-manager','host-file-center'])('%s removes a deleted session immediately even if a refresh fails or arrives late',async fixture=>{
 const server=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await server.listen();
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const manager=fixture==='file-manager',deleted='22222222-2222-4222-8222-222222222222';
 const sessions=[{threadId:'11111111-1111-4111-8111-111111111111',title:'当前项目',count:1},{threadId:deleted,title:'旧会话',count:1}];
 const items=sessions.map(({threadId},i)=>({threadId,id:threadId,name:i?'removed.txt':'kept.txt',available:true,type:'document',sourcePath:'/project/'+threadId+'.txt'}));
 const catalog={items,sessions,total:2,nextOffset:null,apps:[],settings:{revision:0,pins:['safari'],collections:[]},collections:[],types:[],discoveryAvailable:true};
 let release!:()=>void;
 const pending=new Promise<void>(done=>{release=done;});
 try{
  const page=await browser.newPage();page.setDefaultTimeout(6500);page.setDefaultNavigationTimeout(18000);
  let phase='initial',issued=0;const requests:string[]=[];
  await page.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(!path.endsWith('/manager')&&path!=='/api/files/sessions')return route.fulfill({json:{items:[],counts:{},breadcrumbs:[]}});
   if(manager&&path==='/api/files/sessions')return route.fulfill({json:{...catalog,picker:'normal',processCount:0}});
   if(new URL(route.request().url()).searchParams.get('center')==='recent')return route.fulfill({json:{items:[],sessions:[]}});
   requests.push(phase);
   if(phase==='offline')return route.fulfill({status:500,json:{error:'目录刷新失败'}});
   if(phase==='late'){issued++;await pending;}
   await route.fulfill({json:catalog});
  });
  await page.goto(`http://127.0.0.1:${(server.httpServer!.address() as {port:number}).port}/tests/fixtures/${fixture}.html`);
  const panel=manager?page.getByRole('region',{name:'文件管理',exact:true}):page.getByRole('main',{name:'主机文件中心'});
  if(manager){
   await page.getByRole('button',{name:'打开 M 空间',exact:true}).click();
   await openMspaceCollections(page);
  }else await page.getByRole('button',{name:'会话文件',exact:true}).click();
  const row=panel.getByRole('button',{name:/^(打开 )?removed\.txt/}).first();
  await row.waitFor();
  phase='late';await panel.getByRole('button',{name:manager?'刷新':'刷新文件中心',exact:true}).click();
  await expect.poll(()=>issued).toBe(1);
  await row.click({button:'right'});await page.getByText(items[1].sourcePath,{exact:true}).waitFor();
  phase='offline';
  await page.evaluate(`import('/src/client/sync-events.ts').then(module=>module.dispatchSyncEvent({type:'session.deleted',app:'codex',threadId:'${deleted}'}))`);
  await page.getByText(items[1].sourcePath,{exact:true}).waitFor({state:'hidden'});
  await expect.poll(()=>row.count()).toBe(0);
  release();
  await panel.getByRole('alert').first().waitFor();
  expect(requests).toEqual(['initial','late','offline']);
  expect(await row.count()).toBe(0);
  expect(await panel.getByText('kept.txt',{exact:true}).count()).toBe(1);
  expect(await panel.locator('option[value="'+deleted+'"]').count()).toBe(0);
  if(manager){
   await panel.getByRole('button',{name:'返回文件中心'}).click();await openMspaceSource(page,'分类与集合');
   await panel.getByRole('alert').first().waitFor();
   expect(await row.count()).toBe(0);
  }
 }finally{release();await browser.close();await server.close();}
},45000);
