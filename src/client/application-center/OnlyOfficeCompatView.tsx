import {uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import {apiGet,apiPost,errorText,getAccessSignal} from '../api';
import {ChromeFullSurface} from '../chrome-browser/ChromeFullSurface';
import {createChromeRenderSession,type ChromeRenderSession} from '../chrome-browser/render-session';
import {chromeRenderScopeSchema} from '../../shared/remote/chrome-render';
import {CHROME_RENDER_LIMITS,type ChromeRenderScope} from '../../shared/chrome-render';

interface ViewStart {scope:ChromeRenderScope;lastSeq:number;dirty:boolean}
export interface HostViewState {ready:boolean;dirty:boolean;ended:boolean;error?:string}
export const hostViewPrefix=(sessionId:string)=>`/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}/view/`;

async function pauseAfterInput(render:ChromeRenderSession){
  if(render.getSnapshot().pending>0)await new Promise<void>(resolve=>{
    const unsubscribe=render.subscribe(()=>{if(!render.getSnapshot().pending){unsubscribe();resolve();}});
  });
  await render.pause();render.dispose();
}

/** This surface receives display frames and sends bounded input to one document session. */
export function OnlyOfficeCompatView({sessionId,active,online,onState,onTransport,closing}:{
  sessionId:string;active:boolean;online:boolean;closing:boolean;onState:(state:HostViewState)=>void;
  onTransport:(session:ChromeRenderSession|undefined)=>void;
}){
  const container=useRef<HTMLDivElement>(null);
  const pendingPause=useRef(Promise.resolve());
  const [transport,setTransport]=useState<ChromeRenderSession>();
  const [error,setError]=useState(''),[offline,setOffline]=useState(false),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if(!active||!online)return;
    const prefix=hostViewPrefix(sessionId),controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    let render:ChromeRenderSession|undefined,unsubscribe:(()=>void)|undefined,timer:ReturnType<typeof setTimeout>|undefined;

    async function checkState(){
      try{
        const state=await apiGet<HostViewState>(prefix+'state',signal);
        if(signal.aborted)return;
        if(typeof state.ended!=='boolean'||typeof state.dirty!=='boolean'||typeof state.ready!=='boolean')throw Error('主机返回的编辑器状态无效。');
        onState(state);setError(state.error??'');
        if(state.ended)return;
      }catch(reason){if(!signal.aborted)setError(errorText(reason));}
      if(!signal.aborted)timer=setTimeout(()=>void checkState(),2000);
    }
    async function start(){
      setTransport(undefined);setError('');setOffline(false);
      await pendingPause.current;
      signal.throwIfAborted();
      const bounds=container.current!.getBoundingClientRect();
      const {minSide,maxWidth,maxHeight}=CHROME_RENDER_LIMITS;
      const view=await apiPost<ViewStart>(prefix+'start',{
        requestId:crypto.randomUUID(),width:Math.max(minSide,Math.min(maxWidth,Math.round(bounds.width))),
        height:Math.max(minSide,Math.min(maxHeight,Math.round(bounds.height))),
      },60000,signal);
      if(signal.aborted)return;
      const scope=chromeRenderScopeSchema.parse(view.scope);
      if(!Number.isSafeInteger(view.lastSeq)||view.lastSeq<0||typeof view.dirty!=='boolean')throw Error('主机返回的编辑画面无效。');
      render=createChromeRenderSession({scope,prefix});
      unsubscribe=render.subscribe(()=>{if(render?.getSnapshot().status==='offline')setOffline(true);});
      render.activate(scope,view.lastSeq);setTransport(render);onTransport(render);
      onState({ready:true,dirty:view.dirty,ended:false});
      void checkState();
    }
    void start().catch(reason=>{if(!signal.aborted)setError(errorText(reason));});
    return ()=>{
      controller.abort();clearTimeout(timer);unsubscribe?.();
      // An immediate tab switch after typing must finish the queued write before
      // releasing its view ID. Reactivating this tab waits for the same pause.
      if(render)pendingPause.current=pauseAfterInput(render).finally(()=>onTransport(undefined));
    };
  },[sessionId,active,online,attempt,onState,onTransport]);

  return <div className="onlyoffice-host-view" ref={container} aria-label={uiText('主机文档画面')} inert={closing||undefined}>
    {transport&&active?<ChromeFullSurface session={transport} active={active} online={online} hostName="主机" gestureSupported/>:
      <p role="status">{online?uiText('正在连接主机上的编辑器…'):uiText('等待主机连接…')}</p>}
    {error&&<p role="alert">{uiText(error)}</p>}
    {(error||offline)&&<button type="button" disabled={!online} onClick={()=>setAttempt(value=>value+1)}>{uiText('重新连接编辑画面')}</button>}
  </div>;
}
