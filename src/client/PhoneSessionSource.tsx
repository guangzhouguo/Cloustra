import {sessionInProject,sessionProjectIds} from './app-workspace-client';
import {uiText,useInterfaceLanguage} from './language';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../shared/agent-workspace';
import {townBuildingIdSchema} from '../shared/town-buildings';
import {emptyTownLayout,type TownLayout} from '../shared/town-layout';
import {computerStorageKey} from './computer-scope';
import {Icon,type IconName} from './icons';
import {createTownLayoutIO} from './town/town-layout-io';
import {TownLayoutSync} from './town/town-layout-sync';
import {watchTownLayout} from './town/watch-town-layout';
import {projectDestinations} from './town/workspace-buildings';

function readSource(scope:string){
 try{
  const id=localStorage.getItem(scope);
  if(id==='desk'||id==='town'||id==='classic')return {scope,id};
  if(id&&(id.startsWith('room:')?id.length>5:townBuildingIdSchema.safeParse(id).success))return {scope,id};
 }catch{/* Storage may be disabled on this device. */}
 return {scope,id:'classic'};
}

// The picker only observes the host layout. Never restore the town editor's
// pending writes or migrate a local layout from the session list.
function useSourceLayout(active:boolean,scope:string){
 const [snapshot,setSnapshot]=useState<{scope:string;layout:TownLayout}>();
 const [failed,setFailed]=useState(false);
 useEffect(()=>{
  if(!active)return;
  setFailed(false);
  const io=createTownLayoutIO();
  const sync=new TownLayoutSync({initial:emptyTownLayout(),legacy:false,
   io:{...io,async read(signal){
    try{return await io.read(signal);}
    catch(error){if(!signal?.aborted)setFailed(true);throw error;}
   }},
   onChange(){setSnapshot({scope,layout:sync.layout});setFailed(false);}
  });
  const watch=watchTownLayout('town',sync);
  return ()=>watch.stop();
 },[active,scope]);
 return {layout:snapshot?.scope===scope?snapshot.layout:undefined,failed};
}

export function usePhoneSessionSource(directory:AppWorkspaceDirectory|null,sessions:AppWorkspaceSession[],counts:ReadonlyMap<string,number>,active:boolean,ready:boolean,onArchive?:()=>void){
 const scope=computerStorageKey('butler:phone-session-source');
 const [choice,choose]=useState(()=>readSource(scope));
 const id=choice.scope===scope?choice.id:'classic';
 useLayoutEffect(()=>{
  if(choice.scope!==scope)choose(readSource(scope));
  const restore=(event:StorageEvent)=>{if(event.key===scope)choose(readSource(scope));};
  window.addEventListener('storage',restore);
  return ()=>window.removeEventListener('storage',restore);
 },[scope,choice.scope]);
 const dialog=useRef<HTMLDialogElement>(null);
 const [buildingId,browse]=useState<string|null>(null);
 const open=buildingId!==null;
 useLayoutEffect(()=>{
  if(!active&&open)browse(null);
 },[active,open]);
 const enabled=open||id!=='classic';
 const {layout,failed}=useSourceLayout(enabled&&active&&ready,scope);
 const language=useInterfaceLanguage();
 const groups=useMemo(()=>{
  if(!enabled||!layout)return;
  // Only built-in defaults are UI labels. A saved name belongs to the user.
  const buildings=projectDestinations(layout).map(b=>layout.buildings?.[b.id]?b:{...b,name:uiText(b.name)});
  const byBuilding=new Map(buildings.map(b=>[b.id,[] as AppWorkspaceSession[]]));
  const rooms=new Map((directory?.projects??[]).filter(p=>!p.systemGroup).map(p=>[
   p.id,{id:p.id,name:p.name,building:layout.assignments[p.id]??'office'}
  ]));
  const windows=new Set(layout.windows),desk:AppWorkspaceSession[]=[],town:AppWorkspaceSession[]=[];
  for(const session of sessions){
   if(windows.has(session.id))desk.push(session);
   const buildings=new Set(sessionProjectIds(session).map(id=>rooms.get(id)?.building));
   let included=false;
   for(const id of buildings){
    const members=id&&byBuilding.get(id);
    if(members){members.push(session);included=true;}
   }
   if(included)town.push(session);
  }
  return {buildings,byBuilding,rooms,desk,town};
 },[enabled,layout,directory,sessions,language]);
 const room=id.startsWith('room:')?groups?.rooms.get(id.slice(5)):undefined;
 const selected=groups?.buildings.find(b=>b.id===(room?.building??id));
 const building=buildingId?groups?.buildings.find(b=>b.id===buildingId):undefined;
 const label=id==='classic'?uiText('经典'):id==='desk'?uiText('办公室'):id==='town'?uiText('城镇'):selected?.name??uiText('选择来源');
 const members=selected&&groups?.byBuilding.get(selected.id);
 const inBuilding=useMemo(()=>room?members?.filter(s=>sessionInProject(s,room.id)):members,[members,room]);
 const filtered=id==='classic'?sessions:id==='desk'?groups?.desk:id==='town'?groups?.town:inBuilding;
 const status=uiText(failed?'暂时无法读取城镇布局':!ready?'正在连接工作台…':'正在读取城镇布局…');
 useLayoutEffect(()=>{
  if(!open||!dialog.current)return;
  dialog.current.scrollTop=0;
  dialog.current.querySelector<HTMLElement>('[data-source-heading]')?.focus({preventScroll:true});
 },[open,building?.id]);
 // Only a deliberate pick changes the preference. A reconnect can leave the
 // town layout or the project directory temporarily empty.
 const selectSource=(key:string)=>{
  choose({scope,id:key});
  try{localStorage.setItem(scope,key);}catch{/* Keep the selection for this page. */}
  dialog.current?.close();
 };
 const option=(key:string,name:string,count:number,icon:IconName)=>
  <button key={key} type="button" aria-pressed={id===key} onClick={()=>selectSource(key)}>
   <Icon name={icon} size={18}/><span>{name}</span><small>{count}</small>{id===key&&<Icon name="check" size={18}/>}
  </button>;
 const trigger=<button type="button" className="phone-source" aria-label={room?uiText('会话来源，当前{0}，{1}',label,room.name):uiText('会话来源，当前{0}',label)} aria-haspopup="dialog" aria-expanded={open}
  onClick={()=>{browse('');dialog.current?.showModal();}}>
  <span>{room&&<em>{label}</em>}<b>{room?.name??label}</b><Icon name="chevron" size={15}/></span>
 </button>;
 const rooms=building&&groups?[...groups.rooms.values()].filter(r=>r.building===building.id):[];
 const menu=<dialog ref={dialog} className="phone-source-menu" aria-label={uiText('会话来源')} onClose={()=>browse(null)}
  onClick={e=>{if(e.target===e.currentTarget)e.currentTarget.close();}}>
  <div>
   {building&&groups?<>
    <button type="button" className="phone-source-back" data-source-heading aria-label={uiText('返回会话来源，当前大楼{0}',building.name)} onClick={()=>browse('')}>
     <Icon name="chevron" size={18}/><span>{building.name}</span>
    </button>
    {option(building.id,uiText('整栋大楼 · 全部会话'),groups.byBuilding.get(building.id)!.length,'town')}
    <h2>{uiText('按房间查看')}</h2>
    {rooms.map(r=>option('room:'+r.id,r.name,counts.get(r.id)??0,'folder'))}
    {!rooms.length&&<p>{uiText('这栋大楼还没有房间')}</p>}
   </>:<>
    <h2 tabIndex={-1} data-source-heading>{uiText('会话来源')}</h2>
    {option('classic',uiText('经典 · 全部会话'),sessions.length,'sessions')}
    {onArchive&&<button type="button" aria-haspopup="dialog" onClick={()=>{dialog.current?.close();onArchive();}}>
     <Icon name="inbox" size={18}/><span>{uiText('已归档会话')}</span><small>{directory?.sessions.filter(s=>s.archived).length}</small><Icon name="chevron" size={18}/>
    </button>}
    {groups&&<>
     {option('desk',uiText('办公室'),groups.desk.length,'panel')}
     {option('town',uiText('城镇 · 全部大楼'),groups.town.length,'town')}
     <h2>{uiText('按大楼查看')}</h2>
     {groups.buildings.map(b=><button key={b.id} type="button" aria-current={selected?.id===b.id} onClick={()=>browse(b.id)}>
      <span>{b.name}</span><small>{groups.byBuilding.get(b.id)!.length}</small><Icon name="chevron" size={18}/>
     </button>)}
    </>}
   </>}
   {(!groups||failed)&&<p role="status">{status}</p>}
  </div>
 </dialog>;
 const empty=!groups?status:!filtered?uiText('来源已变更，请重新选择'):id==='desk'?uiText('办公室还没有可显示的任务窗口'):uiText('{0}暂无会话',room?.name??label);
 return {id,trigger,menu,sessions:filtered??[],empty};
}
