import {apiPost,ApiResponseError,errorText} from './api';

export type VoicePhase='permission'|'connecting'|'listening'|'hearing'|'thinking'|'speaking';
export interface VoiceState {phase:VoicePhase; muted:boolean; audioBlocked:boolean}
export const initialVoice:VoiceState={phase:'permission',muted:false,audioBlocked:false};
type Events={change:(state:VoiceState)=>void;fail:(message:string)=>void};

// Signaling exchanges one offer and one answer, with no trickle ICE endpoint.
// Let both peers learn routes even on browsers that obscure host candidates.
function gatherOffer(peer:RTCPeerConnection,signal:AbortSignal){
  if(signal.aborted||peer.iceGatheringState==='complete')return;
  return new Promise<void>(resolve=>{
    const finish=()=>{
      clearTimeout(timer);
      signal.removeEventListener('abort',finish);
      peer.removeEventListener('icegatheringstatechange',changed);
      resolve();
    };
    const changed=()=>{if(peer.iceGatheringState==='complete')finish();};
    const timer=setTimeout(finish,1500);
    signal.addEventListener('abort',finish,{once:true});
    peer.addEventListener('icegatheringstatechange',changed);
  });
}

export function startCodexVoice(threadId:string,events:Events){
  const base='/api/apps/codex/sessions/'+encodeURIComponent(threadId)+'/voice/';
  const controller=new AbortController();
  let state={...initialVoice},closed=false,offered=false,callId='';
  let peer:RTCPeerConnection|undefined,channel:RTCDataChannel|undefined,stream:MediaStream|undefined;
  let context:AudioContext|undefined,meter:ReturnType<typeof setInterval>|undefined;
  let inputLevel:(()=>number)|undefined,outputLevel:(()=>number)|undefined;
  let heardAt=0,spokeAt=0;
  let output:HTMLAudioElement|undefined,deadline:ReturnType<typeof setTimeout>|undefined;
  let heartbeat:ReturnType<typeof setTimeout>|undefined,disconnected:ReturnType<typeof setTimeout>|undefined;
  function update(part:Partial<VoiceState>){
    if(closed)return;
    const next={...state,...part};
    if(next.phase===state.phase&&next.audioBlocked===state.audioBlocked&&next.muted===state.muted)return;
    state=next;events.change(state);
  }
  function stop(){
    if(closed)return;
    closed=true;controller.abort();clearTimeout(deadline);clearTimeout(heartbeat);clearTimeout(disconnected);
    stream?.getTracks().forEach(track=>{track.onended=null;track.stop();});
    if(channel){channel.onopen=null;channel.onclose=null;channel.onerror=null;channel.onmessage=null;channel.close();}
    if(peer){peer.ontrack=null;peer.oniceconnectionstatechange=null;peer.close();}
    if(output){output.pause();output.srcObject=null;}
    clearInterval(meter);
    if(context)void context.close().catch(()=>{});
    if(offered)void apiPost(base+'stop',{callId},7000).catch(()=>{});
  }
  function fail(text:string){if(!closed){stop();events.fail(text);}}
  async function play(){
    if(!output||!output.srcObject||closed)return;
    try{await output.play();update({audioBlocked:false});}
    catch{update({audioBlocked:true});}
  }
  function mute(){
    if(!stream||closed)return;
    const muted=!state.muted;
    for(const track of stream.getAudioTracks())track.enabled=!muted;
    update({muted,...state.phase==='hearing'&&muted?{phase:'listening' as const}:{}});
  }
  let lastContact=0;
  async function keepAlive(){
    if(closed)return;
    try{
      const reply=await apiPost<{callId:string}>(base+'keepalive',{callId},6500,controller.signal);
      if(reply.callId!==callId)throw Error('语音会话已改变。');
      lastContact=Date.now();
    }catch(error){
      if(closed)return;
      if(error instanceof ApiResponseError&&error.status<500||Date.now()-lastContact>32000){
        fail('语音连接已中断，可以重新开始。');return;
      }
    }
    if(!closed)heartbeat=setTimeout(()=>void keepAlive(),10000);
  }
  // Native realtime versions differ in which activity events reach the data channel.
  // Meter both tracks locally so the indicators also follow actual microphone and reply audio.
  function level(media:MediaStream){
    if(!context)return;
    const source=context.createMediaStreamSource(media),analyser=context.createAnalyser();
    analyser.fftSize=512;source.connect(analyser);
    const samples=new Uint8Array(analyser.fftSize);
    return ()=>{
      analyser.getByteTimeDomainData(samples);
      let sum=0;for(const sample of samples)sum+=(sample-128)*(sample-128);
      return Math.sqrt(sum/samples.length)/128;
    };
  }
  function measure(){
    if(context?.state!=='running')return;
    const now=performance.now();
    if(!state.muted&&(inputLevel?.()??0)>.025)heardAt=now;
    if((outputLevel?.()??0)>.012)spokeAt=now;
    if(heardAt&&now-heardAt<230)update({phase:'hearing'});
    else if(spokeAt&&now-spokeAt<310)update({phase:'speaking'});
    else if(state.phase==='hearing'&&heardAt)update({phase:'thinking'});
    else if(state.phase==='speaking'&&spokeAt)update({phase:'listening'});
  }
  function onMessage(event:MessageEvent){
    if(typeof event.data!=='string')return;
    let type:unknown;
    try{type=JSON.parse(event.data).type;}catch{return;}
    switch(type){
      case 'input_audio_buffer.speech_started': if(!state.muted)update({phase:'hearing'});break;
      case 'input_audio_buffer.speech_stopped': update({phase:'thinking'});break;
      case 'output_audio_buffer.started': update({phase:'speaking'});break;
      case 'output_audio_buffer.stopped':
      case 'output_audio_buffer.cleared': if(state.phase==='speaking')update({phase:'listening'});break;
    }
  }
  async function connect(){
    if(!navigator.mediaDevices?.getUserMedia||typeof RTCPeerConnection==='undefined'||!crypto.randomUUID){
      fail('此窗口无法使用实时语音。请通过云舱应用、HTTPS 或本机入口打开。');return;
    }
    try{context=new AudioContext();void context.resume().catch(()=>{});}catch{/* Native activity events remain available. */}
    let capture:MediaStream;
    try{capture=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false});}
    catch(error){
      const name=(error as DOMException)?.name;
      fail(name==='NotAllowedError'||name==='SecurityError'?'请允许使用麦克风，再开始语音聊天。':name==='NotFoundError'?'没有找到麦克风，请连接后重试。':'麦克风暂时无法使用，请检查设备后重试。');return;
    }
    if(closed||document.hidden){capture.getTracks().forEach(track=>track.stop());if(!closed)fail('会话已离开前台，请返回后重新开始。');return;}
    stream=capture;update({phase:'connecting'});
    try{
      callId=crypto.randomUUID();
      peer=new RTCPeerConnection();
      inputLevel=level(capture);
      output=new Audio();output.autoplay=true;output.setAttribute('playsinline','');
      peer.ontrack=event=>{
        if(closed||!output||event.track.kind!=='audio')return;
        const media=event.streams[0]??new MediaStream([event.track]);
        output.srcObject=media;outputLevel=level(media);void play();
      };
      peer.oniceconnectionstatechange=()=>{
        clearTimeout(disconnected);
        if(peer?.iceConnectionState==='failed')fail('语音网络连接失败，请检查网络后重试。');
        else if(peer?.iceConnectionState==='disconnected')disconnected=setTimeout(()=>fail('语音连接已中断，可以重新开始。'),6500);
      };
      for(const track of capture.getAudioTracks()){
        track.onended=()=>fail('麦克风连接已断开。');peer.addTrack(track,capture);
      }
      channel=peer.createDataChannel('oai-events');
      channel.onmessage=onMessage;
      channel.onopen=()=>{
        if(closed)return;
        clearTimeout(deadline);update({phase:'listening'});meter=setInterval(measure,90);
        lastContact=Date.now();heartbeat=setTimeout(()=>void keepAlive(),10000);
      };
      channel.onclose=()=>fail('语音聊天已断开。');
      channel.onerror=()=>fail('实时语音通道连接失败。');
      deadline=setTimeout(()=>fail('连接 Codex 实时语音超时，请检查网络后重试。'),30000);
      await peer.setLocalDescription(await peer.createOffer());
      await gatherOffer(peer,controller.signal);
      if(closed)return;
      offered=true;
      const answer=await apiPost<{callId:string;sdp:string}>(base+'start',{callId,sdp:peer.localDescription!.sdp},26000,controller.signal);
      if(closed)return;
      if(answer.callId!==callId||typeof answer.sdp!=='string')throw Error('主机未确认本次语音连接。');
      await peer.setRemoteDescription({type:'answer',sdp:answer.sdp});
    }catch(error){if(!closed)fail(errorText(error));}
  }
  void connect();
  return {stop,mute,play};
}
