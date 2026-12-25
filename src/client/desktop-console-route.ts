import type {DirectController,DirectSnapshot} from './direct-controller';
type Selection={id:number;preference:'cloud'|'direct'};
type Bridge={report(state:Pick<DirectSnapshot,'preference'|'state'|'reason'>&{requestId?:number}):Promise<Selection|undefined>;onSelect(callback:(selection:Selection)=>void):()=>void};
declare global {interface Window {cloustraConsoleRoute?:Bridge}}
/** The desktop can select a carrier, not issue business operations. */
export function bindDesktopConsoleRoute(controller:DirectController,bridge:Bridge){
 let closed=false,lastSelection=0;
 const apply=(selection?:Selection)=>{
  if(closed||!selection||!Number.isSafeInteger(selection.id)||selection.id<lastSelection||!['cloud','direct'].includes(selection.preference))return;
  lastSelection=selection.id;
  controller.setPreference(selection.preference);void report(selection.id);
 };
 const report=async(requestId?:number)=>{
  const {preference,state,reason}=controller.snapshot;
  try{const selection=await bridge.report({preference,state,reason,...(requestId?{requestId}:{})});if(!closed)apply(selection);}catch{/* An old/closed desktop must not affect the web app. */}
 };
 const unsubscribe=controller.subscribe(()=>void report()),stop=bridge.onSelect(apply);void report();
 return()=>{closed=true;unsubscribe();stop();};
}
