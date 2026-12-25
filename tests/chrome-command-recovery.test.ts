import {expect,it} from 'vitest';
import {createChromeSession} from '../src/client/chrome-browser/session';
import type {ChromeCommand,ChromeReceipt,ChromeTabView} from '../src/shared/chrome-browser';

function fixture(options:{navigate?:boolean;loseLease?:boolean;readFails?:boolean;malformed?:boolean;partialBatch?:boolean;confirmed?:boolean}={}){
 let current:ChromeTabView={tabId:'recovery-tab',documentId:'before-doc',leaseId:'recovery-lease',title:'Before',url:'https://fixture.test/before',loading:false};
 const writes:ChromeCommand[][]=[],snapshots:string[]=[];let reads=0,release=()=>{},deliver:((value:any)=>void)|undefined;
 const gate=new Promise<void>(resolve=>release=resolve);
 const session=createChromeSession({get:async()=>{if(options.readFails&&writes.length)throw Error('source unavailable');return {available:true,renderProtocol:1,commandBatchSize:16,tabs:[current]} as any;},post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/takeover'))throw Error('Recovery must not take control');
  if(path.endsWith('/snapshot')){snapshots.push(body.documentId);return {documentId:current.documentId,revision:0,snapshotId:'snapshot',data:btoa(JSON.stringify({documentId:current.documentId,revision:0,appliedLeaseId:options.confirmed?current.leaseId:null,appliedSeq:options.confirmed&&writes.length?1:0,nodes:[{id:1,tag:'body',children:[{id:2,text:current.title}]}]}))} as any;}
  if(path.endsWith('/updates')){reads++;return new Promise<any>(resolve=>{deliver=resolve;signal.addEventListener('abort',()=>resolve(undefined),{once:true});});}
  if(!path.endsWith('/command'))throw Error(path);
  const commands:ChromeCommand[]=body.commands??[body];writes.push(commands);await gate;
  if(options.navigate)current={...current,documentId:'after-doc',title:'Next page',url:'https://fixture.test/next'};
  if(options.loseLease)current={...current,leaseId:undefined};
  const receipt=(c:ChromeCommand,phase:ChromeReceipt['phase']):ChromeReceipt=>({requestId:options.malformed?'wrong-request':c.requestId,leaseId:c.leaseId,seq:c.seq,phase});
  const receipts=commands.map(c=>receipt(c,'unknown'));
  return (body.commands?{receipts:options.partialBatch?receipts.slice(0,1):receipts}:receipts[0]) as any;
 }});
 return {session,writes,snapshots,release,reads:()=>reads,deliver:()=>deliver?.({documentId:current.documentId,fromRevision:0,toRevision:1,changes:[{documentId:current.documentId,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:2,text:'Live source after recovery'}]}]})};
}

it('follows the actual new document after an uncertain link receipt without repeating the click',async()=>{
 const t=fixture({navigate:true});try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');t.session.dispatch({kind:'click',nodeId:3});await expect.poll(()=>t.writes.length).toBe(1);t.session.dispatch({kind:'click',nodeId:4});t.release();
  await expect.poll(()=>t.session.getSnapshot().snapshot?.documentId).toBe('after-doc');expect(t.session.getSnapshot().status).toBe('ready');expect(t.session.getSnapshot().pending).toBe(0);expect(t.writes.flat().map(c=>c.action)).toEqual([{kind:'click',nodeId:3}]);expect(t.snapshots).toEqual(['before-doc','after-doc']);
 }finally{t.release();t.session.dispose();}
});

it('resumes same-document updates while retaining the uncertain outcome warning',async()=>{
 const t=fixture();try{t.session.setVisible(true);await expect.poll(()=>t.reads()).toBe(1);t.session.dispatch({kind:'click',nodeId:3});t.release();await expect.poll(()=>t.reads()).toBe(2);t.deliver();await expect.poll(()=>JSON.stringify(t.session.getSnapshot().deltas)).toContain('Live source after recovery');expect(t.session.getSnapshot().status).toBe('ready');expect(t.session.getSnapshot().error).toContain('核对');expect(t.writes).toHaveLength(1);
 }finally{t.release();t.session.dispose();}
});

it('clears uncertainty only when the source snapshot confirms the matching applied sequence',async()=>{
 const t=fixture({confirmed:true});try{t.session.setVisible(true);await expect.poll(()=>t.reads()).toBe(1);t.session.dispatch({kind:'click',nodeId:3});t.release();await expect.poll(()=>t.reads()).toBe(2);expect(t.session.getSnapshot().error).toBe('');expect(t.session.getSnapshot().snapshot?.appliedSeq).toBe(1);expect(t.writes).toHaveLength(1);
 }finally{t.release();t.session.dispose();}
});

it('reads the current page after a batch stops at its first unknown receipt',async()=>{
 const t=fixture({partialBatch:true});try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');t.session.dispatch({kind:'edit',nodeId:3,value:'one'});t.session.dispatch({kind:'edit',nodeId:3,value:'two'});t.release();await expect.poll(()=>t.snapshots.length).toBe(2);expect(t.writes[0]).toHaveLength(2);expect(t.writes).toHaveLength(1);expect(t.session.getSnapshot().status).toBe('ready');
 }finally{t.release();t.session.dispose();}
});

it('does not take control or fetch a new snapshot after ownership changes during uncertainty',async()=>{
 const t=fixture({loseLease:true});try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');t.session.dispatch({kind:'click',nodeId:3});t.release();await expect.poll(()=>t.session.getSnapshot().tabs[0]?.leaseId).toBeUndefined();expect(t.snapshots).toEqual(['before-doc']);expect(t.writes).toHaveLength(1);expect(t.session.getSnapshot().busy).toBe(false);
 }finally{t.release();t.session.dispose();}
});

it.each([{readFails:true},{malformed:true}])('keeps a genuine failed read or invalid receipt visible: %j',async options=>{
 const t=fixture(options);try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');t.session.dispatch({kind:'click',nodeId:3});t.release();await expect.poll(()=>t.session.getSnapshot().status).toBe('offline');expect(t.session.getSnapshot().error).not.toBe('');expect(t.writes).toHaveLength(1);expect(t.snapshots).toEqual(['before-doc']);
 }finally{t.release();t.session.dispose();}
});
