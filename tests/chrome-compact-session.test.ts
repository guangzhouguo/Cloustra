import {beforeEach,expect,it} from 'vitest';
import {createChromeSession} from '../src/client/chrome-browser/session.js';
import {documentReadCache} from '../src/client/document-read-cache.js';
import {packChromeWire} from '../src/shared/chrome-wire.js';
beforeEach(()=>documentReadCache.clear());
const tab={tabId:'compact',documentId:'document',leaseId:'lease',title:'Page',url:'https://fixture.test/',loading:true};
const stopped=(signal:AbortSignal)=>new Promise<any>(r=>{if(signal.aborted)r(undefined);else signal.addEventListener('abort',()=>r(undefined),{once:true});});
it('negotiates compact data and presents the first slice before later collection arrives',async()=>{
 const formats:any[]=[],snapshot={documentId:tab.documentId,revision:0,title:'Page',url:tab.url,nodes:[{id:1,tag:'body',style:{display:'block'},children:[{id:2,text:'First visible'}]}]},change={documentId:tab.documentId,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'insert',parent:1,before:null,node:{id:3,text:'Later content'}}]};let release=()=>{},reads=0;const gate=new Promise<void>(r=>release=r);
 const session=createChromeSession({get:async()=>({available:true,compactProtocol:1,tabs:[tab]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/takeover'))return tab as any;
  if(path.endsWith('/snapshot')){formats.push(body.format);return {snapshotId:'snapshot',documentId:tab.documentId,revision:0,format:'compact-v1',data:btoa(JSON.stringify(packChromeWire(snapshot)))} as any;}
  if(path.endsWith('/updates')){formats.push(body.format);if(++reads===1){await gate;return {documentId:tab.documentId,fromRevision:0,toRevision:1,changes:[],packed:packChromeWire([change]),more:false} as any;}return stopped(signal);}throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');expect(JSON.stringify(session.getSnapshot().snapshot)).toContain('First visible');expect(JSON.stringify(session.getSnapshot().snapshot)).not.toContain('Later content');expect(formats).toEqual(['compact-v1','compact-v1']);release();await expect.poll(()=>session.getSnapshot().deltas.length).toBe(1);expect(session.getSnapshot().deltas[0]).toEqual(change);expect(reads).toBe(2);}finally{release();session.dispose();}
});
it('uses the original format with an old host and rejects invalid compact references',async()=>{
 for(const compact of [false,true]){let format:any='unset';const session=createChromeSession({get:async()=>({available:true,...(compact?{compactProtocol:1}:{}),tabs:[tab]}) as any,post:async(path:string,body:any,_t=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/takeover'))return tab as any;if(path.endsWith('/snapshot')){format=body.format;return {snapshotId:'snapshot',documentId:tab.documentId,revision:0,...(compact?{format:'compact-v1'}:{}),data:btoa(JSON.stringify(compact?{version:1,styles:[],value:{nodes:[{id:1,style:9}]}}:{documentId:tab.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;}if(path.endsWith('/updates'))return stopped(signal);throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe(compact?'offline':'ready');expect(format).toBe(compact?'compact-v1':undefined);if(compact)expect(session.getSnapshot().snapshot).toBeNull();}finally{session.dispose();}}
});
