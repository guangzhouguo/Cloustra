import {expect,it} from 'vitest';
import {createToolWindowStore,type ToolWindowRequest} from '../src/client/tool-window-state';
const request=(threadId='a'):ToolWindowRequest=>({kind:'uw',owner:{computerBase:'/computers/example',threadId,sessionTitle:'private title'}});
const rect={x:18,y:24,width:340,height:690};
function memory(){const values=new Map<string,string>();return {values,getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};}
it('restores the normal UW rectangle across sessions and page lifetimes',()=>{
 const storage=memory(),store=createToolWindowStore(storage),id=store.open(request());store.setGeometry(id,rect,true);expect(store.getSnapshot()[0].maximized).toBe(false);store.remove(id);
 const next=store.open(request('b'));expect(store.getSnapshot().find(entry=>entry.id===next)).toMatchObject({rect,maximized:false});
 const restored=createToolWindowStore(storage),reopened=restored.open(request('c'));expect(restored.getSnapshot().find(entry=>entry.id===reopened)).toMatchObject({rect,maximized:false});
 expect([...storage.values.values()].map(value=>JSON.parse(value))).toEqual([{rect,maximized:false}]);
 const magic=restored.open({kind:'magic-space',owner:request().owner});expect(restored.getSnapshot().find(entry=>entry.id===magic)?.rect).toBeNull();
});
it('survives denied, damaged or unreasonable layout storage',()=>{
 const storage=memory(),store=createToolWindowStore(storage),id=store.open(request());store.setGeometry(id,rect,false);const key=[...storage.values.keys()][0];
 for(const bad of ['{',JSON.stringify({rect:{...rect,width:-3},maximized:false}),JSON.stringify({rect:{...rect,x:1e100},maximized:true}),JSON.stringify({rect,maximized:'yes'})]){
  storage.values.set(key,bad);const next=createToolWindowStore(storage);next.open(request());expect(next.getSnapshot()[0]).toMatchObject({rect:null,maximized:false});
 }
 const denied=createToolWindowStore({getItem(){throw Error('disabled');},setItem(){throw Error('disabled');}});const next=denied.open(request());expect(()=>denied.setGeometry(next,rect,false)).not.toThrow();
});
