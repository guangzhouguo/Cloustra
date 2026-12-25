import {DailyMediaPlayer,type DailyMediaChannel} from './media';
import type {DailyMediaItem} from '../../shared/daily-chrome-media';

/** Runs in the trusted, sandboxed document renderer. It has no network access. */
export function startInlinePlayback(port:MessagePort,step:(key:'ArrowDown'|'ArrowUp')=>void){
  const pending=new Map<string,(reply:{result?:unknown;error?:string})=>void>();
  const lifetime=new AbortController();
  const call=(write:boolean,command:unknown,id:string,signal?:AbortSignal):Promise<unknown>=>new Promise((resolve,reject)=>{
    const cancel=()=>{pending.delete(id);port.postMessage({type:'cancel',id});reject(new DOMException('Playback closed','AbortError'));};
    if(signal?.aborted||lifetime.signal.aborted){cancel();return;}
    pending.set(id,reply=>{
      signal?.removeEventListener('abort',cancel);
      reply.error?reject(Error(reply.error)):resolve(reply.result);
    });
    signal?.addEventListener('abort',cancel,{once:true});
    port.postMessage({type:'request',id,write,command});
  });
  port.onmessage=({data})=>{const done=pending.get(data?.id);if(done){pending.delete(data.id);done(data);}};
  port.start();
  const channel:DailyMediaChannel={read:(command,signal)=>call(false,command,crypto.randomUUID(),signal),write:(command,id,signal)=>call(true,command,id,signal)};
  let current:{id:string;resource?:string;video:HTMLVideoElement;player:DailyMediaPlayer;ready:boolean;blocked:boolean}|undefined;
  let failed:{id:string;resource?:string;attempts:number;retryAt:number}|undefined;
  let timer:ReturnType<typeof setTimeout>,lastNotice='';
  const notice=(text:string)=>{if(lastNotice!==text){lastNotice=text;port.postMessage({type:'notice',text});}};
  function release(){const old=current;current=undefined;old?.player.dispose();}
  function visibleArea(video:HTMLVideoElement){
    const rect=video.getBoundingClientRect();
    return Math.max(0,Math.min(innerWidth,rect.right)-Math.max(0,rect.left))*
      Math.max(0,Math.min(innerHeight,rect.bottom)-Math.max(0,rect.top));
  }
  async function update(){
    let delay=800;
    try{
      if(!document.querySelector('video')){release();notice('');delay=1800;return;}
      const items=await channel.read({kind:'list'},lifetime.signal) as DailyMediaItem[];
      if(lifetime.signal.aborted)return;
      const videos=[...document.querySelectorAll<HTMLVideoElement>('video[data-chrome-media]')];
      const candidates=videos.flatMap(video=>{
        const item=items.find(row=>row.kind==='video'&&row.id===video.dataset.chromeMedia);
        const area=visibleArea(video);
        return item&&area>0?[{video,item,area}]:[];
      }).sort((a,b)=>Number(a.item.paused)-Number(b.item.paused)||b.area-a.area);
      const target=candidates[0];
      if(!target){release();notice('');return;}
      const {item,video}=target;
      if(failed&&(failed.id!==item.id||failed.resource!==item.resourceId))failed=undefined;
      if(failed&&(failed.attempts>=3||Date.now()<failed.retryAt))return;
      if(item.ready===0)return;
      if(current?.id!==item.id||current.video!==video||current.resource!==item.resourceId){
        release();notice('');
        const player=new DailyMediaPlayer(video,{...channel,pauseOnDispose:false,onState:()=>{},onError:reason=>{if(current?.player===player)notice(reason.message);}});
        const entry:NonNullable<typeof current>={id:item.id,resource:item.resourceId,video,player,ready:false,blocked:false};
        current=entry;
        try{
          await player.open(item);
          if(current!==entry||lifetime.signal.aborted)return;
          failed=undefined;entry.ready=true;
          if(item.resourceId&&item.time>0)video.currentTime=item.time;
        }catch(reason){
          if(current===entry){
            const attempts=(failed?.attempts??0)+1;
            failed={id:item.id,resource:item.resourceId,attempts,retryAt:Date.now()+1000*attempts};
            release();notice(reason instanceof Error?reason.message:'这段视频暂时无法播放。');
          }
          return;
        }
      }
      const entry=current;
      if(!entry?.ready)return;
      if(!item.paused&&video.paused&&!entry.blocked){
        try{await entry.player.followPlayback(false);}
        catch{entry.blocked=true;video.controls=true;notice('点视频上的播放键即可开始观看。');}
      }else if(item.paused&&!video.paused)await entry.player.followPlayback(true);
      if(!video.paused&&entry.blocked){entry.blocked=false;notice('');}
    }catch(reason){if(!lifetime.signal.aborted)notice(reason instanceof Error?reason.message:'播放连接中断。');}
    finally{if(!lifetime.signal.aborted)timer=setTimeout(()=>void update(),delay);}
  }
  // Only the video itself and its overlays use feed gestures. Search, login,
  // comments and other scrollable panes retain their normal browser input.
  function onVideo(x:number,y:number,target:EventTarget|null){
    if(!current||!(target instanceof Element)||target.closest('input,textarea,select,[contenteditable=true],[role=dialog],dialog'))return false;
    const box=current.video.getBoundingClientRect();
    if(x<box.left||x>box.right||y<box.top||y>box.bottom)return false;
    if(!document.elementsFromPoint(x,y).includes(current.video)&&!current.video.parentElement?.contains(target))return false;
    for(let el:Element|null=target;el&&el!==document.body;el=el.parentElement){
      if(el.scrollHeight>el.clientHeight+2&&/(auto|scroll)/.test(getComputedStyle(el).overflowY)&&!el.contains(current.video))return false;
    }
    return true;
  }
  function key(e:KeyboardEvent){
    if(!current||e.defaultPrevented||e.altKey||e.metaKey||e.ctrlKey||e.shiftKey||e.isComposing||
      (e.key!=='ArrowDown'&&e.key!=='ArrowUp')||(document.activeElement!==document.body&&document.activeElement!==current.video))return;
    e.preventDefault();step(e.key);
  }
  let lastWheel=-Infinity,sum=0;
  function wheel(e:WheelEvent){
    if(e.ctrlKey||Math.abs(e.deltaX)>Math.abs(e.deltaY)||!onVideo(e.clientX,e.clientY,e.target))return;
    const now=performance.now(),delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?innerHeight:1);
    if(now-lastWheel>180)sum=0;
    lastWheel=now;e.preventDefault();
    if(!Number.isFinite(sum))return;
    sum+=delta;if(Math.abs(sum)<30)return;
    step(sum>0?'ArrowDown':'ArrowUp');sum=Infinity;
  }
  let touch:{id:number;x:number;y:number}|undefined;
  function start(e:TouchEvent){
    const p=e.touches[0];
    touch=e.touches.length===1&&onVideo(p.clientX,p.clientY,e.target)?{id:p.identifier,x:p.clientX,y:p.clientY}:undefined;
  }
  function move(e:TouchEvent){
    if(e.touches.length!==1){touch=undefined;return;}
    const p=e.touches[0];
    if(touch&&Math.abs(p.clientY-touch.y)>12&&Math.abs(p.clientY-touch.y)>Math.abs(p.clientX-touch.x))e.preventDefault();
  }
  function end(e:TouchEvent){
    const origin=touch;touch=undefined;if(!origin||e.touches.length)return;
    const p=[...e.changedTouches].find(point=>point.identifier===origin.id);
    if(!p||Math.abs(origin.y-p.clientY)<42||Math.abs(origin.y-p.clientY)<=Math.abs(origin.x-p.clientX))return;
    e.preventDefault();e.stopImmediatePropagation();step(origin.y>p.clientY?'ArrowDown':'ArrowUp');
  }
  const capture={capture:true,passive:false,signal:lifetime.signal};
  window.addEventListener('keydown',key,capture);
  window.addEventListener('wheel',wheel,capture);
  window.addEventListener('touchstart',start,capture);
  window.addEventListener('touchmove',move,capture);
  window.addEventListener('touchend',end,capture);
  window.addEventListener('touchcancel',()=>{touch=undefined;},capture);
  void update();
  return ()=>{
    clearTimeout(timer);lifetime.abort();release();
    for(const done of pending.values())done({error:'播放已结束。'});
    pending.clear();port.close();
  };
}
