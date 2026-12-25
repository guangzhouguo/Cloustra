import {interfaceLanguage, uiText} from './language';
import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties} from 'react';
import type {AgentTask,AgentTaskCardContent} from '../shared/agent-task';
import {apiGet} from './api';
import {cardPlainText,taskCardCopy,taskCardPreview,type CardTask,type TaskCardPreview} from './agent-card-content';
import './agent-task-feed.css';

const labels:Record<AgentTask['status'],string>={created:'等待开始',running:'正在处理',awaiting:'等待处理',submitted:'待你验收',accepted:'已验收',failed:'未完成',cancelled:'已停止',unknown:'结果待核对'};
const kinds={code:'代码任务',text:'文字任务',plan:'GPT 计划'};
const previewable=new Set<AgentTask['status']>(['submitted','accepted','awaiting','failed','cancelled']);
type Cached={version:number;preview:TaskCardPreview|null};

function fitCardSlot(card:HTMLElement){
 const slot=card.parentElement;
 if(slot)slot.style.gridRowEnd=`span ${Math.ceil((card.getBoundingClientRect().height+18)/4)}`;
}

function TaskCard({task,preview,onOpen}:{task:CardTask;preview:TaskCardPreview|null;onOpen:(id:string)=>void}){
 const [failedImage,setFailedImage]=useState<string|null>(null),[ratio,setRatio]=useState(1.15);
 const card=useRef<HTMLButtonElement>(null);
 useLayoutEffect(()=>{
  if(card.current)fitCardSlot(card.current);
 },[task,preview,failedImage,ratio]);
 const copy=taskCardCopy(task.objective),media=preview?.kind==='image'&&preview.src===failedImage?null:preview;
 const visual=media?.kind==='image'||media?.kind==='document';
 const excerpt=copy.excerpt||(media?.kind==='text'?media.excerpt:'');
 const stage='stage' in task?task.stage:task.historical?'历史记录已保留':task.leadReason;
 const date=Number.isFinite(task.updatedAt)&&task.updatedAt>0?new Intl.DateTimeFormat(interfaceLanguage(),{month:'short',day:'numeric'}).format(task.updatedAt):'';
 return <button ref={card} type="button" className={`agent-center-card agent-feed-card is-${task.kind} ${visual?'has-cover':'is-typographic'} title-${copy.emphasis}`} onClick={()=>onOpen(task.id)} data-card-id={task.id}>
  {media?.kind==='image'&&<div className="agent-feed-cover image-cover" style={{aspectRatio:ratio}}><img src={media.src} alt={media.label} loading="lazy" decoding="async" onError={()=>setFailedImage(media.src)} onLoad={e=>{const img=e.currentTarget;if(img.naturalWidth<24||img.naturalHeight<24){setFailedImage(media.src);return;}setRatio(Math.max(.75,Math.min(1.6,img.naturalWidth/img.naturalHeight)));}}/><span className="agent-cover-label">{uiText('图片')}</span></div>}
  {media?.kind==='document'&&<div className="agent-feed-cover document-cover" role="img" aria-label={uiText('文档缩略：{0}，内容摘录', media.name)}><div className="agent-document-sheet"><span className="agent-document-format">{media.format}{uiText(' · 文档摘录')}</span><strong>{media.title||media.name}</strong>{media.excerpt&&<p>{media.excerpt}</p>}<span className="agent-document-rule"/></div><span className="agent-document-name">{media.name}</span></div>}
  <div className="agent-feed-card-body"><span className="agent-feed-kind"><span aria-hidden="true">{task.kind==='code'?'⌘':task.kind==='plan'?'▤':'Aa'}</span>{uiText(kinds[task.kind])}</span>
   <h3>{copy.title}</h3>{excerpt&&<p className="agent-feed-excerpt">{excerpt}</p>}
   {stage&&stage!==labels[task.status]&&<p className="agent-feed-stage">{cardPlainText(stage)}</p>}
   <div className="agent-feed-card-footer"><span className={`agent-feed-status status-${task.status}`}><i aria-hidden="true"/>{uiText(labels[task.status])}</span>{date&&<time dateTime={new Date(task.updatedAt).toISOString()}>{date}</time>}</div>
  </div>
 </button>;
}

/** A row-spanning grid keeps DOM/keyboard order while packing different card heights. */
export function AgentTaskFeed({tasks,onOpen,active=true,readPreviews=true}:{tasks:CardTask[];onOpen:(id:string)=>void;active?:boolean;readPreviews?:boolean}){
 const grid=useRef<HTMLDivElement>(null),cache=useRef(new Map<string,Cached>()),[previews,setPreviews]=useState<Record<string,TaskCardPreview|null>>({});
 const version=tasks.map(t=>`${t.id}@${t.updatedAt}`).join('|');
 useLayoutEffect(()=>{
  const root=grid.current;if(!root)return;
  const observer=new ResizeObserver(entries=>entries.forEach(entry=>fitCardSlot(entry.target as HTMLElement)));
  for(const slot of root.children){const button=slot.firstElementChild as HTMLElement;observer.observe(button);}
  return()=>observer.disconnect();
 },[version]);
 useEffect(()=>{
  const root=grid.current;if(!root||!active||!readPreviews)return;
  setPreviews(old=>Object.fromEntries(tasks.filter(t=>Object.hasOwn(old,t.id)).map(t=>[t.id,old[t.id]])));
  const controller=new AbortController(),queue:CardTask[]=[],seen=new Set<string>();let running=0;
  const visibleIds=new Set(tasks.map(t=>t.id));for(const id of cache.current.keys())if(!visibleIds.has(id))cache.current.delete(id);
  const publish=(id:string,value:TaskCardPreview|null)=>{if(!controller.signal.aborted)setPreviews(old=>({...old,[id]:value}));};
  const pump=()=>{while(running<2&&queue.length&&!controller.signal.aborted){const task=queue.shift()!;running++;
   void apiGet<AgentTaskCardContent>('/api/agent-tasks/'+encodeURIComponent(task.id).replace(/%3A/gi,':')+'/preview',controller.signal).then(content=>{
    const preview=typeof content.objective==='string'?taskCardPreview(content,content):null;
    if(!controller.signal.aborted){cache.current.set(task.id,{version:task.updatedAt,preview});publish(task.id,preview);}
   }).catch(()=>{/* A missing preview never prevents opening the real task. */}).finally(()=>{running--;pump();});
  }};
  const enqueue=(task:CardTask)=>{
   if(seen.has(task.id))return;seen.add(task.id);
   const saved=cache.current.get(task.id);if(saved?.version===task.updatedAt){publish(task.id,saved.preview);return;}
   publish(task.id,null);
   if('result' in task){publish(task.id,taskCardPreview(task));return;}
   if(previewable.has(task.status)){queue.push(task);pump();}
  };
  const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const id=(entry.target as HTMLElement).dataset.cardId,task=tasks.find(t=>t.id===id);if(task)enqueue(task);observer.unobserve(entry.target);}},{root:root.closest('.agent-task-center'),rootMargin:'160px'});
  root.querySelectorAll<HTMLElement>('[data-card-id]').forEach(node=>observer.observe(node));
  return()=>{observer.disconnect();controller.abort();};
 },[version,active,readPreviews]);
 if(!tasks.length)return <div className="agent-feed-empty"><span aria-hidden="true">▦</span><h3>{uiText('这里还没有任务')}</h3><p>{uiText('从“新任务”开始，进展和交付内容会留在这里。')}</p></div>;
 return <div ref={grid} className="agent-center-list agent-feed-grid" aria-label={uiText('统一任务列表')}>{tasks.map(task=><div className="agent-feed-slot" key={task.id} style={{gridRowEnd:'span 60'} as CSSProperties}><TaskCard task={task} preview={previews[task.id]??null} onOpen={onOpen}/></div>)}</div>;
}
