import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {chromium} from 'playwright-core';
import {expect,it} from 'vitest';

it('keeps the desktop edges clear and removes only captured L marks before encoding',async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1920,height:1080}});
  await page.setContent(readFileSync('native/desktop/meeting-outline.html','utf8'));
  const marks=await page.evaluate(()=>Array.from(document.querySelectorAll('body i'),e=>{
   const {x,y,width,height}=e.getBoundingClientRect();
   return [x,y,width,height];
  }));
  expect(marks).toEqual([[0,0,28,28],[1892,0,28,28],[1892,1052,28,28],[0,1052,28,28]]);
  const test=await browser.newPage();
  const source=stripTypeScriptTypes(readFileSync('src/client/meetings/presenter-corners.ts','utf8'));
  await test.addScriptTag({content:source.replace('export async function','async function')});
  const results=await test.evaluate(async()=>{
   const api=window as any;
   api.cloustraMeeting={cornerVersion:2,shareChanged(){}};
   if(await api.protectPresenterCorners({setProcessor(){throw Error('wrong version');}},()=>{}))throw Error('legacy overlay enabled');
   api.cloustraMeeting.cornerVersion=3;
   const track=new api.MediaStreamTrackGenerator({kind:'video'}),writer=track.writable.getWriter();
   let processor:any;
   const video={mediaStreamTrack:track,async setProcessor(p:any){processor=p;await p.init({track});this.mediaStreamTrack=p.processedTrack;}};
   if(!await api.protectPresenterCorners(video,()=>{}))throw Error('processor unavailable');
   const reader=new api.MediaStreamTrackProcessor({track:video.mediaStreamTrack}).readable.getReader();
   const raw=new api.MediaStreamTrackProcessor({track}).readable.getReader();
   const control=new api.MediaStreamTrackGenerator({kind:'video'});
   const sink=control.writable.getWriter();
   const output=new api.MediaStreamTrackProcessor({track:control}).readable.getReader();
   const results=[];
   for(const [w,h,d] of [[1920,1080,0],[1920,1080,1],[2560,1440,1.25],[3840,2160,2],[1280,720,0.67]]){
    const ctx=new OffscreenCanvas(w,h).getContext('2d',{alpha:false})!;
    ctx.fillStyle='#000';ctx.fillRect(0,0,w,h);
    const depth=Math.ceil(h*.01)+3;
    ctx.fillStyle='white';
    for(const y of [depth,h-depth-1])ctx.fillRect(w*.75,y,20,1);
    ctx.fillStyle='#13ce79';
    ctx.fillRect(w/2-4,2,8,8);
    ctx.fillRect(9,9,11,11);
    const arm=Math.round(d*28),edge=Math.round(d*3);
    for(const right of [true,false])for(const bottom of [true,false]){
     ctx.fillRect(right?w-arm:0,bottom?h-edge:0,arm,edge);
     ctx.fillRect(right?w-edge:0,bottom?h-arm:0,edge,arm);
    }
    const pending=reader.read();
    const input=new VideoFrame(ctx.canvas,{timestamp:results.length*33333});
    // Send the same raw frame through the same number of video conversions
    // without any masking, so subsampled color edges have a real baseline.
    const first=raw.read();
    await writer.write(input);
    const {value:source}=await first;
    const comparison=output.read();
    if(d){
     const copy=new OffscreenCanvas(w,h).getContext('2d',{alpha:false})!;
     copy.drawImage(source,0,0,w,h);
     await sink.write(new VideoFrame(copy.canvas,{timestamp:source.timestamp}));
     source.close();
    }else await sink.write(source);
    const {value:reference}=await comparison;
    const {value:frame}=await pending;
    ctx.drawImage(reference,0,0);reference.close();
    const original=ctx.getImageData(9,9,11,11).data;
    ctx.drawImage(frame,0,0);frame.close();
    const after=ctx.getImageData(9,9,11,11).data;
    const changed=after.reduce((n,c,i)=>n+Number(Math.abs(c-original[i])>5),0);
    const pixel=(x:number,y:number)=>ctx.getImageData(x,y,1,1).data;
    const strokes=[pixel(w*.75+5,1),pixel(w*.75+5,h-2)].filter(p=>p[0]>128).length;
    const icons=[pixel(w/2,4),pixel(13,13)].filter(p=>p[1]>160).length;
    let residual=0;
    for(const x of [0,w-70])for(const y of [0,h-70]){
     const pixels=ctx.getImageData(x,y,70,70).data;
     for(let i=0;i<pixels.length;i+=4){
      const px=x+i/4%70,py=y+Math.floor(i/280);
      if(px>=9&&px<20&&py>=9&&py<20)continue;
      if(pixels[i+1]>pixels[i]+70)residual++;
     }
    }
    results.push({strokes,icons,residual,changed});
   }
   await processor.destroy();track.stop();control.stop();
   return results;
  });
  // The original icon survives without duplicated or stretched pixels.
  expect(results).toEqual(Array(5).fill({strokes:0,icons:2,residual:0,changed:0}));
 }finally{await browser.close();}
},30000);
