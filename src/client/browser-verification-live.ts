import {captureCloudRemoteLifetime,openDirectVerificationSocket} from './remote-transport';
import type {VerificationSocket} from './remote-transport-types';
import type {BrowserJob,BrowserVerificationFrame,BrowserVerificationInput} from '../shared/browser';
import {apiPost,openServiceEventsSocket,directSelected,getDirectController} from './api';
import {createBrowserVerificationSession,validateVerificationFrame,validAction,type VerificationState} from './BrowserVerification';

type Action=BrowserVerificationInput['action'];
type Wire=VerificationSocket;
/** A reconnect subscribes to pixels only. No human command is retained for replay. */
export function createLiveVerificationSession(jobId:string,verificationId:string,customConnect?:()=>Wire){
  const selectedDirect=directSelected(),connect=customConnect??(selectedDirect?openDirectVerificationSocket:()=>openServiceEventsSocket() as unknown as Wire);
  const cloudLife=selectedDirect?undefined:captureCloudRemoteLifetime();
  let state:VerificationState={frame:null,busy:false,error:'',requiresRefresh:true,syncStatus:'stale'};
  const listeners=new Set<()=>void>();
  let closed=false,enabled=true,visible=true,wire:Wire|undefined,displayed:BrowserVerificationFrame|null=null;
  let generation=0,retries=0,completing=false,refreshRequested=false,ready=false;
  let retry:ReturnType<typeof setTimeout>|undefined,watchdog:ReturnType<typeof setTimeout>|undefined,initializing:ReturnType<typeof setTimeout>|undefined;
  let fallback:ReturnType<typeof createBrowserVerificationSession>|undefined,unsubscribe:(()=>void)|undefined;
  let command:{id:string;resolve:()=>void;timer:ReturnType<typeof setTimeout>}|undefined;
  const update=(value:Partial<VerificationState>)=>{state={...state,...value};for(const listener of listeners)listener();};
  const active=()=>!closed&&enabled&&visible;
  const settle=()=>{if(command){clearTimeout(command.timer);command.resolve();command=undefined;}update({busy:false});};
  const stopWire=()=>{generation++;ready=false;displayed=null;refreshRequested=false;clearTimeout(initializing);clearTimeout(watchdog);clearTimeout(retry);const old=wire;wire=undefined;old?.close();settle();};
  const send=(value:unknown)=>{if(wire?.readyState===1&&active())wire.send(JSON.stringify(value));};
  const reconnect=()=>{
    if(!active()||completing)return;
    clearTimeout(retry);retry=setTimeout(()=>{retry=undefined;open();},Math.min(5000,500*2**Math.min(retries++,3)));retry.unref?.();
  };
  const lost=()=>{
    const uncertain=!!command;stopWire();displayed=null;
    update({requiresRefresh:true,syncStatus:active()?'stale':'paused',...(uncertain?{error:'请核对更新后的画面，刚才的操作不会重复发送。'}:{})});reconnect();
  };
  const compatible=()=>{
    stopWire();if(!active()||fallback)return;
    if(selectedDirect||directSelected()){update({requiresRefresh:true,syncStatus:'unavailable',error:'直连验证画面不可用，请重试或手动切换云端。'});return;}
    fallback=createBrowserVerificationSession(jobId,verificationId);
    unsubscribe=fallback.subscribe(()=>update(fallback!.getSnapshot()));
    fallback.setEnabled(enabled);fallback.setVisible(visible);void fallback.refresh();
  };
  const alive=()=>{clearTimeout(watchdog);watchdog=setTimeout(lost,20000);watchdog.unref?.();};
  function open(){
    if(!active()||wire||fallback)return;
    const current=++generation;
    let socket:Wire;try{socket=connect();}catch{compatible();return;}
    wire=socket;
    // Older installations/proxies without this protocol retain the HTTP path.
    let speaksProtocol=false;
    initializing=setTimeout(()=>speaksProtocol?lost():compatible(),8000);initializing.unref?.();
    socket.onopen=()=>{if(current===generation)send({type:'verification.open',jobId,verificationId});};
    socket.onmessage=event=>{
      if(current!==generation||!active())return;
      let message:any;try{message=typeof event.data==='string'?JSON.parse(event.data):event.data;}catch{return;}
      if(!String(message?.type).startsWith('verification.'))return;
      speaksProtocol=true;
      alive();
      if(message.type==='verification.job'){
        if(message.job?.id!==jobId)return;
        closed=true;stopWire();releaseCloud();update({jobUpdate:message.job,error:'',busy:false,requiresRefresh:true,syncStatus:'paused'});return;
      }
      if(message.type==='verification.ready'){ready=true;retries=0;if(displayed?.id===state.frame?.id&&displayed){clearTimeout(initializing);update({requiresRefresh:false,syncStatus:'live'});}return;}
      if(message.type==='verification.frame'){
        try{
          const frame=validateVerificationFrame(verificationId,message.frame);
          refreshRequested=false;
          update({frame,syncStatus:'live'});
          // Input becomes available only after the renderer acknowledges these pixels.
        }catch{update({requiresRefresh:true,error:'画面正在重新同步。'});lost();}
      }else if(message.type==='verification.ack'){
        if(command?.id===message.requestId)settle();
      }else if(message.type==='verification.error'){
        if(message.status===501){compatible();return;}
        const rejectedInput=!!message.requestId&&command?.id===message.requestId;
        if(!message.requestId||rejectedInput)settle();
        if(message.recovery==='wait'){
          if(rejectedInput)update({error:'页面正在准备，刚才的操作未发送，请再试一次。'});
          return;
        }
        update({error:message.status===409?'网页已更新，正在同步画面。':message.status===403||message.status===410?'网页暂时无法打开，可重新加载。':'连接暂时中断，正在重新连接。',requiresRefresh:true,syncStatus:[403,410].includes(message.status)?'unavailable':'stale'});
        if(message.recovery==='reload')clearTimeout(initializing);
        if(message.recovery==='reconnect')lost();
        else if(message.status===409){
          if(refreshRequested)lost();
          else{refreshRequested=true;send({type:'verification.refresh'});}
        }
        else if(![403,410].includes(message.status))lost();
      }
    };
    socket.onclose=event=>{
      if(current!==generation)return;
      if(event.code===4001||event.code===4009){stopWire();update({requiresRefresh:true,syncStatus:'paused',error:'任务或连接已更新，请关闭后重新打开。'});return;}
      lost();
    };
    socket.onerror=()=>{if(current===generation)lost();};
  }
  const issue=(type:'verification.input'|'verification.restart',body:object)=>{
    if(!active()||state.busy||wire?.readyState!==1)return Promise.resolve();
    update({busy:true,error:''});
    const id=crypto.randomUUID();
    return new Promise<void>(resolve=>{
      command={id,resolve,timer:setTimeout(lost,12000)};command.timer.unref?.();
      send({type,body:{...body,requestId:id,verificationId}});
    });
  };
  let stopSelection=()=>{};
  const selectionChanged=()=>{if(fallback&&selectedDirect!==directSelected()){closeSession();update({error:'连接方式已切换，请关闭后重新打开验证页；原操作不会重发。'});}};
  stopSelection=getDirectController().subscribe(selectionChanged);
  function releaseCloud(){stopSelection();stopSelection=()=>{};cloudLife?.signal.removeEventListener('abort',closeSession);cloudLife?.release();}
  function closeSession(){closed=true;stopWire();unsubscribe?.();fallback?.close();displayed=null;releaseCloud();update({frame:null,requiresRefresh:true,syncStatus:'paused'});}
  cloudLife?.signal.addEventListener('abort',closeSession,{once:true});if(cloudLife?.signal.aborted)closeSession();
  return {
    getSnapshot:()=>state,subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},
    close:closeSession,
    setEnabled:(value:boolean)=>{if(enabled===value)return;enabled=value;if(fallback)fallback.setEnabled(value);else if(value)open();else{stopWire();update({requiresRefresh:true,syncStatus:'paused'});}},
    setVisible:(value:boolean)=>{if(visible===value)return;visible=value;if(fallback)fallback.setVisible(value);else if(value)open();else{stopWire();update({requiresRefresh:true,syncStatus:'paused'});}},
    presented:(id:string)=>{
      if(fallback)return;
      if(!active()||state.frame?.id!==id)return;displayed=state.frame;
      if(ready)clearTimeout(initializing);
      send({type:'verification.presented',frameId:id});update({requiresRefresh:!ready,syncStatus:ready?'live':'stale',error:''});
    },
    discardFrame:(message:string)=>{if(fallback){fallback.discardFrame(message);return;}update({requiresRefresh:true,error:message});send({type:'verification.refresh'});},
    refresh:async()=>{if(fallback){await fallback.refresh();return;}if(!wire)open();else send({type:'verification.refresh'});},
    input:async(action:Action,observedId=displayed?.id)=>{
      if(fallback){await fallback.input(action,observedId);return;}
      if(!displayed||displayed.id!==observedId||state.requiresRefresh||!validAction(action,displayed))return;
      await issue('verification.input',{frameId:observedId,action});
    },
    restart:async()=>{if(fallback){await fallback.restart();return;}if(!wire){open();return;}await issue('verification.restart',{});},
    complete:async(action:'continue'|'skip',validateJob:(value:unknown)=>BrowserJob)=>{
      if(closed)return;
      if(selectedDirect!==directSelected()){closeSession();update({error:'连接方式已切换，请关闭后重新打开并核对任务状态。'});return;}
      if(fallback)return fallback.complete(action,validateJob);
      if(!active()||state.busy||action==='continue'&&(!displayed||state.requiresRefresh))return;
      completing=true;update({busy:true,error:''});
      try{
        const result=validateJob(await apiPost(`/api/browser/jobs/${encodeURIComponent(jobId)}/verification/continue?pages=true`,{requestId:crypto.randomUUID(),verificationId,action},20000));
        if(result.id!==jobId)throw Error('Task changed');closed=true;stopWire();releaseCloud();return result;
      }catch{update({error:'暂未确认任务状态，请重新连接后核对。'});}
      finally{completing=false;if(!closed){update({busy:false});if(!wire)open();}}
    },
  };
}
