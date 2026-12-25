import {useEffect,useRef,useState} from 'react';
import type {TownLayout} from '../../shared/town-layout';
import {createTownLayoutIO} from './town-layout-io';
import {readTownLayout,saveTownLayout} from './town-state';
import {TownLayoutSync} from './town-layout-sync';
import {watchTownLayout} from './watch-town-layout';
const storage=()=>{try{return window.localStorage;}catch{return undefined;}};
/** Host owns shared geometry. Each tab keeps its own unsent edits for recovery. */
export function useTownLayout(scope:string,active:boolean,ready:boolean){
 const [,render]=useState(0),watch=useRef<ReturnType<typeof watchTownLayout>|null>(null),mounted=useRef(true);
 const [{sync,io}]=useState(()=>{
  const local=storage();let tabId='session',recovery:unknown,legacy=false;
  try{tabId=sessionStorage.getItem('butler:office-client')??crypto.randomUUID();sessionStorage.setItem('butler:office-client',tabId);legacy=local?.getItem(scope)!==null&&local?.getItem(scope)!==undefined;recovery=JSON.parse(local?.getItem(scope+':pending:'+tabId)??'null');}catch{/* Storage is optional. */}
  const initial=readTownLayout(local,scope);legacy=legacy&&(initial.windows.length>0||Object.keys(initial.assignments).length>0);
  const pendingKey=scope+':pending:'+tabId;
  const io=createTownLayoutIO();
  const engine=new TownLayoutSync({initial,legacy,recovery,io,onChange:()=>{
   saveTownLayout(local,scope,engine.layout);try{local?.setItem(pendingKey,JSON.stringify(engine.recovery));}catch{/* Memory keeps unsent edits. */}
   if(mounted.current)render(n=>n+1);
  }});
  return {sync:engine,io};
 });
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  if(!active||!ready)return;
  const observer=watchTownLayout('town',sync);watch.current=observer;
  return()=>{observer.stop();watch.current=null;};
 },[sync,active,ready]);
 return {layout:sync.layout,loaded:sync.loaded,postOfficeSupported:io.postOfficeSupported,marketPositionSupported:io.marketPositionSupported,hiddenBuildingsSupported:io.hiddenBuildingsSupported,refresh:()=>watch.current?.refresh(),change:(update:TownLayout|((before:TownLayout)=>TownLayout))=>{sync.change(typeof update==='function'?update:()=>update);watch.current?.edit();}};
}
