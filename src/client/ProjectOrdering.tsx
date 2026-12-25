import {uiText} from './language';
import {useEffect,useRef,useState,type PointerEvent as ReactPointerEvent} from 'react';
import {workspaceProjectOrderSchema,type AppWorkspaceDirectory,type WorkspaceProjectOrder} from '../shared/agent-workspace';
import {errorText,getAccessMode} from './api';
import {workspaceMutation,checkWorkspaceMutation} from './app-workspace-mutations';
import {pendingRemoteMutations,reconcileRemoteMutation,RemoteUncertainError} from './remote-transport';

type Options={directory:AppWorkspaceDirectory|null;online:boolean;filtered:boolean;onChanged:()=>void};
type Target={id:string;edge:'before'|'after'};
type Gesture={id:string;pointerId:number;x:number;y:number;startX:number;startY:number;active:boolean;root:HTMLElement;handle:HTMLButtonElement;timer?:ReturnType<typeof setTimeout>;frame?:number};
type Move='up'|'down'|'top';
/** Project order is host-owned. This hook never relocates a project or a session. */
export function useProjectOrdering(options:Options){
 const latest=useRef(options);latest.current=options;
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState<string|null>(null),[ready,setReady]=useState(getAccessMode()!=='public'),[checked,setChecked]=useState(false);
 const [drag,setDrag]=useState<{source:string;target:Target|null}|null>(null),gesture=useRef<Gesture|null>(null),lock=useRef(false),mounted=useRef(true);
 const supported=options.directory?.capabilities?.projectOrdering===true&&!!options.directory.projectOrderRevision;
 const disabled=!supported||!options.online||options.filtered||busy||!ready||!!uncertain;
 const disabledRef=useRef(disabled);disabledRef.current=disabled;
 const ids=()=>latest.current.directory?.projects.filter(p=>!p.systemGroup).map(p=>p.id)??[];
 const cancel=(redraw=true)=>{
  const g=gesture.current;gesture.current=null;
  if(g){clearTimeout(g.timer);if(g.frame!==undefined)cancelAnimationFrame(g.frame);try{if(g.handle.hasPointerCapture(g.pointerId))g.handle.releasePointerCapture(g.pointerId);}catch{/* Capture may already have ended. */}}
  if(redraw&&mounted.current)setDrag(null);
 };
 useEffect(()=>{
  mounted.current=true;
  if(getAccessMode()==='public')void pendingRemoteMutations().then(rows=>{if(mounted.current){setUncertain(rows.find(row=>row.operation==='workspace.reorderProjects')?.requestId??null);setReady(true);}}).catch(cause=>{if(mounted.current)setError(errorText(cause));});
  const blur=()=>cancel();window.addEventListener('blur',blur);
  return()=>{mounted.current=false;cancel(false);window.removeEventListener('blur',blur);};
 },[]);
 useEffect(()=>{cancel();},[options.directory?.projectOrderRevision,options.online,options.filtered]);
 const verify=(value:unknown,expected?:string[]):WorkspaceProjectOrder=>{
  const result=workspaceProjectOrderSchema.safeParse(value);
  if(!result.success||expected&&JSON.stringify(result.data.projectIds)!==JSON.stringify(expected))throw Error('排序回执不完整，请刷新并核对当前列表。');
  return result.data;
 };
 const save=async(projectIds:string[])=>{
  if(disabledRef.current||lock.current)return;
  const directory=latest.current.directory;if(!directory?.projectOrderRevision)return;
  const publicRequest=getAccessMode()==='public';
  if(JSON.stringify(projectIds)===JSON.stringify(ids()))return;
  lock.current=true;setBusy(true);setError('');
  try{
   if(publicRequest){
    const pending=(await pendingRemoteMutations()).find(row=>row.operation==='workspace.reorderProjects');
    if(pending)throw new RemoteUncertainError(pending.requestId,pending.owner);
   }
   verify(await workspaceMutation('/api/workspace/projects/reorder',{projectIds,revision:directory.projectOrderRevision}),projectIds);
   latest.current.onChanged();
  }catch(cause){
   let pendingId=cause instanceof RemoteUncertainError?cause.requestId:null;
   // Reconciliation responses and observation timeouts can surface as other
   // error types while the original ledger entry still fences this mutation.
   if(publicRequest&&!pendingId)try{pendingId=(await pendingRemoteMutations()).find(row=>row.operation==='workspace.reorderProjects')?.requestId??null;}catch{if(mounted.current)setReady(false);}
   if(mounted.current){if(pendingId){setUncertain(pendingId);setChecked(false);}setError(errorText(cause));if((cause as {status?:number}).status===409)latest.current.onChanged();}
  }finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 const move=async(id:string,direction:Move)=>{
  const order=ids(),from=order.indexOf(id);if(from<0)return;
  const to=direction==='top'?0:direction==='up'?from-1:from+1;if(to<0||to>=order.length)return;
  order.splice(from,1);order.splice(to,0,id);await save(order);
 };
 const targetAt=(g:Gesture):Target|null=>{
  const bounds=g.root.getBoundingClientRect();
  if(g.x<bounds.left||g.x>bounds.right||g.y<bounds.top||g.y>bounds.bottom)return null;
  const element=document.elementFromPoint(g.x,g.y)?.closest<HTMLElement>('[data-project-order-id]');
  if(!element||!g.root.contains(element))return null;
  const id=element.dataset.projectOrderId;if(!id||id===g.id||!ids().includes(id))return null;
  const rect=element.getBoundingClientRect();return {id,edge:g.y<rect.top+rect.height/2?'before':'after'};
 };
 const update=(g:Gesture)=>{
  const target=targetAt(g);
  setDrag(previous=>previous?.source===g.id&&previous.target?.id===target?.id&&previous.target?.edge===target?.edge?previous:{source:g.id,target});
 };
 const tick=(g:Gesture)=>{
  if(gesture.current!==g||!g.active)return;
  const rect=g.root.getBoundingClientRect();
  if(g.x>=rect.left&&g.x<=rect.right&&g.y>=rect.top&&g.y<=rect.bottom){
   const delta=g.y<rect.top+36?-9:g.y>rect.bottom-36?9:0;
   if(delta){g.root.scrollTop+=delta;update(g);}
  }
  g.frame=requestAnimationFrame(()=>tick(g));
 };
 const start=(event:ReactPointerEvent<HTMLButtonElement>,id:string)=>{
  if(disabledRef.current||event.button!==0)return;
  cancel();const root=event.currentTarget.closest<HTMLElement>('.codex-sidebar-tree');if(!root)return;
  const g:Gesture={id,pointerId:event.pointerId,x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,active:false,root,handle:event.currentTarget};gesture.current=g;
  try{g.handle.setPointerCapture(g.pointerId);}catch{/* Synthetic/older pointers may not support capture. */}
  const activate=()=>{if(gesture.current!==g||disabledRef.current)return;g.active=true;update(g);tick(g);};
  if(event.pointerType==='touch')g.timer=setTimeout(activate,350);else activate();
 };
 const pointerMove=(event:ReactPointerEvent<HTMLButtonElement>)=>{
  const g=gesture.current;if(!g||event.pointerId!==g.pointerId)return;
  g.x=event.clientX;g.y=event.clientY;
  if(!g.active){if(Math.hypot(g.x-g.startX,g.y-g.startY)>8)cancel();return;}
  event.preventDefault();update(g);
 };
 const end=(event:ReactPointerEvent<HTMLButtonElement>)=>{
  const g=gesture.current;if(!g||event.pointerId!==g.pointerId)return;
  g.x=event.clientX;g.y=event.clientY;const target=g.active?targetAt(g):null,order=ids();cancel();
  if(!target)return;
  const from=order.indexOf(g.id);if(from<0)return;order.splice(from,1);
  const to=order.indexOf(target.id);if(to<0)return;order.splice(to+(target.edge==='after'?1:0),0,g.id);void save(order);
 };
 const recover=async(finish=false)=>{
  if(!uncertain||lock.current||!latest.current.online||finish&&!checked)return;
  lock.current=true;setBusy(true);setError('');
  try{
   if(finish)await reconcileRemoteMutation(uncertain);else verify((await checkWorkspaceMutation(uncertain)).body);
   if(mounted.current){setUncertain(null);setChecked(false);latest.current.onChanged();}
  }catch(cause){if(mounted.current)setError(errorText(cause));}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 const reason=options.filtered?'清除搜索和归档筛选后可调整项目顺序。':!options.online?'连接主机后可调整项目顺序。':!supported?'此电脑尚未支持项目排序，请更新电脑上的云舱。':'';
 return {
  supported,disabled,busy,move,
  canMove:(id:string,direction:Move)=>{const index=ids().indexOf(id);return !disabled&&index>=0&&(direction==='down'?index<ids().length-1:index>0);},
  reason,
  rowProps:(id:string)=>({'data-project-order-id':id,'data-project-order-source':drag?.source===id||undefined,'data-project-order-edge':drag?.target?.id===id?drag.target.edge:undefined}),
  handle:(id:string,name:string)=>supported?<button type="button" className="project-order-handle" aria-label={uiText('拖动项目 {0} 排序', name)} title={uiText('拖动排序；触屏长按后拖动，也可在项目菜单中调整')} disabled={disabled} onPointerDown={event=>start(event,id)} onPointerMove={pointerMove} onPointerUp={end} onPointerCancel={()=>cancel()} onLostPointerCapture={()=>cancel()} onKeyDown={event=>{if(event.key==='Escape'&&gesture.current)cancel();}}><span aria-hidden="true">⠿</span></button>:null,
  notice:<>{busy&&<p className="codex-sidebar-note" role="status">{uiText('正在保存项目顺序…')}</p>}{uncertain&&<div className="codex-project-notice" role="status"><p>{uiText('排序结果待核对，不会自动重发。')}</p><button type="button" disabled={busy||!options.online} onClick={()=>void recover()}>{uiText('核对原排序')}</button><label className="project-order-confirm"><input type="checkbox" checked={checked} onChange={event=>setChecked(event.target.checked)}/>{uiText('已核对当前列表顺序')}</label><button type="button" disabled={busy||!options.online||!checked} onClick={()=>void recover(true)}>{uiText('结束排序核对（不重发）')}</button></div>}{error&&<p className="codex-create-error" role="alert">{uiText(error)}</p>}</>,
 };
}
