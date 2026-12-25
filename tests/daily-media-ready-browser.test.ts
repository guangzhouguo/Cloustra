import {expect,test} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {readFile} from 'node:fs/promises';

test.each(['chromium','webkit'] as const)('%s waits for the media channel before enabling playback',async engine=>{
 const vite=await createServer({logLevel:'silent',server:{host:'127.0.0.1',port:0}});await vite.listen();const browser=await {chromium,webkit}[engine].launch();let release=()=>{};
 const gate=new Promise<void>(r=>release=r),movie=await readFile(new URL('./fixtures/daily-chrome/synthetic-av.mp4',import.meta.url));
 try{const page=await browser.newPage({viewport:{width:390,height:844}}),scope={tabId:crypto.randomUUID(),documentId:crypto.randomUUID(),leaseId:crypto.randomUUID()},item={id:crypto.randomUUID(),kind:'video',title:'Prepared video',time:0,duration:10,paused:true,ready:4,width:320,height:180,lastSeq:0,resourceId:'movie',mime:'video/mp4',size:movie.length};
  await page.route('**/api/browser/chrome/media/**',async route=>{const body=route.request().postDataJSON(),command=body.command;if(command.kind==='list'){await gate;await route.fulfill({json:[item]});}else if(command.kind==='asset')await route.fulfill({json:{id:item.id,mime:item.mime,size:movie.length,offset:0,data:movie.toString('base64')}});else await route.fulfill({json:{...item,paused:command.action?.kind!=='play'}});});
  await page.goto('http://127.0.0.1:'+(vite.httpServer!.address() as {port:number}).port+'/tests/fixtures/daily-chrome-media.html');await page.waitForFunction(()=>(window as any).fixtureReady);await page.evaluate(({scope,id})=>(window as any).openMedia(scope,id),{scope,id:item.id});const play=page.getByRole('button',{name:'播放',exact:true});await play.waitFor();expect(await play.isDisabled()).toBe(true);await play.evaluate((n:HTMLButtonElement)=>n.click());expect(await page.getByRole('alert').allTextContents()).toEqual([]);
  release();await page.waitForFunction(()=>document.querySelector('video')?.controls===true);await page.locator('video').evaluate(async(v:HTMLVideoElement)=>{v.muted=true;await v.play();});await page.waitForFunction(()=>{const v=document.querySelector('video')!;return !v.paused&&v.currentTime>.1;});expect(await page.getByRole('alert').allTextContents()).toEqual([]);
 }finally{release();await browser.close();await vite.close();}
},20000);
