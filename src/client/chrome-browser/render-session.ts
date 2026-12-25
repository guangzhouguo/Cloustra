import {apiGet,apiPost,errorText} from '../api';
import {CHROME_RENDER_LIMITS,type ChromeRenderScope,type ChromeRenderFrame,type ChromeRenderChunk,type ChromeRenderAction,type ChromeRenderCommand} from '../../shared/chrome-render';
import {CHROME_LIMITS,type ChromeReceipt} from '../../shared/chrome-browser';
import {readChromeBlocks} from './parallel-read';
interface ImageFrame {meta:ChromeRenderFrame;bytes:Uint8Array;generation:number}
export interface ChromeRenderBinding {generation:number;geometryVersion:number;frame:ChromeRenderFrame}
interface State {generation:number;geometryVersion:number;composing:boolean;scope:ChromeRenderScope;frame:ImageFrame|null;ready:boolean;status:'paused'|'loading'|'ready'|'reconnecting'|'offline';error:string;pending:number}
export function createChromeRenderSession(deps:{scope:ChromeRenderScope;prefix?:string;get?:typeof apiGet;post?:typeof apiPost;onScopeChanged?:()=>void;nextSequence?:()=>number;syncSequence?:(seq:number)=>void}){
 const prefix=deps.prefix??'/api/browser/chrome/render/';
 const post=deps.post??apiPost,listeners=new Set<()=>void>();type Pending={command:ChromeRenderCommand;presented:Promise<unknown>;resolve:()=>void;reject:(error:unknown)=>void};let presentation:Promise<unknown>=Promise.resolve(),queue:Pending[]=[],writing=false,state:State={generation:0,geometryVersion:0,composing:false,scope:deps.scope,frame:null,ready:false,status:'paused',error:'',pending:0},generation=0,geometryVersion=0,disposed=false,active=false,read=new AbortController(),write=new AbortController(),seq=0,shown:ChromeRenderFrame|undefined,invalidFrame:string|undefined,wake:(()=>void)|undefined;
 const update=(patch:Partial<State>)=>{state={...state,...patch,generation,geometryVersion};for(const listener of listeners)listener();};
 const valid=(ticket:number)=>!disposed&&active&&ticket===generation;
 const cancel=()=>{generation++;active=false;read.abort();write.abort();read=new AbortController();write=new AbortController();for(const item of queue)item.reject(Error('网页视图已变化，本次操作未重发。'));queue=[];writing=false;wake?.();wake=undefined;shown=undefined;invalidFrame=undefined;};
 const failure=(error:unknown)=>{cancel();update({ready:false,status:'offline',error:errorText(error),pending:0,...([403,410].includes((error as any)?.status)?{frame:null}:{})});if([403,409,410].includes((error as any)?.status))deps.onScopeChanged?.();};
 const delay=(ms:number,signal:AbortSignal)=>new Promise<void>(resolve=>{const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();},timer=setTimeout(done,ms);signal.addEventListener('abort',done,{once:true});if(signal.aborted)done();});
 async function loop(ticket:number){const scope=state.scope,signal=read.signal;const live=()=>valid(ticket)&&!signal.aborted;let after:string|undefined,failures=0;
  while(live())try{
   const meta=await post<ChromeRenderFrame|undefined>(prefix+'next',{...scope,...(after?{afterFrameId:after}:{}),waitMs:20000},25000,signal);if(!live())return;
   if(!meta){deps.onScopeChanged?.();await delay(100,signal);continue;}
   if(meta.mime!=='image/jpeg'||!Number.isSafeInteger(meta.size)||meta.size<1||meta.size>CHROME_RENDER_LIMITS.frameBytes||!Number.isInteger(meta.width)||!Number.isInteger(meta.height)||meta.width<1||meta.width>CHROME_RENDER_LIMITS.maxWidth||meta.height<1||meta.height>CHROME_RENDER_LIMITS.maxHeight||typeof meta.frameId!=='string'||typeof meta.viewportId!=='string')throw Error('网页画面描述无效。');
   const bytes=new Uint8Array(meta.size),download=new AbortController(),downloadSignal=AbortSignal.any([signal,download.signal]),check=()=>{if(!live()||downloadSignal.aborted)throw new DOMException('View changed','AbortError');};
   try{await readChromeBlocks(0,Math.ceil(meta.size/CHROME_RENDER_LIMITS.chunkBytes),async index=>{check();const offset=index*CHROME_RENDER_LIMITS.chunkBytes,chunk=await post<ChromeRenderChunk>(prefix+'frame',{...scope,frameId:meta.frameId,offset},15000,downloadSignal);check();
    if(chunk.frameId!==meta.frameId||chunk.offset!==offset||typeof chunk.data!=='string'||chunk.data.length>Math.ceil(CHROME_RENDER_LIMITS.chunkBytes/3)*4)throw Error('网页画面块无效。');
    const binary=atob(chunk.data),end=Math.min(meta.size,offset+CHROME_RENDER_LIMITS.chunkBytes);if(binary.length!==end-offset||chunk.nextOffset!==(end<meta.size?end:undefined))throw Error('网页画面不完整。');for(let n=0;n<binary.length;n++)bytes[offset+n]=binary.charCodeAt(n);
   },check);check();}finally{download.abort();}if(!live())return;
   failures=0;const displayed=new Promise<void>(resolve=>wake=resolve);update({frame:{meta,bytes,generation:ticket},status:shown?'ready':'loading',error:''});await displayed;if(!live())return;after=meta.frameId;
  }catch(error){if(!live())return;const status=(error as any)?.status;if(![403,409,410].includes(status)&&++failures<=3){update({ready:false,status:'reconnecting',error:''});await delay(500*2**(failures-1),signal);continue;}failure(error);return;}
 }
 function activate(scope:ChromeRenderScope,lastSeq=0){cancel();if(disposed)return;active=true;seq=Math.max(seq,lastSeq);deps.syncSequence?.(lastSeq);update({composing:false,scope:{tabId:scope.tabId,documentId:scope.documentId,leaseId:scope.leaseId,viewId:scope.viewId},frame:null,ready:false,status:'loading',error:'',pending:0});void loop(generation);}
 async function presented(frameId:string){const frame=state.frame,ticket=generation;if(!active||!frame||frameId===invalidFrame||frame.meta.frameId!==frameId||frame.generation!==ticket)return;
  if(shown&&(['viewportId','width','height','scrollX','scrollY'] as const).some(key=>shown![key]!==frame.meta[key])){geometryVersion++;update({});}
  shown=frame.meta;presentation=post(prefix+'presented',{...state.scope,frameId},10000,read.signal);
  try{await presentation;if(!valid(ticket)||state.frame!==frame)return;update({ready:true,status:'ready'});wake?.();wake=undefined;}catch(error){if(valid(ticket))failure(error);}
 }
 async function flush(ticket:number,signal:AbortSignal){
  const barrier=(action:ChromeRenderAction)=>['navigate','back','forward','reload','viewport','click','key','gesture'].includes(action.kind);
  while(valid(ticket)&&queue.length){const items:Pending[]=[];
   while(queue.length&&items.length<CHROME_LIMITS.commandBatchSize){const candidate=[...items,queue[0]],commands=candidate.map(item=>item.command);if(items.length&&new TextEncoder().encode(JSON.stringify({requestId:commands[0].requestId,commands})).length>CHROME_LIMITS.commandBatchBytes)break;items.push(queue.shift()!);if(barrier(items.at(-1)!.command.action))break;}
   try{await Promise.all(items.map(item=>item.presented));if(!valid(ticket))throw Error('网页视图已变化，本次操作未重发。');const commands=items.map(item=>item.command),body=commands.length===1?commands[0]:{requestId:commands[0].requestId,commands},result=await post<ChromeReceipt|{receipts:ChromeReceipt[]}>(prefix+'input',body,30000,signal);
    if(!valid(ticket))throw Error('网页视图已变化，本次操作未重发。');const receipts='receipts'in result?result.receipts:[result];
    if(receipts.length!==commands.length||receipts.some((receipt,i)=>receipt.requestId!==commands[i].requestId||receipt.leaseId!==commands[i].leaseId||receipt.seq!==commands[i].seq||receipt.phase!=='dispatched'))throw Error('操作结果待核对；不会自动重发。');
    update({pending:Math.max(0,state.pending-items.length)});for(const item of items)item.resolve();
   }catch(error){for(const item of items)item.reject(error);if(valid(ticket))failure(error);return;}
  }if(valid(ticket))writing=false;
 }
 function input(action:ChromeRenderAction,expected?:ChromeRenderBinding):Promise<void>{
  const navigation=['navigate','back','forward','reload','viewport','pointerCancel'].includes(action.kind);
  if(!active||!state.ready&&!navigation||disposed||state.pending>=128&&!['pointerUp','pointerCancel'].includes(action.kind))return Promise.reject(Error('网页暂不可操作，请核对连接与当前画面。'));
  const ticket=generation,scope=state.scope,signal=write.signal,reference=shown;
  if(!navigation&&!reference)return Promise.reject(Error('请先等待网页画面。'));
  if(expected&&(expected.generation!==generation||expected.geometryVersion!==geometryVersion||!reference||(['viewportId','width','height','scrollX','scrollY'] as const).some(key=>reference[key]!==expected.frame[key])))return Promise.reject(Error('网页或显示范围已变化，本次手势未发送，请重新操作。'));
  const command:ChromeRenderCommand={...scope,requestId:crypto.randomUUID(),seq:deps.nextSequence?.()??++seq,...(!navigation?{frameId:reference!.frameId,viewportId:reference!.viewportId}:{}),action};update({pending:state.pending+1});
  const work=new Promise<void>((resolve,reject)=>queue.push({command,presented:navigation?Promise.resolve():presentation,resolve,reject}));if(!writing){writing=true;queueMicrotask(()=>void flush(ticket,signal));}return work;
 }
 async function pause(notify=true){const scope=state.scope,wasActive=active;cancel();update({ready:false,status:'paused',frame:null,pending:0});if(notify&&wasActive)await post(prefix+'pause',{...scope,requestId:crypto.randomUUID()},10000).catch(()=>{});}
 return {setComposing:(composing:boolean)=>update({composing}),subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},getSnapshot:()=>state,activate,presented,input,
  async resize(width:number,height:number){if(!active)return;geometryVersion++;read.abort();read=new AbortController();shown=undefined;invalidFrame=state.frame?.meta.frameId;wake?.();wake=undefined;update({ready:false});
   await input({kind:'viewport',width:Math.max(240,Math.min(1280,Math.round(width))),height:Math.max(240,Math.min(1920,Math.round(height)))});if(active)void loop(generation);
  },pause,disconnect(){cancel();update({ready:false,status:'offline',pending:0});},dispose(){if(disposed)return;void pause();disposed=true;listeners.clear();},
 };
}
export type ChromeRenderSession=ReturnType<typeof createChromeRenderSession>;
