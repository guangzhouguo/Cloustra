import {uiText} from '../language';
import {createContext,useContext,useEffect,useState,type ReactNode} from 'react';
import {createAudioAnalyser,RoomEvent,Track,type Participant,type Room} from 'livekit-client';

const Levels=createContext<{local?:Participant;volume?:number;speakers:Map<Participant,number>}>({speakers:new Map()});

// Only the icons consume this context. Both local icons share one analyser on the published mic.
export function MicrophoneLevels({room,children}:{room?:Room;children:ReactNode}){
  const [speakers,setSpeakers]=useState(new Map<Participant,number>());
  const [volume,setVolume]=useState<number>();
  const local=room?.localParticipant;
  const track=local?.isMicrophoneEnabled?local.getTrackPublication(Track.Source.Microphone)?.audioTrack:undefined;
  const source=track?.mediaStreamTrack;
  useEffect(()=>{
    setSpeakers(new Map());
    if(!room)return;
    const update=(active:Participant[])=>setSpeakers(new Map(active.map(person=>[person,Math.max(1,Math.ceil(4*person.audioLevel))])));
    room.on(RoomEvent.ActiveSpeakersChanged,update);
    return ()=>{room.off(RoomEvent.ActiveSpeakersChanged,update);};
  },[room]);
  useEffect(()=>{
    setVolume(undefined);
    if(!track || !source)return;
    let meter:ReturnType<typeof createAudioAnalyser>;
    try {meter=createAudioAnalyser(track,{cloneTrack:false,fftSize:1024});}
    catch {return;} // LiveKit speaker events still work without Web Audio.
    const {analyser}=meter,buffer=new Float32Array(analyser.fftSize);
    const read=()=>{
      if(analyser.context.state!=='running'){setVolume(undefined);return;}
      if(!source.enabled || source.muted || source.readyState==='ended'){setVolume(0);return;}
      analyser.getFloatTimeDomainData(buffer);
      let power=0;
      for(const sample of buffer)power+=sample*sample;
      const rms=Math.sqrt(power/buffer.length);
      setVolume(rms<.003?0:rms<.01?1:rms<.035?2:rms<.125?3:4);
    };
    read();
    const timer=window.setInterval(read,90);
    return ()=>{window.clearInterval(timer);void meter.cleanup().catch(()=>{});};
  },[track,source]);
  return <Levels.Provider value={{local,volume,speakers}}>{children}</Levels.Provider>;
}

export function MicrophoneIcon({person,decorative=false}:{person?:Participant;decorative?:boolean}){
  const {local,volume,speakers}=useContext(Levels);
  const muted=!person?.isMicrophoneEnabled;
  const level=muted?0:(person===local?volume:undefined)??speakers.get(person)??0;
  const label=muted?'麦克风已关闭':level?'正在说话，音量 '+level+'/4':'麦克风已开启';
  return <span className="meeting-mic" data-level={muted?'muted':level} role="img"
    aria-hidden={decorative} aria-label={uiText(label)} title={uiText(label)}>
    <svg viewBox="0 0 36 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
      {muted?<path d="M2 2l16 16M7 7v3a3 3 0 0 0 4 2.8M13 8V5a3 3 0 0 0-5.4-1.8M4 10a6 6 0 0 0 10 4.5M16 10l-.2 1.5M10 16v2"/>:
        <><rect x="7" y="2" width="6" height="11" rx="3"/><path d="M4 10a6 6 0 0 0 12 0M10 16v2"/></>}
      {[0,1,2,3].map(i=><path key={i} d={'M'+(21+i*4)+' 16v-'+(3+3*i)} strokeWidth="2.5" opacity={level>i?1:.22}/>)}
    </svg>
  </span>;
}
