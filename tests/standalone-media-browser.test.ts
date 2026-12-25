import {expect,test} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {chromium,webkit} from 'playwright-core';
import {StandaloneBrowserService} from '../src/server/browser/standalone/service';
import {streamingSite} from './fixtures/daily-chrome/streaming-site';
import {dailyChromeUi} from './helpers/daily-chrome-ui';

test.each(['chromium','webkit'] as const)('plays ordinary MP4 and MSE from the independent source using the production mobile panel in %s',async engine=>{
 const directory=await mkdtemp(join(tmpdir(),'butler-media-')),service=new StandaloneBrowserService({profileDir:join(directory,'profile')}),site=await streamingSite(),ui=await dailyChromeUi(service),client=await(engine==='webkit'?webkit.launch():chromium.launch({args:['--mute-audio']}));
 try{for(const path of ['/video','/mse','/large-video','/mse-delayed','/trailing-video']){
  const tab=await service.open({kind:'local'},{requestId:randomUUID(),url:site.origin+path}),source=service.host.get('local',tab.tabId);await expect.poll(()=>source.nativeDocumentId,{timeout:10000}).toBeTruthy();await source.evaluate(`HTMLCanvasElement.prototype.captureStream=()=>{throw Error('Screen capture must not be used')};window.MediaRecorder=class{constructor(){throw Error('Video re-encoding must not be used')}static isTypeSupported(){return false}};`);const scope={tabId:tab.tabId,documentId:source.state.documentId,leaseId:tab.leaseId!};let items:any[]=[];
  await expect.poll(async()=>{items=await service.media({kind:'local'},{...scope,command:{kind:'list'}},new AbortController().signal) as any[];return items[0]?.ready;},{timeout:10000}).toBeGreaterThanOrEqual(2);
  const page=await client.newPage({viewport:{width:390,height:844},hasTouch:true}),seekRequests:number[]=[];
  page.on('request',request=>{if(request.url().endsWith('/api/browser/chrome/media/write')){const command=request.postDataJSON()?.command;if(command?.kind==='control'&&command.action.kind==='seek')seekRequests.push(command.action.time);}});
  try{
   await page.addInitScript(()=>{const play=HTMLMediaElement.prototype.play;HTMLMediaElement.prototype.play=function(){this.muted=true;return play.call(this);};});
   await page.goto(ui.origin+'/tests/fixtures/daily-chrome-media.html');await page.waitForFunction(()=>(window as any).fixtureReady);await page.evaluate(({scope,id})=>(window as any).openMedia(scope,id),{scope,id:items[0].id});
   await page.locator('video').waitFor();await page.locator('video').evaluate((video:HTMLVideoElement)=>{video.muted=true;});await page.waitForFunction(()=>document.querySelector('video')?.controls===true);await page.locator('video').evaluate((video:HTMLVideoElement)=>video.play());
   await page.waitForFunction(()=>document.querySelector('video')!.currentTime>.2,undefined,{timeout:15000});expect(await page.locator('video').evaluate((video:HTMLVideoElement)=>video.videoWidth)).toBe(320);expect(await page.locator('[role=alert]').allTextContents()).toEqual([]);
   if(path==='/mse-delayed'){
    // Repeated backward seeks replay evicted segments while later native seeks
    // can finish from cache. This exposed WebKit landing at a segment's end.
    const seekTimes=[20.2,...Array.from({length:30},(_,index)=>index%2?20.2:60.2)];
    await page.locator('video').evaluate((video:HTMLVideoElement)=>video.pause());
    for(const time of seekTimes){
     await page.locator('video').evaluate((video:HTMLVideoElement,time)=>{video.currentTime=time;},time);
     try{
      await page.waitForFunction(time=>{const video=document.querySelector('video')!;return !video.seeking&&Math.abs(video.currentTime-time)<.1&&video.readyState>=2;},time,{timeout:10000});
     }catch(error){
      const local=await page.locator('video').evaluate((video:HTMLVideoElement)=>({time:video.currentTime,seeking:video.seeking,ready:video.readyState,buffered:Array.from({length:video.buffered.length},(_,index)=>[video.buffered.start(index),video.buffered.end(index)])}));
      const remote=await source.evaluate(`(()=>{const video=document.querySelector('video');return {time:video.currentTime,seeking:video.seeking,ready:video.readyState,seekAppends:window.seekAppends}})()`);
      console.error('MSE seek failed',JSON.stringify({engine,target:time,local,remote,alerts:await page.locator('[role=alert]').allTextContents()}));
      throw error;
     }
    }
    // A queued completion from an older seek must not replace a newer intent.
    await page.locator('video').evaluate(async(video:HTMLVideoElement)=>{
     const started=new Promise<void>(resolve=>video.addEventListener('seeking',()=>resolve(),{once:true}));
     video.currentTime=60.2;await started;
     video.currentTime=20.2;video.dispatchEvent(new Event('seeked'));
    });
    await page.waitForFunction(()=>{const video=document.querySelector('video')!;return !video.seeking&&Math.abs(video.currentTime-20.2)<.1&&video.readyState>=2;},undefined,{timeout:10000});
    seekTimes.push(60.2,20.2);
    // A local decoder correction must not issue another source seek/replay.
    await expect.poll(()=>seekRequests,{timeout:10000}).toEqual(seekTimes);
    expect(await source.evaluate('window.seekAppends')).toBe(2);
    expect(await page.locator('[role=alert]').allTextContents()).toEqual([]);
   }
   if(path==='/mse'){await page.locator('video').evaluate((video:HTMLVideoElement)=>video.pause());await expect.poll(()=>source.evaluate('document.querySelector("video").paused')).toBe(true);}
   await page.getByRole('button',{name:'关闭视频'}).click();
  }finally{await page.close();}await service.closeTab({kind:'local'},{tabId:tab.tabId,requestId:randomUUID()});
 }}finally{await client.close();await ui.close();await site.close();await service.close();await rm(directory,{recursive:true,force:true});}
},60000);
