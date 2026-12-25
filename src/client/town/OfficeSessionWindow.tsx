import {uiText} from '../language';
import type {HistorySearchTarget} from '../../shared/history-search';
import {workspaceAgentName} from '../../shared/agent-workspace';
import {OFFICE_ZOOM,type OfficeZoom} from './office-zoom';
import {OFFICE_DIRECTORY} from './office-directory-gesture';
import {OFFICE_SCROLL} from './office-scroll';
import {OFFICE_NAVIGATION,relayOfficeNavigation} from './office-navigation';
import {useEffect,useRef,useState,type PointerEvent,type KeyboardEvent} from 'react';
import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import {OfficeSessionLink,useOfficeSessionMenu} from './OfficeSessionLink';
import {officeFrameUrl} from '../office-frame-client';
import {normalizeOfficeBounds,type OfficeBounds} from './office-layout';
import {OFFICE_SEARCH_TARGET,OFFICE_SEARCH_CONSUMED,OFFICE_OPEN,OFFICE_ACTIVE,OFFICE_FOCUS,OFFICE_READY,OFFICE_IMPORT,officeSessionUrl} from './office-session';

const edges=[['n','上'],['s','下'],['e','右'],['w','左'],['ne','右上'],['nw','左上'],['se','右下'],['sw','左下']] as const;
function changed(rect:OfficeBounds,edge:string,dx:number,dy:number):OfficeBounds {
 if(edge==='move')return normalizeOfficeBounds({...rect,x:rect.x+dx,y:rect.y+dy})!;
 const right=rect.x+rect.width,bottom=rect.y+rect.height;
 const x=edge.includes('w')?Math.min(right-320,Math.max(0,rect.x+dx)):rect.x;
 const y=edge.includes('n')?Math.min(bottom-360,Math.max(0,rect.y+dy)):rect.y;
 return normalizeOfficeBounds({x,y,width:edge.includes('w')?right-x:rect.width+(edge.includes('e')?dx:0),height:edge.includes('n')?bottom-y:rect.height+(edge.includes('s')?dy:0)})!;
}
export function OfficeSessionWindow({session,online,searchTarget,onSearchConsumed,bounds,active,visible,front,expanded,scale=1,fitted=false,overview=false,catalogLabel="办公室会话列表",onSelect,onCatalog,onZoom,onFocus,onBounds,onRemove,onRename,onExpand,onSession,onImportContext,onOpenThread}:{session:AppWorkspaceSession;online?:boolean;searchTarget?:HistorySearchTarget;onSearchConsumed?:(id:string)=>void;bounds:OfficeBounds;active:boolean;visible:boolean;front:number;expanded:boolean;scale?:number;fitted?:boolean;overview?:boolean;catalogLabel?:string;onSelect?:()=>void;onCatalog?:()=>void;onZoom?:OfficeZoom;onFocus:()=>void;onBounds:(rect:OfficeBounds)=>void;onRemove:()=>void;onRename?:()=>void;onExpand:()=>void;onSession:()=>void;onImportContext?:(text:string)=>void;onOpenThread?:(id:string)=>void}){
 const article=useRef<HTMLElement>(null),iframe=useRef<HTMLIFrameElement>(null),latest=useRef({active,fitted,searchTarget,onSearchConsumed,onFocus,onImportContext,onOpenThread,onZoom,onCatalog});latest.current={active,fitted,searchTarget,onSearchConsumed,onFocus,onImportContext,onOpenThread,onZoom,onCatalog};
 const [src]=useState(()=>officeSessionUrl(new URL(officeFrameUrl(location.pathname),location.href).href,session.id));
 const [drag,setDrag]=useState<OfficeBounds|null>(null),gesture=useRef<{edge:string;x:number;y:number;rect:OfficeBounds;next:OfficeBounds;pointer:number}|null>(null);
 const sendTarget=()=>{const target=latest.current.searchTarget;if(latest.current.active&&target?.sessionId===session.id&&target.nativeThreadId===session.nativeThreadId)iframe.current?.contentWindow?.postMessage({type:OFFICE_SEARCH_TARGET,sessionId:session.id,target},location.origin);};
 const sendActive=()=>iframe.current?.contentWindow?.postMessage({type:OFFICE_ACTIVE,sessionId:session.id,active:latest.current.active,fitted:latest.current.fitted},location.origin);
 useEffect(()=>{const receive=(event:MessageEvent)=>{if(event.origin!==location.origin||event.source!==iframe.current?.contentWindow||event.data?.sessionId!==session.id)return;
  if(event.data.type===OFFICE_READY){sendActive();sendTarget();}
  else if(event.data.type===OFFICE_SEARCH_CONSUMED&&event.data.requestId===latest.current.searchTarget?.requestId)latest.current.onSearchConsumed?.(event.data.requestId);
  else if(event.data.type===OFFICE_ZOOM&&latest.current.active&&!gesture.current){const {factor,x,y}=event.data,frame=iframe.current;if(frame&&[factor,x,y].every(Number.isFinite)&&factor>0&&factor<10){const r=frame.getBoundingClientRect();latest.current.onZoom?.(factor,r.left+x*r.width/frame.clientWidth,r.top+y*r.height/frame.clientHeight);}}
  else if(event.data.type===OFFICE_DIRECTORY&&latest.current.active&&latest.current.fitted&&matchMedia('(max-width:760px)').matches)latest.current.onCatalog?.();
  else if(event.data.type===OFFICE_FOCUS&&latest.current.active)latest.current.onFocus();
  else if(event.data.type===OFFICE_SCROLL&&latest.current.active&&!gesture.current){const {dx,dy}=event.data;if(Number.isFinite(dx)&&Number.isFinite(dy))article.current?.closest('.town-workspace')?.scrollBy({left:Math.max(-2000,Math.min(2000,dx)),top:Math.max(-2000,Math.min(2000,dy))});}
  else if(event.data.type===OFFICE_OPEN&&latest.current.active&&typeof event.data.threadId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(event.data.threadId))latest.current.onOpenThread?.(event.data.threadId);
  else if(event.data.type===OFFICE_NAVIGATION&&latest.current.active)relayOfficeNavigation(event.data,session);
  else if(event.data.type===OFFICE_IMPORT&&latest.current.active&&typeof event.data.text==='string')latest.current.onImportContext?.(event.data.text);
 };window.addEventListener('message',receive);return()=>window.removeEventListener('message',receive);},[session.id]);
 useEffect(sendActive,[active,fitted]);
 useEffect(sendTarget,[active,searchTarget]);
 useEffect(()=>{if(!visible||!active){gesture.current=null;setDrag(null);}},[visible,active]);
 const start=(event:PointerEvent<HTMLButtonElement>,edge:string)=>{if(expanded||fitted||event.button!==0||!event.isPrimary)return;onFocus();event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);gesture.current={edge,x:event.clientX,y:event.clientY,rect:bounds,next:bounds,pointer:event.pointerId};setDrag(bounds);};
 const move=(event:PointerEvent<HTMLButtonElement>)=>{const g=gesture.current;if(!g||g.pointer!==event.pointerId)return;g.next=changed(g.rect,g.edge,(event.clientX-g.x)/scale,(event.clientY-g.y)/scale);setDrag(g.next);};
 const end=(cancel=false)=>{const g=gesture.current;gesture.current=null;setDrag(null);if(g&&!cancel)onBounds(g.next);};
 const keyboard=(event:KeyboardEvent,edge:string)=>{if(expanded||fitted||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;event.preventDefault();onFocus();const step=event.shiftKey?40:10;onBounds(changed(bounds,edge,event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0,event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0));};
 const handlers=(edge:string)=>({onPointerDown:(e:PointerEvent<HTMLButtonElement>)=>start(e,edge),onPointerMove:move,onPointerUp:()=>end(),onPointerCancel:()=>end(true),onLostPointerCapture:()=>end(true),onKeyDown:(e:KeyboardEvent)=>keyboard(e,edge)});
 const {actions,popup}=useOfficeSessionMenu({online,session:active?session:undefined,title:session.title,onRename:active?onRename:undefined});
 const grip=handlers('move');
 const rect=drag??bounds;
 return <article ref={article} onTouchStart={event=>{if(event.touches.length>1)end(true);}} hidden={!visible} data-session-id={session.id} className={`office-session-window${expanded?' is-expanded':''}${drag?' is-moving':''}${fitted?' is-fitted':''}`} aria-label={uiText('任务窗口 {0}', session.title)} style={expanded?{zIndex:40}:{left:rect.x,top:rect.y,width:rect.width,height:rect.height,zIndex:front}}>
  <header><button {...actions} className="office-window-grip" title={uiText('拖动标题栏移动，右击或长按修改名称')} aria-label={uiText('移动窗口 {0}', session.title)}
   onPointerDown={e=>{actions.onPointerDown?.(e);grip.onPointerDown(e);}}
   onPointerMove={e=>{actions.onPointerMove?.(e);grip.onPointerMove(e);}}
   onPointerUp={e=>{actions.onPointerUp?.(e);end(!!popup);}}
   onPointerCancel={e=>{actions.onPointerCancel?.(e);end(true);}}
   onLostPointerCapture={e=>{actions.onPointerCancel?.(e);end(true);}}
   onKeyDown={e=>{actions.onKeyDown?.(e);grip.onKeyDown(e);}}
  ><span aria-hidden="true">⠿</span><strong>{session.title}</strong><small>{uiText(workspaceAgentName(session.agent))}</small></button>{popup}<div className="office-window-actions"><button aria-label={uiText('进入会话 {0}', session.title)} title={uiText('在项目中打开')} onClick={onSession}>↗</button><button aria-label={fitted?uiText('查看办公室总览'):uiText('{0}任务窗口 {1}', expanded?uiText('还原'):uiText('放大'), session.title)} title={fitted?uiText('查看办公室总览'):expanded?uiText('还原'):uiText('放大')} onClick={onExpand}>{fitted?'▦':expanded?'❐':'□'}</button><button aria-label={uiText('移除任务窗口 {0}', session.title)} title={uiText('移出办公室，保留会话')} onClick={onRemove}>×</button></div></header>
  {fitted&&<button type="button" className="office-phone-menu" aria-label={uiText(catalogLabel)} aria-haspopup="dialog" onClick={onCatalog}>☰</button>}
  <iframe ref={iframe} src={src} title={uiText('完整会话 {0}', session.title)} onLoad={sendActive} allow="clipboard-read; clipboard-write"/>
  {!expanded&&!fitted&&edges.map(([edge,label])=><button key={edge} className={`office-resize office-resize-${edge}`} aria-label={uiText('调整窗口大小 {0} {1}', session.title, uiText(label))} title={uiText('拖动调整大小；方向键微调')} {...handlers(edge)}/>)}
  {overview&&<OfficeSessionLink online={online} session={active?session:undefined} title={session.title} current={false} className="office-overview-select" onSelect={()=>onSelect?.()} onRename={onRename}>{null}</OfficeSessionLink>}
  {drag&&<div className="office-pointer-shield"/>}
 </article>;
}
