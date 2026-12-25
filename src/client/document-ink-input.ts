import {isPhoneWorkspace} from './workspace-layout';
import {computerStorageKey} from './computer-scope';

const fingerDrawingKey='butler:document-finger-drawing:v1';
export function initialFingerDrawing(view:Window){
  try{
    const saved=view.localStorage.getItem(computerStorageKey(fingerDrawingKey));
    if(saved==='true'||saved==='false')return saved==='true';
  }catch{/* Storage may be unavailable in private browsing. */}
  // A phone in either orientation. Keep the Pencil-first default on tablets.
  return isPhoneWorkspace(view)&&!!view?.matchMedia?.('(any-pointer:coarse)').matches;
}
export function rememberFingerDrawing(view:Window,enabled:boolean){
  try{view.localStorage.setItem(computerStorageKey(fingerDrawingKey),String(enabled));}catch{/* Keep the live editor setting. */}
}

/** Normalize one dispatched batch without changing the browser's pointer ownership. */
export type InkSample=Pick<PointerEvent,'clientX'|'clientY'|'pressure'|'timeStamp'|'pointerId'|'pointerType'>;
export function inkSamples(event:InkSample,coalesced:readonly InkSample[]=[],after=-Infinity):InkSample[] {
  const valid=(p:InkSample)=>p.pointerId===event.pointerId&&p.pointerType===event.pointerType&&[p.clientX,p.clientY,p.pressure,p.timeStamp].every(Number.isFinite)&&p.pressure>=0&&p.pressure<=1;
  const end=Number.isFinite(event.timeStamp)?event.timeStamp:after;
  const byTime=new Map<number,InkSample>();
  for(const p of [...coalesced,event])if(valid(p)&&p.timeStamp>after&&p.timeStamp<=end&&p.timeStamp>=end-120)byTime.set(p.timeStamp,p);
  return [...byTime.values()].sort((a,b)=>a.timeStamp-b.timeStamp).slice(-64);
}
