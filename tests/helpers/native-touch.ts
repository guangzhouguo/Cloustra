import type {CDPSession} from 'playwright-core';

/** Drive scrolling through Chromium's native input pipeline on the test host. */
export async function nativeSwipe(cdp:CDPSession,from:{x:number;y:number},to:{x:number;y:number}){
 // macOS Chrome can deliver individual contacts to an offset iframe while
 // hit-testing the scroll in the wrong place. Ask the compositor for a swipe.
 if(process.platform==='darwin'){
  await cdp.send('Input.synthesizeScrollGesture',{
   x:from.x,y:from.y,xDistance:to.x-from.x,yDistance:to.y-from.y,
   gestureSourceType:'touch',speed:600,preventFling:true,
  });
  return;
 }
 await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,...from}]});
 for(let i=1;i<=16;i++){
  await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{id:1,x:from.x+(to.x-from.x)*i/16,y:from.y+(to.y-from.y)*i/16}]});
  await new Promise(resolve=>setTimeout(resolve,16));
 }
 await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
}
