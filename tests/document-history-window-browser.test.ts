import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {createServer as httpServer,type Server} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import sharp from 'sharp';
import {chromium,type Browser} from 'playwright-core';
import {UwDocuments} from '../src/server/uw/documents';
import {uwDocumentRoutes} from '../src/server/uw/document-routes';
const thread='11111111-1111-4111-8111-111111111111';let home:string,documents:UwDocuments,vite:ViteDevServer,api:Server,browser:Browser,origin:string,index=0;const posts:Array<{path:string;body:any}>=[];
beforeAll(async()=>{home=await mkdtemp(join(tmpdir(),'history-window-'));documents=new UwDocuments({directory:join(home,'store'),python:resolve('.local/pdf-editor-venv/bin/python')});const app=express();app.use(express.json());app.use((req,_res,next)=>{if(req.method==='POST')posts.push({path:req.path,body:req.body});next();});app.use('/api/uw',uwDocumentRoutes({documents}));app.use((error:Error&{status?:number},_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(error.status??400).json({error:error.message}));api=httpServer(app);await new Promise<void>(done=>api.listen(0,'127.0.0.1',done));vite=await createServer({server:{host:'127.0.0.1',port:0,proxy:{'/api':`http://127.0.0.1:${(api.address() as any).port}`}},logLevel:'silent'});await vite.listen();origin=`http://127.0.0.1:${(vite.httpServer!.address() as any).port}`;browser=await chromium.launch({channel:'chrome',headless:true});},30000);
afterAll(async()=>{await browser?.close();api?.closeAllConnections();if(vite?.httpServer&&'closeAllConnections' in vite.httpServer)vite.httpServer.closeAllConnections();await vite?.close();if(api)await new Promise<void>(done=>api.close(()=>done()));if(home)await rm(home,{recursive:true,force:true});},30000);
async function fixture(){posts.length=0;const path=join(home,`source-${++index}.png`);await writeFile(path,await sharp({create:{width:800,height:600,channels:3,background:'white'}}).png().toBuffer());let doc=await documents.open(thread,path);for(let n=0;n<2;n++){const history=await documents.history(thread,doc.id);doc=await documents.save(thread,doc.id,{requestId:randomUUID(),revision:doc.revision,edits:[],ink:{version:1,objects:[{id:randomUUID(),page:1,type:'rect',rect:{x:.2,y:.2,width:.2,height:.2},color:'#ff0000'}]},writeSource:true,expectedVersionId:history.currentVersionId});}const context=await browser.newContext({viewport:{width:1440,height:1100}});context.setDefaultTimeout(6000);const page=await context.newPage();await page.goto(origin+`/tests/fixtures/history-window.html?document=${doc.id}`);return {context,page,doc};}
it('locks only the owning editor while a history restore response is pending',async()=>{const {context,page}=await fixture();let release=()=>{};try{await page.getByRole('button',{name:'打开批注'}).click();await page.getByRole('button',{name:'自由画笔',exact:true}).click();await page.getByRole('button',{name:'版本历史',exact:true}).click();let waiting=false;const gate=new Promise<void>(resolve=>{release=resolve;});await page.route('**/history/restore',async route=>{waiting=true;const response=await route.fetch();await gate;await route.fulfill({response});});await page.getByRole('listitem').filter({hasText:'版本 1'}).getByRole('button',{name:'恢复此版本'}).click();await expect.poll(()=>waiting).toBe(true);await page.getByRole('textbox',{name:'背景搜索'}).fill('其他界面仍可操作');await page.getByRole('button',{name:'关闭文件编辑器',exact:true}).click();expect(await page.getByRole('dialog',{name:'Magic Space 文件编辑器',exact:true}).count()).toBe(1);expect(await page.getByRole('button',{name:'自由画笔',exact:true}).isDisabled()).toBe(true);const rect=(await page.locator('.uw-document-page').boundingBox())!;await page.mouse.move(rect.x+rect.width*.04,rect.y+rect.height*.1);await page.mouse.down();await page.mouse.move(rect.x+rect.width*.12,rect.y+rect.height*.15);await page.mouse.up();expect(await page.locator('.uw-document-ink').count()).toBe(0);release();await page.getByText('当前文件已更新，历史最多保留 5 版。',{exact:true}).waitFor();}finally{release();await context.close();}},25000);
it('keeps an unresolved Magic Space history request while a full-page file is opened and closed',async()=>{const {context,page,doc}=await fixture();try{await page.getByRole('button',{name:'打开空间'}).click();await page.locator('.magic-space-card').filter({hasText:doc.name}).getByRole('button',{name:/更多操作/}).click();await page.getByRole('menuitem',{name:'版本历史',exact:true}).press('Enter');let lose=true;await page.route('**/history/restore',async route=>{if(lose){lose=false;await route.fetch();await route.abort('failed');}else await route.continue();});await page.getByRole('listitem').filter({hasText:'版本 1'}).getByRole('button',{name:'恢复此版本'}).click();await page.getByRole('button',{name:'核对恢复结果'}).waitFor();const first=posts.find(row=>row.path.endsWith('/history/restore'))!.body.requestId;await page.getByRole('button',{name:'打开批注'}).click();const editor=page.getByRole('dialog',{name:'Magic Space 文件编辑器'});await editor.waitFor();expect(await page.getByRole('button',{name:'核对恢复结果'}).isVisible()).toBe(false);await editor.getByRole('button',{name:'关闭文件编辑器'}).click();await page.getByRole('button',{name:'核对恢复结果'}).click();await expect.poll(()=>posts.filter(row=>row.path.endsWith('/history/restore')).length).toBe(2);expect(posts.filter(row=>row.path.endsWith('/history/restore')).map(row=>row.body.requestId)).toEqual([first,first]);}finally{await context.close();}},25000);

it.each([{width:390,height:844},{width:1440,height:1000}])('opens a Magic Space image as one full page at $width px and restores the file list on close',async viewport=>{
 const {context,page,doc}=await fixture();
 try{
  await page.setViewportSize(viewport);
  await page.getByRole('button',{name:'打开空间'}).click();
  const space=page.getByRole('dialog',{name:/^Magic Space ·/});
  await space.getByRole('button',{name:`在 Magic Space 阅读并标注 ${doc.name}`}).click();
  const editor=page.getByRole('dialog',{name:'Magic Space 文件编辑器'});
  await editor.waitFor();
  async function expectPage(owner:typeof page){
   const frame=owner.getByRole('dialog',{name:'Magic Space 文件编辑器'});
   expect(await frame.getByRole('button',{name:/最大化窗口|还原窗口|恢复默认布局/}).count()).toBe(0);
   expect(await frame.getByRole('separator').count()).toBe(0);
   await expect.poll(()=>frame.evaluate(node=>{
    const view=node.ownerDocument.defaultView!,r=node.getBoundingClientRect();
    const top=node.ownerDocument.querySelector('.document-tab-strip')?.getBoundingClientRect().bottom??0;
    return [r.x,r.y-top,r.width-view.innerWidth,r.bottom-view.innerHeight].every(n=>Math.abs(n)<1)
      &&view.getComputedStyle(node).borderRadius==='0px';
   })).toBe(true);
  }
  await expectPage(page);expect(await space.isVisible()).toBe(false);
  const tab=page.getByRole('tab',{name:doc.name,exact:true});
  await expect.poll(()=>tab.getAttribute('data-detachable')).toBe('true');
  const {x,y,width,height}=(await tab.boundingBox())!;
  await page.mouse.move(x+width/2,y+height/2);
  await page.mouse.down();
  await page.mouse.move(x+width/2,y+height+70,{steps:8});
  const [popup]=await Promise.all([page.waitForEvent('popup'),page.mouse.up()]);
  await popup.getByRole('button',{name:'返回网页',exact:true}).waitFor();await expectPage(popup);
  await space.waitFor();
  await popup.getByRole('button',{name:'返回网页',exact:true}).click();await expectPage(page);
  await page.getByRole('button',{name:`关闭 ${doc.name}`,exact:true}).click();
  await space.getByRole('button',{name:`在 Magic Space 阅读并标注 ${doc.name}`}).waitFor();
 }finally{await context.close();}
},25000);
