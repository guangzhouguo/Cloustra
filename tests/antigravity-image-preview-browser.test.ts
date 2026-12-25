import {randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import sharp from 'sharp';
import {createServer as vite} from 'vite';
import {expect,it} from 'vitest';
import {CodexAdapter} from '../src/server/adapters/codex';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';

it('groups three authorized Antigravity JPEGs into one gallery and keeps SVG and captions inline',async()=>{
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'workspace-images-')));
  const store=new Store(join(cwd,'state.sqlite')),workspace=new WorkspaceStore(join(cwd,'workspace.sqlite'));
  const desktopId=randomUUID(),project=workspace.createProjectDraft(randomUUID(),'Images',[cwd]);
  workspace.publishProject(project.id);
  const {id}=workspace.createSessionDraft(randomUUID(),project.id,'Photos',cwd,undefined,undefined,{agent:'antigravity',sessionId:desktopId});
  workspace.publishSession(id);
  const jpeg=await sharp({create:{width:800,height:400,channels:3,background:'skyblue'}}).jpeg().toBuffer();
  const text=['图片 1.jpg','Figure-2.JPG','Figure(3).jpeg'].map(name=>{
    const path=join(cwd,name);writeFileSync(path,jpeg);
    const vector=name==='图片 1.jpg'?' / [logo.svg](./logo.svg)':'';
    return `- [${name}](${pathToFileURL(path).href})${vector} （**方向 ${name[0]}**）`;
  }).join('\n');
  let granted=false,hostGrant=true,checks=0;
  const app=createApp({store,workspace,projectRoot:cwd,dataDir:cwd,token:'fixture-token',credentialConfigured:false,
    adapter:new CodexAdapter({codexHome:join(cwd,'empty')}),
    runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}},
    antigravity:{desktop:true,available:()=>true,canCreateIn:folder=>granted&&folder===cwd,list:()=>[],create:async()=>{},send:async()=>{},
      connection:async()=>{checks++;granted=hostGrant;return {state:'ready',models:[]};},
      history:source=>({items:[{id:source+':1',kind:'text',role:'assistant',timestamp:null,text}],totalItems:1,coverage:'visible',coverageNote:''})}});
  const host=createServer(app);
  await new Promise<void>(ready=>host.listen(0,'127.0.0.1',ready));
  const base='http://127.0.0.1:'+(host.address() as {port:number}).port;
  const client=await vite({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
  await client.listen();
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage(),requests:string[]=[];
    await page.route('**/api/**',async route=>{
      const {pathname,search}=new URL(route.request().url());
      if(pathname.startsWith('/api/session-images/'))requests.push(pathname+search);
      const response=await fetch(base+pathname+search);
      await route.fulfill({status:response.status,contentType:response.headers.get('content-type')!,body:Buffer.from(await response.arrayBuffer())});
    });
    await page.goto('http://127.0.0.1:'+(client.httpServer!.address() as {port:number}).port+'/tests/fixtures/image-preview.html?desktop='+id);
    const gallery=page.locator('.conversation-generated-images');
    await gallery.waitFor({timeout:7000});
    expect(await gallery.count()).toBe(1);
    expect(await page.locator('.uw-pdf-card').count()).toBe(0);
    expect(await page.locator('li .message-artifact-link').count()).toBe(4);
    expect(await page.locator('li strong').allTextContents()).toEqual(['方向 图','方向 F','方向 F']);
    const choices=gallery.locator('.generated-image-choices button');
    expect(await choices.count()).toBe(3);
    await page.waitForFunction(()=>Array.from(document.querySelectorAll<HTMLImageElement>('.generated-image-choices img'))
      .filter(img=>img.naturalWidth===400&&img.src.startsWith('blob:')).length===3,null,{timeout:7000});
    await choices.nth(1).click();
    const selected=gallery.locator('.synced-image-thumbnail img');
    await expect.poll(()=>selected.getAttribute('alt')).toBe('Figure-2.JPG');
    await expect.poll(()=>selected.evaluate((img:HTMLImageElement)=>img.naturalWidth)).toBe(400);
    const box=await selected.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(320);
    expect(box!.width/box!.height).toBeCloseTo(2,1);
    expect(new Set(requests).size).toBe(3);
    expect(checks).toBeGreaterThan(1);
    expect(requests.every(url=>/^\/api\/session-images\/[\w-]{43}\?quality=thumbnail$/.test(url))).toBe(true);
    hostGrant=false; // the driver still has the previous grant until status is checked
    expect(granted).toBe(true);
    expect((await fetch(base+requests[0])).status).toBe(404);
  }finally{
    await browser.close();await client.close();host.closeAllConnections();await new Promise<void>(done=>host.close(()=>done()));
    await app.locals.closeSessionImages();await app.locals.closeUploadTransfers();await app.locals.closeRoomCoordinator();
    workspace.close();store.close();rmSync(cwd,{recursive:true,force:true});
  }
},30000);
