import {randomUUID} from 'node:crypto';
import {DailyChromePacketReader,packDailyChromeMessage} from '../../src/shared/daily-chrome-wire';
import type {DailyChromeCommand,DailyChromeMessage} from '../../src/shared/daily-chrome';

export function chromeEvent(){const listeners=new Set<(...args:any[])=>void>();return {addListener:(f:(...args:any[])=>void)=>listeners.add(f),removeListener:(f:(...args:any[])=>void)=>listeners.delete(f),emit:(...args:any[])=>{for(const f of [...listeners])f(...args);}};}
/** Only the browser boundary is doubled. Real protocol encoding/decoding and
 * extension state/queues run unchanged; real Chrome coverage is separate. */
export function dailyChromeApi(session:Record<string,unknown>={}){
 const messages:DailyChromeMessage[]=[],reader=new DailyChromePacketReader(),operations:Array<{kind:string;tabId?:number;value?:any}>=[],tabs=new Map<number,any>([[1,{id:1,url:'https://ordinary.example/private',title:'ordinary'}]]);
 const port={onMessage:chromeEvent(),onDisconnect:chromeEvent(),postMessage:(value:unknown)=>{const m=reader.read(value);if(m)messages.push(m);},disconnect:()=>port.onDisconnect.emit()};let next=2;
 const api={
  runtime:{id:'abcdefghijklmnopabcdefghijklmnop',lastError:undefined as {message:string}|undefined,connectNative:(_name:string)=>port,getManifest:()=>({version:'0.1.0'}),onMessage:chromeEvent()},
  storage:{session:{get:async(_keys:unknown)=>structuredClone(session),set:async(value:Record<string,unknown>)=>{Object.assign(session,structuredClone(value));}}},
  tabs:{
   create:async(value:any)=>{const tab={id:next++,url:value.url,title:'',status:'complete'};tabs.set(tab.id,tab);operations.push({kind:'create',tabId:tab.id,value});return {...tab};},
   get:async(tabId:number)=>{operations.push({kind:'get',tabId});const tab=tabs.get(tabId);if(!tab)throw Error('No tab');return {...tab};},
   update:async(tabId:number,value:any)=>{operations.push({kind:'update',tabId,value});const tab=tabs.get(tabId);if(!tab)throw Error('No tab');Object.assign(tab,value);return {...tab};},
   remove:async(tabId:number)=>{operations.push({kind:'remove',tabId});tabs.delete(tabId);api.tabs.onRemoved.emit(tabId,{windowId:1,isWindowClosing:false});},
   query:async()=>{throw Error('Must not enumerate ordinary Chrome tabs');},onCreated:chromeEvent(),onRemoved:chromeEvent(),onUpdated:chromeEvent(),onActivated:chromeEvent(),
  },
  debugger:{
   attach:async(target:any,_version:string)=>{operations.push({kind:'attach',tabId:target.tabId});if(target.tabId===1)throw Error('Ordinary tab accessed');},
   detach:async(target:any)=>{operations.push({kind:'detach',tabId:target.tabId});},
   sendCommand:async(target:any,method:string,params?:any):Promise<any>=>{operations.push({kind:method,tabId:target.tabId,value:params});if(method==='Page.getResourceTree')return {frameTree:{frame:{id:'frame-'+target.tabId},resources:[]}};if(method==='Page.addScriptToEvaluateOnNewDocument')return {identifier:'script-'+target.tabId};if(method==='Network.streamResourceContent')return {bufferedData:''};if(method==='Page.getNavigationHistory')return {currentIndex:0,entries:[{id:1,url:'about:blank'}]};return {result:{value:undefined}};},
   onEvent:chromeEvent(),onDetach:chromeEvent(),
  },
  search:{query:async(value:any)=>{operations.push({kind:'search',tabId:value.tabId,value});}},
  webNavigation:{onCreatedNavigationTarget:chromeEvent()},
 };
 const request=(command:DailyChromeCommand,sourceId=randomUUID(),epoch?:string)=>{const hello=messages.find(m=>m.type==='hello');if(!hello)throw Error('Extension has not connected');const requestId=randomUUID();for(const p of packDailyChromeMessage({version:'daily-chrome/1',type:'request',epoch:epoch??hello.epoch,sourceId,requestId,command}))port.onMessage.emit(p);return {sourceId,requestId};};
 const response=(requestId:string)=>messages.find((m):m is Extract<DailyChromeMessage,{type:'response'}>=>m.type==='response'&&m.requestId===requestId);
 const events=()=>messages.filter((m):m is Extract<DailyChromeMessage,{type:'event'}>=>m.type==='event');
 return {api,port,messages,operations,tabs,session,request,response,events};
}
