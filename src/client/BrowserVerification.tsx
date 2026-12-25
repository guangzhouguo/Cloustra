import {uiText} from './language';
import { useEffect, useId, useRef, useState } from 'react';
import type { BrowserJob, BrowserVerificationFrame, BrowserVerificationInput } from '../shared/browser';
import {createLiveVerificationSession} from './browser-verification-live';
import { apiGet, apiPost, errorText, ApiResponseError } from './api';

type VerificationAction=BrowserVerificationInput['action'];
type VerificationTransport={read:(path:string,signal:AbortSignal)=>Promise<unknown>;post:(path:string,body:unknown,signal:AbortSignal)=>Promise<unknown>};
export type VerificationState={frame:BrowserVerificationFrame|null;busy:boolean;error:string;requiresRefresh:boolean;syncStatus:'live'|'paused'|'stale'|'unavailable';jobUpdate?:unknown};
const initialState:VerificationState={frame:null,busy:false,error:'',requiresRefresh:false,syncStatus:'stale'};
const keys=['Tab','Shift+Tab','Enter','Space','Backspace','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape'] as const;
const keyLabels:Record<typeof keys[number],string>={Tab:'下一个控件（Tab）','Shift+Tab':'上一个控件（Shift+Tab）',Enter:'确认（Enter）',Space:'空格（Space）',Backspace:'删除（Backspace）',ArrowUp:'方向上',ArrowDown:'方向下',ArrowLeft:'方向左',ArrowRight:'方向右',Escape:'取消（Escape）'};

export function validateVerificationFrame(verificationId:string,value:unknown):BrowserVerificationFrame {
  const frame=value as BrowserVerificationFrame;
  if(!frame || typeof frame.id!=='string' || !frame.id || frame.verificationId!==verificationId
    || !Number.isInteger(frame.width) || frame.width<1 || frame.width>4096 || !Number.isInteger(frame.height) || frame.height<1 || frame.height>4096
    || typeof frame.image!=='string' || frame.image.length>8*1024*1024 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(frame.image))throw Error('验证截图不完整或已过期，请刷新截图。');
  return frame;
}

export function verificationCoordinates(frame:Pick<BrowserVerificationFrame,'width'|'height'>,rect:{left:number;top:number;width:number;height:number},clientX:number,clientY:number):{x:number;y:number}|null {
  if(![clientX,clientY,rect.left,rect.top,rect.width,rect.height,frame.width,frame.height].every(Number.isFinite) || rect.width<=0 || rect.height<=0 || frame.width<=0 || frame.height<=0)return null;
  const x=(clientX-rect.left)/rect.width,y=(clientY-rect.top)/rect.height;
  return x>=0 && x<1 && y>=0 && y<1 ? {x:Math.floor(x*frame.width),y:Math.floor(y*frame.height)} : null;
}

export function validAction(action:VerificationAction,frame:BrowserVerificationFrame):boolean {
  if(!action)return false;
  switch(action.kind){
    case 'click':return Number.isInteger(action.x) && Number.isInteger(action.y) && action.x>=0 && action.x<frame.width && action.y>=0 && action.y<frame.height;
    case 'scroll':return Number.isFinite(action.deltaY) && action.deltaY!==0 && Math.abs(action.deltaY)<=2000;
    case 'key':return keys.includes(action.key);
    case 'text':return typeof action.text==='string' && action.text.length>0 && action.text.length<=2000;
    default:return false;
  }
}

/** A single modal lifetime owns these images and requests; input is never replayed. */
export function createBrowserVerificationSession(jobId:string,verificationId:string,transport:VerificationTransport={
  read:(path,signal)=>apiGet(path,signal,5000),post:(path,body,signal)=>apiPost(path,body,20000,signal),
}) {
  const path=`/api/browser/jobs/${encodeURIComponent(jobId)}/verification`;
  let state=initialState,closed=false,enabled=true,visible=true,generation=0,fastUntil=0;
  let pollBlocked=false,failures=0;
  let timer:ReturnType<typeof setTimeout>|null=null;
  let request:{controller:AbortController;promise:Promise<unknown>}|null=null;
  const listeners=new Set<()=>void>();
  const update=(next:VerificationState)=>{state=next;for(const listener of listeners)listener();};
  const canRun=()=>!closed && enabled && visible;
  const stopTimer=()=>{if(timer!==null)clearTimeout(timer);timer=null;};
  const schedule=(delay=failures?Math.min(5000,900*2**failures):Date.now()<fastUntil?300:900)=>{
    stopTimer();
    if(!canRun() || state.busy || request || pollBlocked)return;
    timer=setTimeout(()=>{timer=null;void readFrame(true);},delay);
    timer.unref?.();
  };
  const invalidate=(message:string,keepFrame=false)=>{
    generation++;stopTimer();request?.controller.abort();
    update({...state,frame:keepFrame?state.frame:null,busy:false,error:message,requiresRefresh:true,syncStatus:canRun()?'stale':'paused'});
  };
  const acceptFrame=(frame:BrowserVerificationFrame,passive=false)=>{
    pollBlocked=false;failures=0;
    // Keeping the object (and DOM image) stable avoids blinking on identical reads.
    const same=state.frame?.id===frame.id && state.frame.image===frame.image;
    const error=passive && !state.requiresRefresh?state.error:'';
    if(same && !state.requiresRefresh && state.syncStatus==='live' && state.error===error)return;
    update({...state,frame:same?state.frame:frame,error,requiresRefresh:false,syncStatus:'live'});
  };
  function execute<T>(operation:(signal:AbortSignal)=>Promise<T>,accept:(result:T)=>void,passive=false):Promise<T|undefined> {
    const current=generation,flight={controller:new AbortController(),promise:Promise.resolve() as Promise<unknown>};
    request=flight;
    const pending=(async()=>{
      try {
        const result=await operation(flight.controller.signal);
        if(!canRun() || current!==generation || flight.controller.signal.aborted)return;
        accept(result);return result;
      }catch(cause){
        if(canRun() && current===generation && !flight.controller.signal.aborted){
          failures++;
          pollBlocked=cause instanceof ApiResponseError && [403,404,410].includes(cause.status);
          const message=pollBlocked?'验证页面已失效，请点“重新加载验证页”。':`${errorText(cause)} 请核对新画面，操作不会自动重发。`;
          // Keep the last pixels for continuity, but never treat them as actionable.
          update({...state,error:message,requiresRefresh:true,syncStatus:'stale'});
        }
      }finally{
        if(request===flight)request=null;
        schedule();
      }
    })();
    flight.promise=pending;return pending;
  }
  async function foreground<T>(operation:()=>Promise<T|undefined>):Promise<T|undefined> {
    if(!canRun() || state.busy)return;
    const current=generation;
    stopTimer();update({...state,busy:true,error:''});
    try {
      // A passive GET is never cancelled to overtake it with a POST. Its frame
      // must be accepted first, so the caller can reject obsolete coordinates.
      if(request)await request.promise;
      if(!canRun() || current!==generation)return;
      return await operation();
    }finally{
      if(!closed && current===generation){update({...state,busy:false});schedule();}
    }
  }
  function readFrame(passive=false):Promise<unknown> {
    const read=()=>execute(async signal=>{
      const previous=state.frame;
      const value=await transport.read(`${path}?verificationId=${encodeURIComponent(verificationId)}${previous?`&frameId=${encodeURIComponent(previous.id)}`:''}`,signal);
      if(value===undefined && previous)return previous;
      return validateVerificationFrame(verificationId,value);
    },frame=>acceptFrame(frame,passive),passive);
    if(passive){if(!canRun() || state.busy || request)return Promise.resolve();return read();}
    return foreground(read);
  }
  const changedFrame=()=>update({...state,error:'网页画面已更新，请在新画面上重新操作。'});
  return {
    getSnapshot:()=>state,
    subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},
    close:()=>{closed=true;invalidate('');},
    setEnabled:(value:boolean)=>{
      if(enabled===value)return;
      enabled=value;
      if(!value)invalidate('连接或任务状态已变化，自动同步已暂停。',true);
      else {update({...state,syncStatus:visible?'stale':'paused'});schedule(0);}
    },
    setVisible:(value:boolean)=>{
      if(visible===value)return;
      visible=value;
      if(!value)invalidate('',true);
      else {update({...state,syncStatus:enabled?'stale':'paused'});schedule(0);}
    },
    discardFrame:(message:string)=>{invalidate(message,true);schedule();},
    refresh:()=>readFrame(),
    input:async(action:VerificationAction,observedFrameId=state.frame?.id)=>{
      const frame=state.frame;
      if(!frame || state.requiresRefresh || !validAction(action,frame))return;
      if(frame.id!==observedFrameId){changedFrame();return;}
      return foreground(async()=>{
        if(state.requiresRefresh || !state.frame)return;
        if(state.frame.id!==observedFrameId){changedFrame();return;}
        fastUntil=Date.now()+2400;
        return execute(async signal=>validateVerificationFrame(verificationId,await transport.post(`${path}/input`,{requestId:crypto.randomUUID(),verificationId,frameId:frame.id,action},signal)),acceptFrame);
      });
    },
    restart:()=>foreground(async()=>{
      fastUntil=Date.now()+2400;
      return execute(async signal=>validateVerificationFrame(verificationId,await transport.post(`${path}/restart`,{requestId:crypto.randomUUID(),verificationId},signal)),acceptFrame);
    }),
    complete:async(action:'continue'|'skip',validateJob:(value:unknown)=>BrowserJob)=>{
      if(action==='continue' && (state.requiresRefresh || !state.frame))return;
      return foreground(async()=>{
        if(action==='continue' && (state.requiresRefresh || !state.frame))return;
        return execute(async signal=>{
          const job=validateJob(await transport.post(`${path}/continue?pages=true`,{requestId:crypto.randomUUID(),verificationId,action},signal));
          if(job.id!==jobId)throw Error('验证结果与当前任务不匹配。');
          return job;
        },()=>{closed=true;invalidate('');});
      });
    },
  };
}

export function validBrowserVerification(value:BrowserJob['verification']):boolean {
  if (!value || typeof value.id !== 'string' || !value.id || value.provider !== 'google' || typeof value.origin !== 'string') return false;
  return value.origin==='https://www.google.com' || value.origin==='https://google.com';
}

type VerificationSession={
  getSnapshot:()=>VerificationState;subscribe:(listener:()=>void)=>(()=>void);close:()=>void;
  setEnabled:(value:boolean)=>void;setVisible:(value:boolean)=>void;
  presented?:(id:string)=>void;discardFrame:(message:string)=>void;
  refresh:()=>Promise<unknown>;restart:()=>Promise<unknown>;
  input:(action:VerificationAction,observedFrameId?:string)=>Promise<unknown>;
  complete:(action:'continue'|'skip',validateJob:(value:unknown)=>BrowserJob)=>Promise<BrowserJob|undefined>;
};
type VerificationProps={job:BrowserJob;disabled:boolean;onJobUpdated:(job:BrowserJob)=>void;validateJob:(value:unknown)=>BrowserJob};

export function BrowserVerification({job,disabled,onJobUpdated,validateJob}:VerificationProps) {
  const [open,setOpen]=useState(false);
  return <section className="browser-verification-card" aria-label={uiText('Google 真人验证')}>
    <div><h3>{uiText('Google 需要你验证')}</h3><p>{uiText('请在当前任务的网页中亲自完成验证，之后继续搜索。')}</p><p className="browser-verification-origin">{job.verification?.origin}</p></div>
    <button type="button" className="button primary" disabled={disabled} onClick={()=>setOpen(true)}>{uiText('打开验证网页')}</button>
    {open && <BrowserVerificationDialog key={`${job.id}:${job.verification?.id}`} job={job} disabled={disabled} onClose={()=>setOpen(false)} onJobUpdated={onJobUpdated} validateJob={validateJob}/>}
  </section>;
}

export function BrowserVerificationDialog({job,disabled,onClose,onJobUpdated,validateJob,createSession=createLiveVerificationSession}:VerificationProps & {onClose:()=>void;createSession?:(jobId:string,verificationId:string)=>VerificationSession}) {
  const dialog=useRef<HTMLDialogElement>(null),picture=useRef<HTMLCanvasElement>(null),session=useRef<VerificationSession|null>(null);
  const paintedImage=useRef(''),viewport=useRef<HTMLDivElement>(null);
  const [fitWidth,setFitWidth]=useState(0);
  const gesture=useRef<{id:number;x:number;y:number;frameId:string;rect:DOMRect}|null>(null);
  const [keyboard,setKeyboard]=useState(false),[more,setMore]=useState(false),[touch,setTouch]=useState<{x:number;y:number}|null>(null);
  const [state,setState]=useState(initialState),[text,setText]=useState(''),[key,setKey]=useState<typeof keys[number]>('Tab'),[zoom,setZoom]=useState(false),[loaded,setLoaded]=useState('');
  const headingId=useId(),helpId=useId(),textId=useId();
  const disabledRef=useRef(disabled);disabledRef.current=disabled;
  const verificationId=job.verification!.id;
  useEffect(()=>{
    const element=dialog.current;
    const previousFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;
    element?.showModal();
    const current=createSession(job.id,verificationId);session.current=current;
    const unsubscribe=current.subscribe(()=>setState(current.getSnapshot()));
    const updateConnection=()=>current.setEnabled(!disabledRef.current && navigator.onLine);
    const updateVisibility=()=>current.setVisible(document.visibilityState!=='hidden');
    setState(current.getSnapshot());updateConnection();updateVisibility();
    document.addEventListener('visibilitychange',updateVisibility);
    window.addEventListener('online',updateConnection);window.addEventListener('offline',updateConnection);
    if(!disabledRef.current && navigator.onLine && document.visibilityState!=='hidden')void current.refresh();
    return()=>{document.removeEventListener('visibilitychange',updateVisibility);window.removeEventListener('online',updateConnection);window.removeEventListener('offline',updateConnection);unsubscribe();current.close();if(session.current===current)session.current=null;element?.close();if(previousFocus?.isConnected)previousFocus.focus({preventScroll:true});};
  },[job.id,verificationId]);
  useEffect(()=>{session.current?.setEnabled(!disabled && navigator.onLine);if(disabled)setText('');},[disabled]);
  useEffect(()=>{
    if(!state.jobUpdate)return;
    try{const updated=validateJob(state.jobUpdate);if(updated.id!==job.id)return;onJobUpdated(updated);onClose();}
    catch{setState(value=>({...value,jobUpdate:undefined,error:'任务状态正在更新，请关闭后重新打开。'}));}
  },[state.jobUpdate]);
  useEffect(()=>{
    const frame=state.frame,canvas=picture.current;if(!frame || !canvas||gesture.current)return;
    if(paintedImage.current===frame.image){setLoaded(frame.id);session.current?.presented?.(frame.id);return;}
    let cancelled=false;
    const image=new Image();image.src=frame.image;
    // Decode offscreen, then paint atomically. Updating an <img src> exposed
    // blank/loading frames in WebKit and repeatedly disabled the displayed page.
    void image.decode().then(()=>{
      if(cancelled || picture.current!==canvas)return;
      const context=canvas.getContext('2d');if(!context)throw Error('Canvas unavailable');
      if(canvas.width!==frame.width)canvas.width=frame.width;
      if(canvas.height!==frame.height)canvas.height=frame.height;
      context.drawImage(image,0,0,frame.width,frame.height);
      paintedImage.current=frame.image;setLoaded(frame.id);session.current?.presented?.(frame.id);
    }).catch(()=>{if(!cancelled)session.current?.discardFrame('画面更新失败，正在重新读取。');});
    return()=>{cancelled=true;};
  },[state.frame]);
  const locked=disabled || state.busy || !state.frame || state.requiresRefresh || loaded!==state.frame.id&&!gesture.current;
  const input=(action:VerificationAction)=>{if(!locked)void session.current?.input(action,state.frame?.id);};
  const complete=async(action:'continue'|'skip')=>{
    if(disabled || state.busy || action==='continue' && state.requiresRefresh)return;
    setText('');
    const current=session.current,result=await current?.complete(action,validateJob);
    if(result && session.current===current){onJobUpdated(result);onClose();}
  };
  const close=()=>{session.current?.close();setText('');onClose();};
  useEffect(()=>{const element=viewport.current;if(!element)return;const resize=()=>setFitWidth(Math.min(element.clientWidth,element.clientHeight*(state.frame?.width??480)/(state.frame?.height??800)));const observer=new ResizeObserver(resize);observer.observe(element);resize();return()=>observer.disconnect();},[state.frame?.width,state.frame?.height]);
  const releaseGesture=()=>{gesture.current=null;setState(value=>({...value,frame:value.frame?{...value.frame}:null}));};
  useEffect(()=>{if(!touch)return;const timeout=setTimeout(()=>setTouch(null),400);return()=>clearTimeout(timeout);},[touch]);
  const status=state.syncStatus==='live'?(state.frame?.pageKind==='results'?'正在确认验证结果…':'已连接'):state.syncStatus==='paused'?'已暂停':state.syncStatus==='unavailable'?'连接需要恢复':'连接中…';
  return <dialog ref={dialog} className="browser-verification-dialog" aria-modal="true" aria-labelledby={headingId} aria-describedby={helpId} onCancel={event=>{event.preventDefault();close();}}>
    <header><div><h2 id={headingId}>{uiText('Google 验证')}</h2><p className="browser-verification-origin" title={job.verification!.origin}>google.com <span className={`browser-verification-sync ${state.syncStatus}`} role="status">{uiText(status)}</span></p></div><button type="button" className="button verification-close" onClick={close} aria-label={uiText('关闭验证窗口')}>×</button></header>
    <div className="browser-verification-toolbar">
      <p id={helpId}>{uiText('直接轻点或滑动网页 · 由你亲自完成验证')}</p>
      <button type="button" className="button" aria-pressed={keyboard} onClick={()=>setKeyboard(value=>!value)}>{uiText('键盘')}</button>
      <button type="button" className="button" aria-expanded={more} onClick={()=>setMore(value=>!value)}>{uiText('更多')}</button>
    </div>
    {more && <div className="browser-verification-options">
      <button type="button" className="button" disabled={disabled||state.busy} onClick={()=>void session.current?.refresh()}>{uiText('刷新画面')}</button>
      <button type="button" className="button" disabled={disabled||state.busy} onClick={()=>{setText('');void session.current?.restart();}}>{uiText('重新加载验证页')}</button>
      <button type="button" className="button" disabled={!state.frame} aria-pressed={zoom} onClick={()=>setZoom(value=>!value)}>{zoom?uiText('适应窗口'):uiText('放大网页')}</button>
      <p>{uiText('这是主机当前任务的网页。画面与输入不交给模型；关闭窗口后任务会继续等待。')}</p>
    </div>}
    {state.error && <div className="browser-verification-notice" role="alert"><span>{uiText(state.error)}</span><button type="button" className="button" disabled={disabled||state.busy} onClick={()=>void session.current?.restart()}>{uiText('重新加载')}</button></div>}
    <div ref={viewport} className={`browser-verification-viewport${zoom?' zoomed':''}`} aria-busy={state.busy}>
      {state.frame ? <button className="browser-verification-screen" type="button" aria-label={uiText('点击验证网页中的位置；也可使用下方键盘控件')} disabled={locked}
        style={{aspectRatio:`${state.frame.width} / ${state.frame.height}`,width:zoom?state.frame.width*1.25:fitWidth||undefined}}
        onPointerDown={event=>{
          if(locked||!picture.current||!state.frame||event.button!==0)return;
          event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);
          gesture.current={id:event.pointerId,x:event.clientX,y:event.clientY,frameId:loaded,rect:picture.current.getBoundingClientRect()};
          setTouch({x:(event.clientX-gesture.current.rect.left)/gesture.current.rect.width*100,y:(event.clientY-gesture.current.rect.top)/gesture.current.rect.height*100});
        }}
        onPointerUp={event=>{
          const start=gesture.current;releaseGesture();if(!start||start.id!==event.pointerId||!state.frame)return;
          event.preventDefault();
          const dx=event.clientX-start.x,dy=event.clientY-start.y;
          if(Math.hypot(dx,dy)>8){
            const deltaY=Math.max(-2000,Math.min(2000,Math.round(-dy/start.rect.height*state.frame.height)));
            if(deltaY)void session.current?.input({kind:'scroll',deltaY},start.frameId);
          }else{
            const position=verificationCoordinates(state.frame,start.rect,start.x,start.y);
            if(position)void session.current?.input({kind:'click',...position},start.frameId);
          }
        }}
        onPointerCancel={releaseGesture}
        onWheel={event=>{if(!locked&&Math.abs(event.deltaY)>1)input({kind:'scroll',deltaY:Math.max(-2000,Math.min(2000,Math.round(event.deltaY)))});}}
      ><canvas ref={picture} data-frame-id={loaded} width={480} height={800} role="img" aria-label={uiText('Google 验证网页实时画面')}/>{touch&&<span className="browser-verification-touch" style={{left:`${touch.x}%`,top:`${touch.y}%`}}/>}</button> : <div className="browser-verification-placeholder">{state.syncStatus==='stale'&&<span className="verification-spinner"/>}<span>{state.syncStatus==='unavailable'?uiText('暂时无法显示网页'):state.syncStatus==='paused'?uiText('连接已暂停'):uiText('正在连接主机网页…')}</span><small>{state.syncStatus==='unavailable'?uiText('可重新加载或改用 Bing'):uiText('页面关闭时会自动恢复')}</small></div>}
      {state.frame&&state.syncStatus!=='live'&&<div className="browser-verification-reconnecting" role="status">{state.syncStatus==='stale'&&<span className="verification-spinner"/>}{uiText(status)}</div>}
    </div>
    {keyboard && <fieldset className="browser-verification-controls" disabled={locked}><legend className="sr-only">{uiText('操作当前验证网页')}</legend>
      <div className="browser-verification-scroll"><button type="button" className="button" onClick={()=>input({kind:'scroll',deltaY:-400})}>{uiText('向上滚动')}</button><button type="button" className="button" onClick={()=>input({kind:'scroll',deltaY:400})}>{uiText('向下滚动')}</button></div>
      <div className="browser-verification-key"><label htmlFor={`${textId}-key`}>{uiText('网页键盘')}</label><select id={`${textId}-key`} value={key} onChange={event=>setKey(event.target.value as typeof key)}>{keys.map(value=><option value={value} key={value}>{keyLabels[value]}</option>)}</select><button type="button" className="button" onClick={()=>input({kind:'key',key})}>{uiText('发送按键')}</button></div>
      <form autoComplete="off" onSubmit={event=>{event.preventDefault();const value=text;setText('');if(value)input({kind:'text',text:value});}}><label htmlFor={textId}>{uiText('输入到网页当前选中的文本框')}</label><div><input id={textId} value={text} maxLength={2000} autoComplete="off" spellCheck={false} onChange={event=>setText(event.target.value)}/><button type="submit" className="button" disabled={!text}>{uiText('发送文字')}</button></div></form>
    </fieldset>}
    <footer><button type="button" className="button verification-skip" disabled={disabled||state.busy} onClick={()=>void complete('skip')}>{uiText('改用 Bing')}</button><button type="button" className="button primary" disabled={locked||state.frame?.pageKind==='challenge'} onClick={()=>void complete('continue')}>{state.frame?.pageKind==='results'?uiText('验证完成，继续'):uiText('验证后继续')}</button></footer>
  </dialog>;
}
