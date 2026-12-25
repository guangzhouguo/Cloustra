import {useEffect,useRef,type ComponentProps} from 'react';
import type {SurfaceController} from './surface-frame';
import {ChromeSurface} from './ChromeSurface';
import type {ResidentChromeTab} from './resident-tabs';
type Resource={documentId:string;id:string;mime:string;bytes:Uint8Array};
type SurfaceProps=ComponentProps<typeof ChromeSurface>;
type Entry=ResidentChromeTab;
type Props=Omit<SurfaceProps,'onResource'|'snapshot'|'deltas'> & {surfaceKey:string|null;entries:Entry[];enabled:boolean;blocked:boolean;onResource:(id:string)=>Promise<Resource|undefined>};
function SavedSurface({entry,active,blocked,onResource,...props}:Omit<Props,'surfaceKey'|'entries'|'enabled'>&{entry:Entry;active:boolean}){
 const controller=useRef<SurfaceController>(undefined),wanted=useRef(new Set<string>()),delivered=useRef(new Set<string>()),loading=useRef(new Set<string>()),generation=useRef(0),current=useRef({active,onResource,onController:props.onController});if(current.current.active!==active)generation.current++;current.current={active,onResource,onController:props.onController};
 const resource=(id:string)=>{wanted.current.add(id);if(!current.current.active||delivered.current.has(id)||loading.current.has(id))return;loading.current.add(id);const started=generation.current;void current.current.onResource(id).then(value=>{if(value?.documentId===entry.snapshot.documentId&&controller.current){controller.current.resource(value.id,value.mime,value.bytes);delivered.current.add(id);}}).catch(()=>{}).finally(()=>{loading.current.delete(id);if(started!==generation.current&&current.current.active&&controller.current&&!delivered.current.has(id))resource(id);});};
 useEffect(()=>{if(active){current.current.onController?.(controller.current);for(const id of wanted.current)resource(id);if(!blocked)controller.current?.resumeEditing();}},[active,blocked]);
 return <div className="chrome-local-view" aria-hidden={!active} style={{visibility:active?'inherit':'hidden'}} inert={!active||blocked}><ChromeSurface {...props} snapshot={entry.snapshot} deltas={entry.deltas} active={active} onDrafts={count=>{if(current.current.active)props.onDrafts?.(count);}} onAction={action=>current.current.active&&!blocked?props.onAction(action):undefined} onResync={()=>{if(current.current.active)props.onResync();}} onMedia={id=>{if(current.current.active&&!blocked)props.onMedia?.(id);}} onZoom={factor=>{if(current.current.active)props.onZoom?.(factor);}} onResource={resource} onController={value=>{controller.current=value;if(current.current.active){current.current.onController?.(value);if(value&&!blocked)value.resumeEditing();}if(value)for(const id of wanted.current)resource(id);}}/></div>;
}
/** The session owns retention, permissions, expiry and the model budget. */
export function RetainedChromeSurfaces({surfaceKey,entries,enabled,...props}:Props){
 return <div className="chrome-local-views" hidden={!enabled}>{entries.map(entry=><SavedSurface {...props} key={entry.key} entry={entry} active={enabled&&entry.key===surfaceKey}/>)}</div>;
}
