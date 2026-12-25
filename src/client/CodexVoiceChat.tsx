import {uiText} from './language';
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {initialVoice,startCodexVoice,type VoicePhase,type VoiceState} from './codex-voice';
import {Icon} from './icons';
import './codex-voice.css';

const labels:Record<VoicePhase,string>={
  permission:'正在打开麦克风',connecting:'正在连接 Codex',listening:'正在听，请说话',
  hearing:'正在听你说',thinking:'Codex 正在思考',speaking:'Codex 正在说话',
};

export function CodexVoiceChat({threadId,title,disabled}:{threadId:string;title:string;disabled:boolean}){
  const [state,setState]=useState<VoiceState|null>(null),[error,setError]=useState('');
  const dialog=useRef<HTMLDialogElement>(null),call=useRef<ReturnType<typeof startCodexVoice>|null>(null);
  const phase=useRef<VoicePhase|null>(null);phase.current=state?.phase??null;
  const close=useCallback(()=>{
    call.current?.stop();call.current=null;setState(null);setError('');
  },[]);
  useLayoutEffect(()=>{if(disabled)close();return ()=>{call.current?.stop();call.current=null;};},[disabled,threadId,close]);
  const open=!!state||!!error;
  useLayoutEffect(()=>{
    if(!open)return;
    const el=dialog.current;el?.showModal();return ()=>el?.close();
  },[open]);
  useEffect(()=>{
    if(!open)return;
    const back=(event:Event)=>{event.preventDefault();event.stopImmediatePropagation();close();};
    const hide=()=>{if(document.hidden&&phase.current!=='permission')close();};
    window.addEventListener('cloustra-android-back',back,true);window.addEventListener('pagehide',close);document.addEventListener('visibilitychange',hide);
    return ()=>{window.removeEventListener('cloustra-android-back',back,true);window.removeEventListener('pagehide',close);document.removeEventListener('visibilitychange',hide);};
  },[open,close]);
  function begin(){
    if(disabled||call.current)return;
    setError('');setState(initialVoice);phase.current='permission';
    let failed=false;
    const run=startCodexVoice(threadId,{
      change:next=>{phase.current=next.phase;setState(next);},
      fail:message=>{failed=true;call.current=null;setState(null);setError(message);},
    });
    if(!failed)call.current=run;
  }
  const connected=state&&state.phase!=='permission'&&state.phase!=='connecting';
  return <><button className="codex-voice-trigger" type="button" aria-label={uiText('开始语音聊天')} title={uiText('开始语音聊天')} disabled={disabled} onClick={begin}><Icon name="waveform" size={23}/></button>
    {open&&createPortal(<dialog ref={dialog} className="codex-voice-dialog" aria-label={uiText('Codex 语音聊天')} onCancel={e=>{e.preventDefault();close();}}>
      <header><div><h2>{uiText('Codex 语音聊天')}</h2><p>{title}</p></div><button type="button" className="voice-close" aria-label={uiText('关闭语音聊天')} onClick={close}><Icon name="close" size={20}/></button></header>
      <div className="voice-stage" data-phase={error?'error':state?.phase} data-muted={!!state?.muted}>
        <div className="voice-orb" aria-hidden="true"><i/><i/><i/><i/><i/></div>
        {error?<p role="alert">{uiText(error)}</p>:<><p role="status">{state?.muted&&state.phase!=='speaking'?uiText('麦克风已静音'):labels[state!.phase]}</p>
        {connected&&<small>{state.muted?uiText('取消静音后可以继续说话'):uiText('直接说话，可以随时打断 Codex')}</small>}</>}
      </div>
      {state?.audioBlocked&&<button type="button" className="voice-play" onClick={()=>void call.current?.play()}>{uiText('点击播放 Codex 的声音')}</button>}
      <footer>{error?<button type="button" className="voice-retry" onClick={begin}>{uiText('重新连接')}</button>:<button type="button" disabled={!connected} aria-pressed={state?.muted??false} onClick={()=>call.current?.mute()}><Icon name={state?.muted?'mic-off':'microphone'} size={19}/>{state?.muted?uiText('取消静音'):uiText('静音')}</button>}
        <button type="button" className="voice-hangup" onClick={close}><Icon name="hangup" size={19}/>{error?uiText('关闭'):uiText('结束语音聊天')}</button></footer>
    </dialog>,document.body)}
  </>;
}
