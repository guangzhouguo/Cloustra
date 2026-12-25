import {it,expect,afterEach} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {emptyTownLayout,diffTownLayout,applyTownLayoutPatch} from '../src/shared/town-layout';
import {COMMUNITY_HALL_ID,resolveTownBuildings,townBuildingsSchema} from '../src/shared/town-buildings';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';import {createRemoteDispatcher} from '../src/server/remote/dispatcher';import {matchRemoteCall} from '../src/shared/remote/registry';
const id='11111111-1111-4111-8111-111111111111',project='22222222-2222-4222-8222-222222222222';
const building={name:'设计工坊',kind:'research' as const,x:540,y:820};
const cleanup:Array<()=>void>=[];afterEach(()=>cleanup.splice(0).forEach(f=>f()));
function store(){const dir=mkdtempSync(join(tmpdir(),'town-buildings-')),s=new WorkspaceStore(join(dir,'workspace.sqlite'));cleanup.push(()=>{s.close();rmSync(dir,{recursive:true,force:true});});return s;}
it('resolves renamed builtin buildings and independent custom buildings and merges moves separately from renames',()=>{
 const before={...emptyTownLayout(),buildings:{[id]:building}},renamed={...before,buildings:{[id]:{...building,name:'设计实验室'}}},moved={...before,buildings:{[id]:{...building,x:720,y:960}}};
 const merged=applyTownLayoutPatch(moved,diffTownLayout(before,renamed));expect(merged.buildings?.[id]).toMatchObject({name:'设计实验室',x:720,y:960});
 const result=resolveTownBuildings({...merged,buildings:{...merged.buildings,office:{name:'我们的总部',kind:'office',x:220,y:250}}});expect(result).toHaveLength(7);expect(result.find(b=>b.id==='office')?.name).toBe('我们的总部');expect(result.find(b=>b.id===id)?.kind).toBe('research');
});
it('keeps system names on host writes without protecting a user building with the same name and artwork',()=>{
 const s=store();
 const hall={name:'邻里会馆',kind:'library',x:450,y:720};
 const layout={...emptyTownLayout(),hiddenBuildings:[COMMUNITY_HALL_ID,'market'],
  buildings:{[COMMUNITY_HALL_ID]:{...hall,name:'会客厅'},[id]:{...hall,x:750}}};
 const saved=s.updateTownLayout({revision:0,layout});
 expect(saved.layout?.hiddenBuildings).toBeUndefined();
 expect(saved.layout?.buildings?.[COMMUNITY_HALL_ID]).toEqual(hall);
 s.updateTownLayout({revision:saved.revision,layout:{...layout,buildings:{
  [COMMUNITY_HALL_ID]:{...hall,name:'旧名称',x:330},[id]:{...hall,name:'我的会馆',x:750},
 }}});
 expect(s.townLayout().layout?.buildings).toEqual({
  [COMMUNITY_HALL_ID]:{...hall,x:330},[id]:{...hall,name:'我的会馆',x:750},
 });
});
it('adds the postal building to saved towns without resetting existing names or moves',()=>{
 const saved={buildings:{office:{name:'原总部',kind:'office' as const,x:480,y:360},[id]:building}};
 expect(resolveTownBuildings(saved).find(b=>b.id==='post-office')).toMatchObject({kind:'post-office',name:'邮局'});
 const postal=townBuildingsSchema.parse({'post-office':{name:'中央邮局',kind:'post-office',x:630,y:850}});
 const resolved=resolveTownBuildings({buildings:{...saved.buildings,...postal}});
 expect(resolved.find(b=>b.id==='office')).toMatchObject(saved.buildings.office);
 expect(resolved.find(b=>b.id===id)).toMatchObject(building);
 expect(resolved.filter(b=>b.id==='post-office')).toHaveLength(1);
 expect(resolved.find(b=>b.id==='post-office')).toMatchObject({...postal['post-office'],name:'邮局'});
});
it('negotiates custom buildings and retains them when a legacy office client saves unrelated changes',async()=>{
 const s=store(),execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:s,read:async()=>{throw Error('unused');}})),context={accessMode:'local' as const,csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){}};
 const modern={...emptyTownLayout(),buildings:{[id]:building},assignments:{[project]:id}};
 const write=matchRemoteCall('POST','/api/workspace/town-layout?buildings=true',{revision:0,layout:modern});expect(write).not.toBeNull();expect(await execute(write!,context)).toMatchObject({status:200});
 const old=((await execute(matchRemoteCall('GET','/api/workspace/town-layout')!,context)) as {body:any}).body;expect(old.layout.buildings).toBeUndefined();expect(old.layout.assignments[project]).toBeUndefined();
 expect(await execute(matchRemoteCall('POST','/api/workspace/town-layout',{revision:old.revision,layout:{...old.layout,columns:1}})!,context)).toMatchObject({status:200});
 const current=((await execute(matchRemoteCall('GET','/api/workspace/town-layout?buildings=true')!,context)) as {body:any}).body;expect(current.layout.buildings[id]).toEqual(building);expect(current.layout.assignments[project]).toBe(id);expect(current.layout.columns).toBe(1);
 expect(await execute(write!,context)).toMatchObject({status:409});
 expect(()=>s.updateTownLayout({revision:current.revision,layout:{...current.layout,assignments:{[project]:'33333333-3333-4333-8333-333333333333'}}})).toThrow();
});
it('keeps custom room geometry outside old room responses and preserves it on old-client writes',async()=>{
 const s=store();s.updateTownLayout({revision:0,layout:{...emptyTownLayout(),buildings:{[id]:building}}});s.updateTownRoomLayout({revision:0,layout:{[project]:{building:id,x:.4,y:0}}});
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:s,read:async()=>{throw Error('unused');}})),context={accessMode:'local' as const,csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){}};
 const old=((await execute(matchRemoteCall('GET','/api/workspace/town-room-layout?anchors=true')!,context)) as {body:any}).body;expect(old.layout[project]).toBeUndefined();
 await execute(matchRemoteCall('POST','/api/workspace/town-room-layout',{revision:old.revision,layout:{}})!,context);
 const modern=((await execute(matchRemoteCall('GET','/api/workspace/town-room-layout?anchors=true&buildings=true')!,context)) as {body:any}).body;expect(modern.layout[project]).toMatchObject({building:id,x:.4});
});
it('merges the very first move and rename of a default building without overwriting either',()=>{
 const base=emptyTownLayout(),definition={name:'AI中心',kind:'office' as const,x:195,y:225};
 const moved={...base,buildings:{office:{...definition,x:500,y:600}}},renamed={...base,buildings:{office:{...definition,name:'总部'}}};
 expect(applyTownLayoutPatch(moved,diffTownLayout(base,renamed)).buildings?.office).toEqual({...definition,x:500,y:600,name:'总部'});
 expect(applyTownLayoutPatch(renamed,diffTownLayout(base,moved)).buildings?.office).toEqual({...definition,x:500,y:600,name:'总部'});
 expect(applyTownLayoutPatch(base,diffTownLayout(base,renamed)).buildings?.office?.name).toBe('总部');
});
it('preserves the system postal name and saved geometry through a legacy save while filtering newer room identities',async()=>{
 const {legacyTownSnapshot,roomSnapshotForClient}=await import('../src/shared/town-layout-compat');
 const postal={name:'中央邮局',kind:'post-office',x:630,y:850};
 const s=store();s.updateTownLayout({revision:0,layout:{...emptyTownLayout(),buildings:{'post-office':postal},assignments:{[project]:'post-office'}}});
 const old=legacyTownSnapshot(s.townLayout());expect(old.layout?.assignments[project]).toBeUndefined();
 s.updateTownLayout({revision:old.revision,layout:{...old.layout,columns:1}},true);
 expect(s.townLayout().layout).toMatchObject({columns:1,buildings:{'post-office':{...postal,name:'邮局'}},assignments:{[project]:'post-office'}});
 const rooms=s.updateTownRoomLayout({revision:0,layout:{[project]:{building:'post-office',x:0,y:0}}});
 const legacy=roomSnapshotForClient(rooms,false,true);expect(legacy.layout[project]).toBeUndefined();expect(legacy.anchors?.['post-office']).toBeUndefined();
 s.updateTownRoomLayout({revision:rooms.revision,layout:legacy.layout},true);expect(s.townRoomLayout().layout[project]?.building).toBe('post-office');
});
it('negotiates postal layout with last-generation custom-building clients without exposing or erasing it',async()=>{
 const s=store(),postal={name:'中央邮局',kind:'post-office',x:630,y:850},customPostal='33333333-3333-4333-8333-333333333333';
 s.updateTownLayout({revision:0,layout:{...emptyTownLayout(),buildings:{[id]:building,'post-office':postal,[customPostal]:postal},assignments:{[project]:'post-office'}}});
 s.updateTownRoomLayout({revision:0,layout:{[project]:{building:'post-office',x:.25,y:900}}});
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:s,read:async()=>{throw Error('unused');}})),context={accessMode:'local' as const,csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){}};
 const call=async(method:string,path:string,body?:unknown)=>{const request=matchRemoteCall(method,path,body);expect(request).not.toBeNull();const result=await execute(request!,context) as {status:number;body:any};expect(result.status).toBe(200);return result.body;};
 const old=await call('GET','/api/workspace/town-layout?buildings=true');
 expect(old.layout.buildings).toEqual({[id]:building});expect(old.layout.assignments).toEqual({});
 const rooms=await call('GET','/api/workspace/town-room-layout?anchors=true&buildings=true');expect(rooms.layout).toEqual({});expect(rooms.anchors['post-office']).toBeUndefined();
 await call('POST','/api/workspace/town-layout?buildings=true',{revision:old.revision,layout:{...old.layout,columns:3,buildings:{[id]:{...building,name:'旧客户端改名'}},assignments:{[project]:'office'}}});
 const current=await call('GET','/api/workspace/town-layout?buildings=true&postOffice=true');
 expect(current.layout).toMatchObject({columns:3,assignments:{[project]:'post-office'},buildings:{[id]:{name:'旧客户端改名'},'post-office':{...postal,name:'邮局'},[customPostal]:postal}});
 await call('POST','/api/workspace/town-room-layout?anchors=true&buildings=true',{revision:rooms.revision,layout:{}});
 const currentRooms=await call('GET','/api/workspace/town-room-layout?anchors=true&buildings=true&postOffice=true');expect(currentRooms.layout[project]).toEqual({building:'post-office',x:.25,y:900});
 const renamed={...current.layout,buildings:{...current.layout.buildings,'post-office':{...postal,name:'新邮局',x:720}}};
 const written=await call('POST','/api/workspace/town-layout?buildings=true&postOffice=true',{revision:current.revision,layout:renamed});expect(written.layout.buildings['post-office']).toMatchObject({name:'邮局',x:720});
});

it('synchronizes the market position and preserves it when an older client edits another building',async()=>{
 const s=store(),point={x:512,y:640};
 const dispatcher=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:s,read:async()=>{throw Error('unused');}}));
 const context={accessMode:'local' as const,csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){}};
 const legacy='/api/workspace/town-layout?buildings=true&postOffice=true',modern=legacy+'&marketPosition=true';
 async function call(method:string,path:string,body?:unknown){
  const response=await dispatcher(matchRemoteCall(method,path,body)!,context) as {status:number;body:ReturnType<typeof s.townLayout>};
  expect(response.status).toBe(200);return response.body;
 }
 const latest=modern+'&hiddenBuildings=true';
 await call('POST',latest,{revision:0,layout:{...emptyTownLayout(),marketPosition:point,hiddenBuildings:['market','office']}});
 expect((await call('GET',modern)).layout).not.toHaveProperty('hiddenBuildings');
 const old=await call('GET',legacy);
 expect(old.layout).not.toHaveProperty('marketPosition');
 await call('POST',legacy,{revision:old.revision,layout:{...old.layout,buildings:{[id]:building}}});
 const current=await call('GET',latest);
 expect(current.layout?.hiddenBuildings).toEqual(['office']);
 expect(current.layout?.marketPosition).toEqual(point);expect(current.layout?.buildings?.[id]).toEqual(building);
});

it('preserves the market position when a client without market support saves another layout field',()=>{
 const s=store(),marketPosition={x:580,y:720};
 const first=s.updateTownLayout({revision:0,layout:{...emptyTownLayout(),marketPosition}});
 const {marketPosition:_,...olderLayout}=first.layout!;
 const after=s.updateTownLayout({revision:first.revision,layout:{...olderLayout,columns:1}},false,true,false);
 expect(after.layout?.columns).toBe(1);
 expect(after.layout?.marketPosition).toEqual(marketPosition);
});
