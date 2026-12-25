export interface DocumentQualityRequest {documentKey:string;pageKey:string;visible:boolean;foreground:boolean;previewReady:boolean;cached?:boolean;load:(signal:AbortSignal)=>Promise<void>}
interface Task extends DocumentQualityRequest {owner:DocumentQualityQueue;manual:boolean;ready:boolean;cancelled:boolean;order:number;timer?:ReturnType<typeof setTimeout>;controller?:AbortController}
const queues=new Set<DocumentQualityQueue>(),active=new Set<Task>();let sequence=0;
function pump(){
 const ready=[...queues].flatMap(q=>q.ready()).sort((a,b)=>Number(b.manual)-Number(a.manual)||a.order-b.order);
 for(const task of ready){if(active.size>=2)return;if(task.cancelled||!task.owner.available())continue;if(!task.manual&&[...active].some(a=>a.documentKey===task.documentKey))continue;task.owner.start(task);}
}
/** One opening owns suppression/cancellation; all openings share the two-request pool. */
export class DocumentQualityQueue {
 private tasks=new Set<Task>();private suppressed=new Set<string>();private disposed=false;private running=0;
 constructor(private options:{delayMs:number;maxConcurrent:number}={delayMs:1000,maxConcurrent:2}){}
 ready(){return [...this.tasks].filter(task=>task.ready&&!task.controller&&!task.cancelled);}
 available(){return !this.disposed&&this.running<Math.min(2,this.options.maxConcurrent);}
 private add(input:DocumentQualityRequest,manual:boolean):()=>void{
  if(this.disposed||!input.visible||!input.foreground||!input.previewReady||!manual&&this.suppressed.has(input.pageKey))return()=>{};
  if(!manual&&[...this.tasks].some(task=>task.manual&&task.pageKey===input.pageKey))return()=>{};
  queues.add(this);for(const old of this.tasks)if(old.pageKey===input.pageKey)this.cancel(old);
  const task:Task={...input,owner:this,manual,ready:manual||!!input.cached,cancelled:false,order:sequence++};this.tasks.add(task);
  if(manual){if(active.size>=2){const automatic=[...active].reverse().find(item=>!item.manual);automatic?.owner.cancel(automatic);}pump();}
  else if(input.cached)pump();
  else task.timer=setTimeout(()=>{task.ready=true;pump();},this.options.delayMs);
  return()=>this.cancel(task);
 }
 schedule(input:DocumentQualityRequest){return this.add(input,false);}
 request(input:DocumentQualityRequest){return this.add(input,true);}
 private cancel(task:Task){if(task.cancelled)return;task.cancelled=true;if(task.timer)clearTimeout(task.timer);this.tasks.delete(task);task.controller?.abort();}
 start(task:Task){
  if(task.cancelled||task.controller||this.disposed)return;task.controller=new AbortController();this.running++;active.add(task);
  void Promise.resolve().then(()=>task.load(task.controller!.signal)).catch(()=>{}).finally(()=>{active.delete(task);this.running--;this.tasks.delete(task);if(!this.tasks.size&&!this.running)queues.delete(this);pump();});
 }
 suppress(pageKey:string){this.suppressed.add(pageKey);for(const task of this.tasks)if(task.pageKey===pageKey&&!task.manual)this.cancel(task);}
 dispose(){if(this.disposed)return;this.disposed=true;for(const task of this.tasks)this.cancel(task);this.tasks.clear();this.suppressed.clear();queues.delete(this);pump();}
}

/** Separate from the generous preload observer: only pixels inside the reader count. */
export function watchVisibleDocumentPages(root:HTMLElement,onVisible:(pages:Array<{page:number;visible:boolean}>)=>void):()=>void{
 const nodes=[...root.querySelectorAll<HTMLElement>('[data-document-page]')].map(sheet=>({sheet,node:sheet.querySelector<HTMLElement>('.uw-document-page')??sheet}));
 const owner=root.ownerDocument.defaultView!;
 if(typeof IntersectionObserver!=='undefined'){
  const observer=new IntersectionObserver(entries=>onVisible(entries.map(entry=>({page:Number((entry.target.closest('[data-document-page]')as HTMLElement)?.dataset.documentPage),visible:entry.isIntersecting&&entry.intersectionRect.height>0&&entry.intersectionRect.width>0}))),{root,rootMargin:'0px',threshold:0});nodes.forEach(({node})=>observer.observe(node));return()=>observer.disconnect();
 }
 const check=()=>{const bounds=root.getBoundingClientRect();onVisible(nodes.map(({sheet,node})=>{const rect=node.getBoundingClientRect();return {page:Number(sheet.dataset.documentPage),visible:rect.bottom>bounds.top&&rect.top<bounds.bottom&&rect.right>bounds.left&&rect.left<bounds.right&&bounds.height>0&&bounds.width>0};}));};root.addEventListener('scroll',check,{passive:true});owner.addEventListener('resize',check);check();return()=>{root.removeEventListener('scroll',check);owner.removeEventListener('resize',check);};
}
