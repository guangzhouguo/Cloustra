import {it,expect,vi,beforeEach} from 'vitest';
import {createChromeSession} from '../src/client/chrome-browser/session';
import {documentReadCache} from '../src/client/document-read-cache';
import {clearAccess} from '../src/client/api';
beforeEach(()=>documentReadCache.clear());
it('clears a removed source after an update read returns Gone instead of leaving a frozen offline page',async()=>{
 const current={tabId:'closed',documentId:'closed-doc',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false};let gone=false;
 const session=createChromeSession({get:async()=>({available:true,networkProtocol:1,tabs:gone?[]:[current]}) as any,post:async(path:string)=>{
  if(path.endsWith('/snapshot'))return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;
  if(path.endsWith('/updates')){gone=true;throw Object.assign(Error('Source closed'),{status:410});}throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().snapshot).toBeNull();await expect.poll(()=>session.getSnapshot().tabs).toEqual([]);expect(session.getSnapshot()).toMatchObject({selected:null,status:'ready',error:''});}finally{session.dispose();}
});
it('does not send the same viewport a second time after the first page was sized',async()=>{
 const current={tabId:'size-tab',documentId:'size-doc',leaseId:'size-lease',title:'page',url:'https://fixture.test/',loading:false},commands:any[]=[];let release=()=>{};const gate=new Promise<void>(r=>release=r);
 const session=createChromeSession({getViewport:()=>({width:390,height:700}),get:async()=>({available:true,tabs:[current]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/takeover'))return current as any;
  if(path.endsWith('/command')){commands.push(body);if(commands.length===2)await gate;return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}
  if(path.endsWith('/snapshot'))return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;
  if(path.endsWith('/updates'))return new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');session.dispatch({kind:'viewport',width:390,height:700});await Promise.resolve();expect(commands).toHaveLength(1);session.dispatch({kind:'viewport',width:390,height:600});await expect.poll(()=>commands.length).toBe(2);session.dispatch({kind:'viewport',width:390,height:700});expect(session.getSnapshot().pending).toBe(2);release();await session.settle();expect(commands.map(c=>c.action.height)).toEqual([700,600,700]);}finally{release();session.dispose();}
});
it('cannot repopulate the read cache when an old component unmounts after access is cleared',async()=>{
 const current={tabId:'revoked-tab',documentId:'revoked-doc',leaseId:'revoked-lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'revoked-view',documentId:'revoked-doc',leaseId:'revoked-lease',lastSeq:0}};
 const session=createChromeSession({get:async()=>({available:true,tabs:[current],renderProtocol:1}) as any,post:async(path:string,_body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot'))return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;
  if(path.endsWith('/updates'))return new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');clearAccess();await documentReadCache.clear();session.dispose();await new Promise(r=>setTimeout(r,0));expect(await documentReadCache.read('/api/browser/chrome/replica/revoked-tab/revoked-doc/revoked-lease/revoked-view')).toBeUndefined();}finally{session.dispose();}
});

it('does not redownload the active page just to compact its optional saved replica',async()=>{
 const current={tabId:'live-tab',documentId:'live-doc',leaseId:'live-lease',title:'page',url:'https://fixture.test/',loading:false};let snapshots=0,reads=0;
 const session=createChromeSession({get:async()=>({available:true,tabs:[current]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/takeover'))return current as any;
  if(path.endsWith('/snapshot')){snapshots++;return {snapshotId:'s',documentId:'live-doc',revision:0,data:btoa(JSON.stringify({documentId:'live-doc',revision:0,nodes:[{id:1,tag:'body'}]}))} as any;}
  if(path.endsWith('/updates')){if(++reads>10)return new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));const revision=body.afterRevision+1;return {documentId:'live-doc',fromRevision:body.afterRevision,toRevision:revision,changes:[{documentId:'live-doc',revision,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:2,text:'x'.repeat(240000)}]}]} as any;}throw Error(path);
 }});const stop=session.subscribe(()=>{const s=session.getSnapshot();if(s.deltas.length)queueMicrotask(()=>session.rendered('live-doc',s.deltas.at(-1)!.revision));});
 try{session.setVisible(true);await expect.poll(()=>reads).toBe(11);expect(snapshots).toBe(1);}finally{stop();session.dispose();}
});

it('keeps document resources in the shared read cache and revalidates their document scope',async()=>{
 let current={tabId:'resource-tab',documentId:'resource-doc',leaseId:'resource-lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'resource-view',documentId:'resource-doc',leaseId:'resource-lease',lastSeq:0}},downloads=0;
 const create=()=>createChromeSession({get:async()=>({available:true,tabs:[current],renderProtocol:1}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot'))return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;
  if(path.endsWith('/resource')){downloads++;return {id:body.id,mime:'image/png',size:3,offset:0,data:btoa('png')} as any;}
  if(path.endsWith('/updates'))return new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));throw Error(path);
 }});
 let session=create();try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');expect((await session.resource('image'))?.bytes).toEqual(new Uint8Array([112,110,103]));session.dispose();session=create();session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');expect((await session.resource('image'))?.bytes).toEqual(new Uint8Array([112,110,103]));expect(downloads).toBe(1);
  current={...current,documentId:'resource-new-doc',view:{...current.view,documentId:'resource-new-doc'}};session.reconnect();await expect.poll(()=>session.getSnapshot().snapshot?.documentId).toBe(current.documentId);await session.resource('image');expect(downloads).toBe(2);
 }finally{session.dispose();}
});

it('learns host capabilities when a new tab opens before the initial status reply',async()=>{
 const current={tabId:'early-tab',documentId:'early-doc',leaseId:'early-lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'early-view',documentId:'early-doc',leaseId:'early-lease',lastSeq:0}};let reads=0;
 const session=createChromeSession({get:async(_path:string,signal=new AbortController().signal)=>{const value={available:true,tabs:[],renderProtocol:1,commandBatchSize:16};if(++reads===1)return await new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(value),{once:true}));return value as any;},post:async(path:string,_body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/open'))return current as any;
  if(path.endsWith('/snapshot'))return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;
  if(path.endsWith('/updates'))return new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>reads).toBe(1);await session.open(current.url);expect(session.getSnapshot().status).toBe('ready');expect(session.getSnapshot().viewSupported).toBe(true);}finally{session.dispose();}
});

it('shows a newly opened tab without waiting for a redundant status read',async()=>{
 const current={tabId:'opened',documentId:'opened-doc',leaseId:'opened-lease',title:'first content',url:'https://fixture.test/',loading:true};let statusReads=0,release=()=>{};
 const session=createChromeSession({get:async()=>{if(++statusReads===1)return {available:true,tabs:[]} as any;return await new Promise<any>(r=>release=()=>r({available:true,tabs:[current]}));},post:async(path:string,_body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/open'))return current as any;
  if(path.endsWith('/snapshot'))return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body',children:[{id:2,text:'first content'}]}]}))} as any;
  if(path.endsWith('/updates'))return await new Promise<any>(r=>signal.addEventListener('abort',()=>r(undefined),{once:true}));throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');const opening=session.open(current.url);await expect.poll(()=>session.getSnapshot().snapshot?.documentId).toBe('opened-doc');expect(statusReads).toBe(1);release();await opening;}finally{release();session.dispose();}
});

it('reuses a validated tab replica including already rendered changes when switching tabs',async()=>{
 const tabs=['a','b'].map(id=>({tabId:id,documentId:'doc-'+id,leaseId:'lease-'+id,title:id,url:'https://fixture.test/'+id,loading:false,view:{mode:'local' as const,viewId:'view-'+id,documentId:'doc-'+id,leaseId:'lease-'+id,lastSeq:0}}));
 const downloads:string[]=[],revisions:{tab:string;revision:number}[]=[];let changed=false;
 const session=createChromeSession({get:async()=>({available:true,tabs,renderProtocol:1}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot')){downloads.push(body.tabId);return {snapshotId:'s',documentId:body.documentId,revision:0,data:btoa(JSON.stringify({documentId:body.documentId,revision:0,nodes:[{id:1,tag:'body',children:[{id:2,text:'initial'}]}],title:body.tabId,url:'https://fixture.test/'}))} as any;}
  if(path.endsWith('/updates')){revisions.push({tab:body.tabId,revision:body.afterRevision});if(body.tabId==='a'&&!changed){changed=true;return {documentId:'doc-a',fromRevision:0,toRevision:1,changes:[{documentId:'doc-a',revision:1,appliedLeaseId:'lease-a',appliedSeq:0,ops:[{kind:'text',id:2,text:'updated'}]}]} as any;}return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(undefined as any),{once:true}));}
  throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>revisions.length).toBe(2);session.rendered('doc-a',1);await session.selectTab('b');await session.selectTab('a');expect(downloads).toEqual(['a','b']);expect(revisions.at(-1)).toEqual({tab:'a',revision:1});expect(JSON.stringify(session.getSnapshot().deltas)).toContain('updated');
  tabs[0]={...tabs[0],documentId:'new-a',view:{...tabs[0].view,documentId:'new-a'}};await session.selectTab('b');await session.selectTab('a');expect(downloads).toEqual(['a','b','a']);expect(session.getSnapshot().snapshot?.documentId).toBe('new-a');
 }finally{session.dispose();}
});

it('resumes the unchanged local document from its received revision without downloading the snapshot again',async()=>{
 const current={tabId:'tab',documentId:'doc',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'view',documentId:'doc',leaseId:'lease',lastSeq:0}};
 let snapshots=0,reads=0;const revisions:number[]=[];
 const session=createChromeSession({get:async()=>({available:true,tabs:[current],renderProtocol:1}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot')){snapshots++;return {snapshotId:'s',documentId:'doc',revision:0,data:btoa(JSON.stringify({documentId:'doc',revision:0,nodes:[{id:1,tag:'body'}],title:'page',url:current.url}))} as any;}
  if(path.endsWith('/updates')){revisions.push(body.afterRevision);if(++reads===1)return {documentId:'doc',fromRevision:0,toRevision:1,changes:[{documentId:'doc',revision:1,appliedLeaseId:'lease',appliedSeq:0,ops:[]}]} as any;return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(undefined as any),{once:true}));}
  throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>reads).toBe(2);session.rendered('doc',1);const snapshot=session.getSnapshot().snapshot;session.setVisible(false);session.setVisible(true);await expect.poll(()=>reads).toBe(3);expect(snapshots).toBe(1);expect(revisions).toEqual([0,1,1]);expect(session.getSnapshot().snapshot).toBe(snapshot);await session.selectTab('tab');expect(snapshots).toBe(1);}finally{session.dispose();}
});

it('retains the local replica across a connection route change while revalidating the lease',async()=>{
 let current={tabId:'route-tab',documentId:'route-doc',leaseId:'route-lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'route-view',documentId:'route-doc',leaseId:'route-lease',lastSeq:0}},snapshots=0,reads=0;
 const session=createChromeSession({get:async()=>({available:true,tabs:[current],renderProtocol:1}) as any,post:async(path:string,_body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot')){snapshots++;return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;}
  if(path.endsWith('/updates')){reads++;return new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));}throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>reads).toBe(1);session.transportChanged();await expect.poll(()=>reads).toBe(2);expect(snapshots).toBe(1);current={...current,leaseId:'new-lease',view:{...current.view,leaseId:'new-lease'}};session.transportChanged();await expect.poll(()=>reads).toBe(3);expect(snapshots).toBe(2);
 }finally{session.dispose();}
});

function transport(batchSize?:number,unknown=false){
 const current={tabId:'tab',documentId:'document',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false};
 const commands:any[]=[],applied:string[]=[];let statusReads=0,snapshotReads=0,release=()=>{};
 const gate=new Promise<void>(resolve=>release=resolve);
 const session=createChromeSession({get:async()=>{statusReads++;return {available:true,tabs:[current],...(batchSize?{commandBatchSize:batchSize}:{})} as any;},post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('takeover'))return current as any;
  if(path.endsWith('snapshot')){snapshotReads++;return {documentId:current.documentId,revision:0,snapshotId:'snapshot',data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}],title:'page',url:current.url}))} as any;}
  if(path.endsWith('updates'))return await new Promise(resolve=>signal.addEventListener('abort',()=>resolve(undefined as any),{once:true}));
  if(!path.endsWith('command'))throw Error(path);
  commands.push(body);if(commands.length===1)await gate;
  const receipts=(body.commands??[body]).map((command:any)=>{applied.push(command.action.value);return {requestId:command.requestId,leaseId:command.leaseId,seq:command.seq,phase:unknown?'unknown':'dispatched'};});
  return (body.commands?{receipts}:receipts[0]) as any;
 }});
 return {session,commands,applied,release,statusReads:()=>statusReads,snapshotReads:()=>snapshotReads};
}
it('waits for the pending scroll receipt before allowing a local surface transition',async()=>{
 const t=transport(16);try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');t.session.dispatch({kind:'scroll',nodeId:1,top:240,left:0});let settled=false;const waiting=t.session.settle().then(()=>settled=true);await expect.poll(()=>t.commands.length).toBe(1);expect(settled).toBe(false);t.release();await waiting;expect(t.session.getSnapshot().pending).toBe(0);expect(settled).toBe(true);
 }finally{t.release();t.session.dispose();}
});

it('batches queued edits in order without a status round trip for every keystroke',async()=>{
 const t=transport(16);try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');const reads=t.statusReads();
 t.session.dispatch({kind:'edit',nodeId:2,value:'a'});await expect.poll(()=>t.commands.length).toBe(1);
 for(const value of ['ab','abc','abcd','abcde'])t.session.dispatch({kind:'edit',nodeId:2,value});
 expect(t.session.getSnapshot().pending).toBe(5);t.release();await expect.poll(()=>t.session.getSnapshot().pending).toBe(0);
 expect(t.applied).toEqual(['a','ab','abc','abcd','abcde']);expect(t.commands).toHaveLength(2);expect(t.commands[1].commands.map((c:any)=>c.seq)).toEqual([2,3,4,5]);expect(t.statusReads()).toBe(reads);
 }finally{t.release();t.session.dispose();}
});

it('keeps old hosts on single commands while removing redundant edit status reads',async()=>{
 const t=transport();try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');const reads=t.statusReads();
 t.session.dispatch({kind:'edit',nodeId:2,value:'a'});t.session.dispatch({kind:'edit',nodeId:2,value:'ab'});t.release();await expect.poll(()=>t.session.getSnapshot().pending).toBe(0);
 expect(t.applied).toEqual(['a','ab']);expect(t.commands.every(c=>!c.commands)).toBe(true);expect(t.statusReads()).toBe(reads);
 }finally{t.release();t.session.dispose();}
});

it('reads authoritative state after an uncertain receipt without replaying queued work',async()=>{
 const t=transport(16,true);try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');
 t.session.dispatch({kind:'edit',nodeId:2,value:'first'});await expect.poll(()=>t.commands.length).toBe(1);t.session.dispatch({kind:'submit',nodeId:3});t.release();
 await expect.poll(()=>t.snapshotReads()).toBe(2);expect(t.session.getSnapshot().status).toBe('ready');expect(t.session.getSnapshot().error).toContain('核对');expect(t.applied).toEqual(['first']);expect(t.session.getSnapshot().pending).toBe(0);
 t.session.reconnect();await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');expect(t.commands).toHaveLength(1);
 }finally{t.release();t.session.dispose();}
});

it('bounds batches by encoded bytes without dropping intermediate input events',async()=>{
 const t=transport(16);try{t.session.setVisible(true);await expect.poll(()=>t.session.getSnapshot().status).toBe('ready');
 t.session.dispatch({kind:'edit',nodeId:2,value:'first'});await expect.poll(()=>t.commands.length).toBe(1);
 const values=Array.from({length:5},(_,i)=>String(i)+'汉'.repeat(7999));for(const value of values)t.session.dispatch({kind:'edit',nodeId:2,value});t.release();
 await expect.poll(()=>t.session.getSnapshot().pending).toBe(0);expect(t.applied).toEqual(['first',...values]);
 expect(t.commands).toHaveLength(4);expect(t.commands.every(c=>!c.commands||new TextEncoder().encode(JSON.stringify(c)).length<=65536)).toBe(true);
 }finally{t.release();t.session.dispose();}
});

it.each([{changed:true,documentId:'new',status:'ready'},{changed:false,documentId:'old',status:'offline'}])('handles stale batch targets without replay (navigation=$changed)',async({changed,documentId,status})=>{
 let current={tabId:'tab',documentId:'old',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false},writes=0;
 const session=createChromeSession({get:async()=>({available:true,tabs:[current],commandBatchSize:16}) as any,post:async(path:string,_body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('takeover'))return current as any;
  if(path.endsWith('snapshot'))return {documentId:current.documentId,revision:0,snapshotId:'snapshot',data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}],title:'page',url:current.url}))} as any;
  if(path.endsWith('updates'))return await new Promise(resolve=>signal.addEventListener('abort',()=>resolve(undefined as any),{once:true}));
  if(path.endsWith('command')){writes++;if(changed)current={...current,documentId:'new'};throw Object.assign(Error('stale target'),{status:409});}
  throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');session.dispatch({kind:'edit',nodeId:2,value:'navigation trigger'});session.dispatch({kind:'edit',nodeId:2,value:'old queued text'});
 await expect.poll(()=>session.getSnapshot().status).toBe(status);expect(session.getSnapshot().snapshot?.documentId).toBe(documentId);expect(session.getSnapshot().pending).toBe(0);if(changed)expect(session.getSnapshot().error).toBe('');else expect(session.getSnapshot().error).not.toBe('');expect(writes).toBe(1);
 }finally{session.dispose();}
});
it('changes document subscriptions without aborting the navigation command that caused the change',async()=>{
 let current={tabId:'tab',documentId:'old',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false},wake:(()=>void)|undefined,commandSignal:AbortSignal|undefined,finish:(()=>void)|undefined;
 const post=async(path:string,_body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('takeover'))return current;
  if(path.endsWith('snapshot'))return {documentId:current.documentId,revision:0,snapshotId:'snapshot',data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}],title:'page',url:current.url}))};
  if(path.endsWith('updates')){await new Promise<void>((resolve,reject)=>{wake=()=>reject(Object.assign(Error('changed'),{status:409}));signal.addEventListener('abort',()=>resolve(),{once:true});});return undefined;}
  if(path.endsWith('command')){commandSignal=signal;await new Promise<void>(resolve=>finish=resolve);return {requestId:_body.requestId,leaseId:_body.leaseId,seq:_body.seq,phase:'dispatched'};}
  throw Error(path);
 };
 const session=createChromeSession({get:async()=>({available:true,tabs:[current]}) as any,post:post as any});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().snapshot?.documentId).toBe('old');session.navigate('https://fixture.test/new');await expect.poll(()=>!!commandSignal).toBe(true);current={...current,documentId:'new'};wake!();await expect.poll(()=>session.getSnapshot().snapshot?.documentId).toBe('new');expect(commandSignal!.aborted).toBe(false);finish!();}finally{finish?.();session.dispose();}
});

it('recovers a temporary update read failure automatically without replaying commands',async()=>{
 const current={tabId:'tab',documentId:'doc',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false};let reads=0,writes=0,failRead:((e:unknown)=>void)|undefined;
 const session=createChromeSession({get:async()=>({available:true,tabs:[current]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('takeover'))return current as any;
  if(path.endsWith('snapshot'))return {documentId:'doc',revision:0,snapshotId:'snapshot',data:btoa(JSON.stringify({documentId:'doc',revision:0,nodes:[{id:1,tag:'body'}]}))} as any;
  if(path.endsWith('command')){writes++;return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}
  if(path.endsWith('updates')){reads++;if(reads===2)return undefined as any;return await new Promise<any>((resolve,reject)=>{failRead=reject;signal.addEventListener('abort',()=>resolve(undefined),{once:true});});}throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');session.dispatch({kind:'edit',nodeId:2,value:'only once'});await expect.poll(()=>session.getSnapshot().pending).toBe(0);failRead!(Object.assign(Error('temporary upstream error'),{status:503}));await expect.poll(()=>reads,{timeout:5000}).toBeGreaterThanOrEqual(3);expect(session.getSnapshot().status).toBe('ready');expect(session.getSnapshot().error).toBe('');expect(writes).toBe(1);}finally{session.dispose();}
});
it('sizes the Mac page before taking its first displayed snapshot',async()=>{
 const current={tabId:'tab',documentId:'doc',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false};let size:unknown,snapshotSize:unknown;
 const session=createChromeSession({getViewport:()=>({width:390,height:442}),get:async()=>({available:true,tabs:[current]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('takeover'))return current as any;
  if(path.endsWith('command')){size=body.action;return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}
  if(path.endsWith('snapshot')){snapshotSize=size;return {documentId:'doc',revision:0,snapshotId:'snapshot',data:btoa(JSON.stringify({documentId:'doc',revision:0,nodes:[{id:1,tag:'body'}]}))} as any;}
  if(path.endsWith('updates'))return await new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');expect(snapshotSize).toEqual({kind:'viewport',width:390,height:442});}finally{session.dispose();}
});

it('bounds recovery when updates succeeds but the following status read keeps failing',async()=>{
 vi.useFakeTimers();let reads=0,statusReads=0;const current={tabId:'tab',documentId:'doc',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false};
 const session=createChromeSession({get:async()=>{if(++statusReads>1)throw Object.assign(Error('unavailable'),{status:503});return {available:true,tabs:[current]} as any;},post:async(path:string)=>{if(path.endsWith('takeover'))return current as any;if(path.endsWith('snapshot'))return {documentId:'doc',revision:0,snapshotId:'snapshot',data:btoa(JSON.stringify({documentId:'doc',revision:0,nodes:[{id:1,tag:'body'}]}))} as any;if(path.endsWith('updates')){reads++;return undefined as any;}throw Error(path);}});
 try{session.setVisible(true);await vi.advanceTimersByTimeAsync(5000);expect(reads).toBe(4);expect(session.getSnapshot().status).toBe('unavailable');expect(session.getSnapshot().error).toBe('unavailable');}finally{session.dispose();vi.useRealTimers();}
});
it('retains the last applied revision if a replacement snapshot temporarily fails',async()=>{
 vi.useFakeTimers();const current={tabId:'tab',documentId:'doc',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false},after:number[]=[];let snapshots=0;
 const session=createChromeSession({get:async()=>({available:true,tabs:[current]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('takeover'))return current as any;
  if(path.endsWith('snapshot')){snapshots++;if(snapshots===2)throw Object.assign(Error('temporary snapshot failure'),{status:503});const revision=snapshots===1?0:9;return {documentId:'doc',revision,snapshotId:'snapshot',data:btoa(JSON.stringify({documentId:'doc',revision,nodes:[{id:1,tag:'body'}]}))} as any;}
  if(path.endsWith('updates')){after.push(body.afterRevision);if(body.afterRevision>=9)return await new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));const revision=body.afterRevision+1;return {documentId:'doc',fromRevision:body.afterRevision,toRevision:revision,changes:[{documentId:'doc',revision,appliedLeaseId:null,appliedSeq:0,ops:[{kind:'text',id:2,text:'x'.repeat(240000)}]}]} as any;}throw Error(path);
 }});try{session.setVisible(true);await vi.advanceTimersByTimeAsync(5000);expect(after.filter(n=>n===8)).toHaveLength(2);expect(session.getSnapshot().snapshot?.revision).toBe(9);expect(session.getSnapshot().deltas).toEqual([]);expect(session.getSnapshot().status).toBe('ready');}finally{session.dispose();vi.useRealTimers();}
});
it('migrates a legacy full view to local without requesting frames and keeps command sequence',async()=>{
 let current:any={tabId:'tab',documentId:'doc',leaseId:'lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'full',viewId:'old-full',documentId:'doc',leaseId:'lease',lastSeq:17}};const writes:any[]=[],frames:string[]=[];
 const session=createChromeSession({get:async()=>({available:true,renderProtocol:0,sourceViewProtocol:1,tabs:[current]}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/render/mode')){expect(body.mode).toBe('local');current={...current,view:{...current.view,mode:'local',viewId:'local-new'}};return current.view;}
  if(path.includes('/render/')){frames.push(path);throw Error('frame transport removed');}
  if(path.endsWith('/snapshot'))return {documentId:'doc',revision:0,snapshotId:'s',data:btoa(JSON.stringify({documentId:'doc',revision:0,nodes:[{id:1,tag:'body'}]}))} as any;
  if(path.endsWith('/command')){writes.push(body);return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}
  if(path.endsWith('/updates'))return new Promise<any>(resolve=>signal.addEventListener('abort',()=>resolve(undefined),{once:true}));throw Error(path);
 }});try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');expect(session.getViewState()?.mode).toBe('local');session.dispatch({kind:'edit',nodeId:2,value:'local edit'});await expect.poll(()=>writes.length).toBe(1);expect(writes[0]).toMatchObject({viewId:'local-new',seq:18});expect(frames).toEqual([]);}finally{session.dispose();}
});

const popupTab=(id:string)=>({tabId:id,documentId:'doc-'+id,leaseId:'lease-'+id,title:id,url:'https://fixture.test/'+id,loading:false,view:{mode:'local' as const,viewId:'view-'+id,documentId:'doc-'+id,leaseId:'lease-'+id,lastSeq:0}});
const popupSnapshot=(body:any)=>({snapshotId:'s',documentId:body.documentId,revision:0,data:btoa(JSON.stringify({documentId:body.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))});
const untilAbort=(signal:AbortSignal)=>new Promise<any>(resolve=>{if(signal.aborted)resolve(undefined);else signal.addEventListener('abort',()=>resolve(undefined),{once:true});});
it('lets explicit tab selection win over an overlapping popup status',async()=>{
 const a=popupTab('race-a'),b=popupTab('race-b'),c={...popupTab('race-c'),openerTabId:a.tabId};let reads=0,idle:any,auto:any,manual:any;
 const session=createChromeSession({get:async()=>{if(++reads===1)return {available:true,tabs:[a,b],renderProtocol:1} as any;return new Promise<any>(resolve=>{const reply=()=>resolve({available:true,tabs:[a,b,c],renderProtocol:1});if(reads===2)auto=reply;else manual=reply;});},post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{if(path.endsWith('/snapshot'))return popupSnapshot(body) as any;if(path.endsWith('/updates')){if(body.tabId===a.tabId&&!idle)return new Promise<any>(resolve=>idle=()=>resolve(undefined));return untilAbort(signal);}throw Error(path);}});
 try{session.setVisible(true);await expect.poll(()=>!!idle).toBe(true);idle();await expect.poll(()=>!!auto).toBe(true);const choosing=session.selectTab(b.tabId);await expect.poll(()=>!!manual).toBe(true);auto();await new Promise(r=>setTimeout(r,10));manual();await choosing;expect(session.getSnapshot().selected).toBe(b.tabId);}finally{session.dispose();}
});
it('does not serialize later edits behind the redundant tab status read after a generic click',async()=>{
 const current={tabId:'fast-tab',documentId:'fast-doc',leaseId:'fast-lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'fast-view',documentId:'fast-doc',leaseId:'fast-lease',lastSeq:0}};let statusReads=0,release=()=>{};const writes:any[]=[];
 const session=createChromeSession({get:async()=>{if(++statusReads>1)await new Promise<void>(r=>release=r);return {available:true,tabs:[current],renderProtocol:1} as any;},post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{if(path.endsWith('/snapshot'))return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;if(path.endsWith('/updates'))return new Promise<any>(r=>signal.addEventListener('abort',()=>r(undefined),{once:true}));if(path.endsWith('/command')){writes.push(body.action.kind);return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}throw Error(path);}});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');session.dispatch({kind:'click',nodeId:2});await expect.poll(()=>statusReads).toBe(2);session.dispatch({kind:'edit',nodeId:3,value:'不等状态读取'});await expect.poll(()=>writes,{timeout:400}).toEqual(['click','edit']);expect(session.getSnapshot().busy).toBe(false);}finally{release();session.dispose();}
});
it('does not let an older click observation unlock a newer explicit navigation',async()=>{
 const current={tabId:'ordered-tab',documentId:'ordered-doc',leaseId:'ordered-lease',title:'page',url:'https://fixture.test/',loading:false,view:{mode:'local' as const,viewId:'ordered-view',documentId:'ordered-doc',leaseId:'ordered-lease',lastSeq:0}};let reads=0,release=()=>{},finish=()=>{},navigating=false;
 const session=createChromeSession({get:async()=>{if(++reads===2)await new Promise<void>(r=>release=r);return {available:true,tabs:[current],renderProtocol:1} as any;},post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{if(path.endsWith('/snapshot'))return {snapshotId:'s',documentId:current.documentId,revision:0,data:btoa(JSON.stringify({documentId:current.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;if(path.endsWith('/updates'))return new Promise<any>(r=>signal.addEventListener('abort',()=>r(undefined),{once:true}));if(path.endsWith('/command')){if(body.action.kind==='navigate'){navigating=true;await new Promise<void>(r=>finish=r);}return {requestId:body.requestId,leaseId:body.leaseId,seq:body.seq,phase:'dispatched'} as any;}throw Error(path);}});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');session.dispatch({kind:'click',nodeId:2});await expect.poll(()=>reads).toBe(2);session.navigate('https://fixture.test/next');await expect.poll(()=>navigating).toBe(true);expect(session.getSnapshot().busy).toBe(true);release();await new Promise(r=>setTimeout(r,20));expect(session.getSnapshot().busy).toBe(true);finish();await expect.poll(()=>session.getSnapshot().busy).toBe(false);expect(reads).toBe(3);}finally{release();finish();session.dispose();}
});
it('keeps a host homepage unbound across catalog refreshes, visibility and reconnects',async()=>{
 const other={tabId:'other',documentId:'other-doc',leaseId:'other-lease',title:'old search',url:'https://fixture.test/nba',loading:false};
 const post=vi.fn(async()=>{throw Error('open failed');});
 const session=createChromeSession({startOnHomepage:true,get:async()=>({available:true,tabs:[other]}) as any,post:post as any});
 try{
  session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');
  await session.open('https://fixture.test/gpt');expect(session.getSnapshot().error).toBe('open failed');
  await session.refreshCatalog();expect(session.getSnapshot().selected).toBeNull();
  for(const resume of [()=>{session.setVisible(false);session.setVisible(true);},()=>session.transportChanged(),()=>session.reconnect()]){
   resume();await expect.poll(()=>session.getSnapshot().busy).toBe(false);
   expect(session.getSnapshot().selected).toBeNull();expect(session.getSnapshot().snapshot).toBeNull();
  }
  expect(post).toHaveBeenCalledTimes(1);
 }finally{session.dispose();}
});

it.each(['catalog','gone'] as const)('a closed host page returns to its homepage via %s without selecting another tab',async mode=>{
 const current={tabId:'current',documentId:'current-doc',leaseId:'current-lease',title:'current',url:'https://fixture.test/current',loading:false},other={...current,tabId:'other',documentId:'other-doc',leaseId:'other-lease',url:'https://fixture.test/nba'};
 let tabs=[other,current],gone:(e:Error)=>void=()=>{};const reads:string[]=[];
 const session=createChromeSession({startOnHomepage:true,get:async()=>({available:true,tabs,renderProtocol:1}) as any,post:async(path:string,body:any,_timeout=30000,signal=new AbortController().signal)=>{
  if(path.endsWith('/snapshot')){reads.push(body.tabId);return {snapshotId:'s',documentId:body.documentId,revision:0,data:btoa(JSON.stringify({documentId:body.documentId,revision:0,nodes:[{id:1,tag:'body'}]}))} as any;}
  if(path.endsWith('/updates'))return new Promise<any>((resolve,reject)=>{gone=reject;signal.addEventListener('abort',()=>resolve(undefined),{once:true});});throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');await session.selectTab(current.tabId);tabs=[other];
  if(mode==='catalog')await session.refreshCatalog();else gone(Object.assign(Error('Source closed'),{status:410}));
  await expect.poll(()=>session.getSnapshot().selected).toBeNull();expect(session.getSnapshot().snapshot).toBeNull();expect(reads).toEqual(['current']);
 }finally{session.dispose();}
});

it('binds homepage opens to the native portal lifetime and closes unclaimed host pages through an explicit claim',async()=>{
 const pages:any[]=[];let opened:any,claims=0;
 const session=createChromeSession({windowId:'2121b12a-1067-4025-88e2-609199433960',interaction:true,startOnHomepage:true,get:async()=>({available:true,tabs:pages,streamProtocol:1}) as any,stream:async(_s,_r,_h,signal)=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true})),post:async(path:string,input:any)=>{
  if(path.endsWith('/open')){opened=input;const page={tabId:'managed',documentId:'doc',title:'fixture',url:'https://fixture.test/',interaction:{controlled:false,isController:false,canReclaim:false}};pages.push(page);return page as any;}
  if(path.endsWith('/takeover')){claims++;const page=pages.find(t=>t.tabId===input.tabId);Object.assign(page,{leaseId:'lease',interaction:{controlled:true,isController:true,canReclaim:false}});return page;}
  if(path.endsWith('/close')){const page=pages.find(t=>t.tabId===input.tabId);if(!page?.interaction.isController)throw Error('must claim before close');pages.splice(pages.indexOf(page),1);return undefined as any;}
  throw Error(path);
 }});
 try{session.setVisible(true);await expect.poll(()=>session.getSnapshot().status).toBe('ready');await session.open('https://fixture.test/');expect(opened.windowId).toBe('2121b12a-1067-4025-88e2-609199433960');pages[0].leaseId=undefined;pages[0].interaction={controlled:false,isController:false,canReclaim:false};await session.refreshCatalog();await session.closeTab('managed');expect(pages).toHaveLength(0);expect(claims).toBe(2);}finally{session.dispose();}
});
