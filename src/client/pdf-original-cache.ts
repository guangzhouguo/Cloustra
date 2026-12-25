import type {PDFDocumentLoadingTask,PDFDocumentProxy} from 'pdfjs-dist';

type Entry={signal:AbortSignal;promise:Promise<PDFDocumentProxy>;task?:PDFDocumentLoadingTask;refs:number;dead:boolean;timer?:ReturnType<typeof setTimeout>;dispose:()=>void};
const defaultEntries=new Map<Blob,Entry>();
const windowEntries=new WeakMap<Document,Map<Blob,Entry>>();
/** Retain parsed original bytes briefly across viewer remounts; never cache canvas pixels.
 * Revocation destroys workers immediately, and idle documents are bounded to two. */
export function retainOriginalPdf(blob:Blob,create:()=>Promise<PDFDocumentLoadingTask>,signal:AbortSignal,ownerDocument?:Document){
 signal.throwIfAborted();
 let entries=defaultEntries;
 if(ownerDocument){
  entries=windowEntries.get(ownerDocument)??new Map<Blob,Entry>();
  windowEntries.set(ownerDocument,entries);
 }
 let entry=entries.get(blob);
 if(entry&&entry.signal!==signal){entry.dispose();entry=undefined;}
 if(!entry){
  const current:Entry={signal,promise:undefined!,refs:0,dead:false,dispose:()=>{}};
  current.dispose=()=>{if(current.dead)return;current.dead=true;clearTimeout(current.timer);signal.removeEventListener('abort',current.dispose);if(entries.get(blob)===current)entries.delete(blob);void current.task?.destroy().catch(()=>{});};
  current.promise=Promise.resolve().then(create).then(task=>{current.task=task;if(current.dead){void task.destroy().catch(()=>{});throw new DOMException('Cancelled','AbortError');}return task.promise;});
  void current.promise.catch(()=>current.dispose());entries.set(blob,current);signal.addEventListener('abort',current.dispose,{once:true});entry=current;
 }
 clearTimeout(entry.timer);entry.refs++;entries.delete(blob);entries.set(blob,entry);
 let released=false;const current=entry;
 return {document:current.promise,release(){
  if(released)return;released=true;current.refs--;if(current.dead||current.refs)return;
  current.timer=setTimeout(current.dispose,30000);
  for(const idle of entries.values()){if(entries.size<=2)break;if(!idle.refs)idle.dispose();}
 }};
}
