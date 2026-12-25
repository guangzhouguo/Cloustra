import {expect,it} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit,type Route} from 'playwright-core';
import {existsSync} from 'node:fs';
import {mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sharp from 'sharp';
import type {CodexDelivery} from '../src/shared/codex-sync';
import type {SessionDetail} from '../src/shared/types';
import {offlineSession} from '../src/client/cloud-session';

for(const [name,engine] of [['Chrome',chromium],['WebKit',webkit]] as const){
 it.skipIf(name==='WebKit'&&!existsSync(webkit.executablePath()))(`${name}: cloud App Session shows its uploaded image before native history, survives reload and merges once`,async()=>{
  const project='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222',native='44444444-4444-4444-8444-444444444444',imageId='55555555-5555-4555-8555-555555555555';
  const deliveryImageId='77777777-7777-4777-8777-777777777777';
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jI1sAAAAASUVORK5CYII=','base64');
  const hostBytes=await sharp({create:{width:2,height:2,channels:3,background:'#397466'}}).png().toBuffer();
  const attachment={id:imageId,name:'截图.png',mimeType:'image/png',size:bytes.length,url:`/api/attachments/${imageId}`},now=new Date().toISOString();
  const base=offlineSession({id:native,title:'图片讨论'});
  let detail:SessionDetail={...base,workspace:{sessionId:session,projectId:project,source:'live'},session:{...base.session,state:'active',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}},items:[],observedAt:now,coverage:'partial'};
  let receipt:CodexDelivery|undefined,submissions=0,uploads=0,transferId='',received=0,holdImages=true;
  const imageReads:Route[]=[];
  const releaseImages=async()=>{holdImages=false;await Promise.all(imageReads.splice(0).map(route=>route.fulfill({contentType:'image/png',body:hostBytes})));};
  const cacheDir=await mkdtemp(join(tmpdir(),'receipt-image-vite-')),vite=await createServer({cacheDir,server:{host:'127.0.0.1',port:0},logLevel:'silent'});await vite.listen();
  const browser=await engine.launch({headless:true,...(name==='Chrome'?{channel:'chrome'}:{})});
  try{
   const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});page.setDefaultTimeout(8000);const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
   // WebKit reports outstanding intercepted fetches as access-control errors
   // when a navigation tears down their page. Finish the initial API round
   // before reloading the receipt. Keep all page errors observable.
   const pending=new Set<import('playwright-core').Request>();
   let lastChange=Date.now();
   page.on('request',req=>{
    if(new URL(req.url()).pathname.startsWith('/api/')){pending.add(req);lastChange=Date.now();}
   });
   const settled=(req:import('playwright-core').Request)=>{if(pending.delete(req))lastChange=Date.now();};
   page.on('requestfinished',settled);page.on('requestfailed',settled);
   await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/workspace/directory')return route.fulfill({json:{projects:[{id:project,name:'测试项目',roots:['/synthetic'],nativeProjectId:'np'}],sessions:[{id:session,projectId:project,title:'图片讨论',cwd:'/synthetic',nativeThreadId:native,agent:'codex',collaboration:'no_execute',archived:false,updatedAt:now,summary:null}],observedAt:now,sync:{available:true,note:''}}});
    if(path==='/api/apps/codex/bridge')return route.fulfill({json:{state:'ready',canSend:true,reason:''}});
    if(path.endsWith('/sync'))return route.fulfill({json:{type:'snapshot',cursor:JSON.stringify([detail.items,receipt?.status]),detail}});
    if(path.endsWith('/deliveries'))return route.fulfill({json:receipt?[receipt]:[]});
    if(path.endsWith('/queue'))return route.fulfill({json:{threadId:native,activeTurnId:'turn',canSteer:true,items:[]}});
    if(path.endsWith('/interactions'))return route.fulfill({json:{threadId:native,items:[],questionHistory:[]}});
    if(path==='/api/upload-transfers'){transferId=route.request().postDataJSON().id;expect(route.request().postDataJSON().kind).toBe('codex-images');return route.fulfill({json:{id:transferId,status:'uploading',nextIndex:0,receivedBytes:0}});}
    if(path.startsWith('/api/upload-transfers/')&&path.includes('/chunks/')){uploads++;expect(route.request().method()).toBe('PUT');received=route.request().postDataBuffer()?.length??bytes.length;return route.fulfill({json:{id:transferId,status:'uploading',nextIndex:1,receivedBytes:received}});}
    if(path===`/api/upload-transfers/${transferId}/complete`)return route.fulfill({json:{id:transferId,status:'complete',nextIndex:1,receivedBytes:received,attachment}});
    if(path.endsWith('/documents/inputs/capabilities'))return route.fulfill({json:{sessionFiles:true,preparedInputs:true}});
    if(path.endsWith('/documents/inputs')){const body=route.request().postDataJSON();expect(body.imageIds).toEqual([imageId]);return route.fulfill({json:{requestId:body.requestId,messageRequestId:body.messageRequestId,attachmentIds:[deliveryImageId],files:[]}});}
    if(path===attachment.url||path===`/api/attachments/${deliveryImageId}`||path==='/api/session-images/native-image'){if(holdImages){imageReads.push(route);return;}return route.fulfill({contentType:'image/png',body:hostBytes});}
    if(path.endsWith('/messages')&&route.request().method()==='POST'){
     expect(path).toBe(`/api/apps/codex/sessions/${native}/messages`);submissions++;const body=route.request().postDataJSON();expect(body.attachmentIds).toEqual([deliveryImageId]);
     receipt={id:'delivery',threadId:native,requestId:body.requestId,text:body.text,attachmentIds:body.attachmentIds,status:'accepted',turnId:'turn',createdAt:now,updatedAt:now,error:null};return route.fulfill({json:receipt});
    }
    return route.fulfill({status:404,json:{error:'fixture route unavailable'}});
   });
   await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/app-workspace.html?syntheticCloud=1&workspaceSession=${session}`);
   await expect.poll(()=>page.locator('h1').innerText()).toBe('图片讨论');
   await page.getByRole('button',{name:'更多输入功能',exact:true}).click();
   const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'添加图片或文件',exact:true}).click();await page.getByRole('button',{name:'从本机选择',exact:true}).click();await(await chooser).setFiles({name:'截图.png',mimeType:'image/png',buffer:bytes});
   await expect.poll(()=>page.locator('.codex-draft-image.ready').count()).toBe(1);
   const draft=page.getByRole('dialog',{name:'图片预览：截图.png',exact:true});
   await page.getByRole('button',{name:'放大查看 截图.png',exact:true}).tap();
   await draft.waitFor();
   await page.setViewportSize({width:390,height:460});
   const input=page.locator('.codex-composer textarea');
   await input.tap();
   await page.keyboard.insertText('这条消息的图片不应等待历史回写');
   expect(await draft.isVisible()).toBe(true);
   expect(await draft.evaluate(panel=>panel.getBoundingClientRect().bottom<=document.querySelector('.codex-composer')!.getBoundingClientRect().top)).toBe(true);
   await page.getByRole('button',{name:'发送到原会话',exact:true}).click();
   await draft.waitFor({state:'detached'});
   await expect.poll(()=>receipt?.text).toBe('这条消息的图片不应等待历史回写');
   await page.setViewportSize({width:390,height:844});
   const preview=page.locator('.session-history .message.user img');
   await expect.poll(()=>preview.evaluateAll(images=>images.length===1&&(images[0] as HTMLImageElement).naturalWidth===1)).toBe(true);
   expect(detail.items).toEqual([]);expect(await page.locator('.session-history').innerText()).not.toContain('预览同步中');
   expect(holdImages).toBe(true); // No authoritative download has completed.
   await releaseImages();
   await expect.poll(()=>preview.evaluateAll(images=>(images[0] as HTMLImageElement).naturalWidth)).toBe(2); // Host conversion supersedes the temporary upload preview.
   await page.getByRole('button',{name:'放大查看 图片 1',exact:true}).click();
   const dialog=page.getByRole('dialog',{name:'图片预览：图片 1',exact:true});await dialog.waitFor();await expect.poll(()=>dialog.locator('img').evaluateAll(images=>images.some(image=>(image as HTMLImageElement).naturalWidth===2))).toBe(true);
   await dialog.getByRole('button',{name:'关闭图片预览',exact:true}).click();
   await expect.poll(()=>pending.size===0&&Date.now()-lastChange>=150,{timeout:5000,interval:30}).toBe(true);
   await page.reload();await expect.poll(()=>preview.evaluateAll(images=>images.length===1&&(images[0] as HTMLImageElement).naturalWidth===2)).toBe(true);
   detail={...detail,items:[{id:'native-user',clientRequestId:receipt!.requestId,turnId:'turn',kind:'userMessage',role:'user',text:receipt!.text,timestamp:now}]};
   await page.getByRole('button',{name:'刷新会话历史',exact:true}).click();await expect.poll(()=>page.locator('.codex-message-receipt').count(),{timeout:10000}).toBe(0);expect(await preview.count()).toBe(1); // Wait for native history; image count is already one before this request finishes.
   holdImages=true;
   detail={...detail,items:[{...detail.items[0],images:[{id:'native-image',name:'原生图片',url:'/api/session-images/native-image'}]}]};
   await page.getByRole('button',{name:'刷新会话历史',exact:true}).click();await page.getByRole('button',{name:'放大查看 原生图片',exact:true}).waitFor();expect(await page.locator('.codex-message-receipt').count()).toBe(0);
   await expect.poll(()=>preview.evaluateAll(images=>images.length===1&&(images[0] as HTMLImageElement).naturalWidth===2)).toBe(true);expect(await page.locator('.session-history .message.user').count()).toBe(1);
   expect(holdImages).toBe(true);await releaseImages();
   expect(uploads).toBe(1);expect(submissions).toBe(1);expect(errors).toEqual([]);
   await mkdir('.local/image-receipt-screenshots',{recursive:true});await page.screenshot({path:`.local/image-receipt-screenshots/${name}-cloud-session.png`});
   await page.evaluate(async()=>{const {clearAccess}=await(new Function('return import("/src/client/api.ts")'))();clearAccess();});
   await expect.poll(()=>preview.evaluateAll(images=>images.some(image=>image.hasAttribute('src')))).toBe(false);
  }finally{await browser.close();await vite.close();await rm(cacheDir,{recursive:true,force:true});}
 },45000);
}
