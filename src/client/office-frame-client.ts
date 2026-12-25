import {z} from 'zod';
import {wordParagraphSchema,wordSnapshotSchema,wordActionPreviewSchema,type WordSnapshot,type WordActionPreview,type WordExecutableSuggestion,type WordParagraph,type WordSuggestion} from '../shared/word-assistance';
import {computerAssetUrl} from './computer-scope';
/** Only our same-origin editor window can send document changes/serialized bytes. */
export const OFFICE_MESSAGE='butler-office-v3';
export function officeFrameUrl(pathname:string):string {
  const preview=/^\/_developer-preview\/r\/([A-Za-z0-9][A-Za-z0-9._-]{0,95})(?:\/|$)/.exec(pathname);
  return preview?`/_developer-preview/r/${preview[1]}/office.html`:computerAssetUrl('/office.html',pathname);
}
/** Retire the legacy Word-only worker from its parent before mounting a frame.
 * A stalled worker can intercept the entry module before recovery code runs. */
export async function prepareOfficeFrame(path:string,origin:string):Promise<void>{
  const url=new URL(path,origin);url.search='';url.hash='';
  if(url.origin!==origin||!url.pathname.endsWith('/office.html'))return;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    await Promise.race([(async()=>{
      if(typeof navigator==='undefined'||!navigator.serviceWorker)return;
      const registration=await navigator.serviceWorker.getRegistration(url.href);
      if(registration?.scope===url.href)await registration.unregister();
    })(),new Promise<void>(resolve=>{timer=setTimeout(resolve,1500);})]);
  }catch{/* A blocked worker API must not prevent ordinary network loading. */}
  finally{clearTimeout(timer);}
}
export class OfficeFrameClient {
  private session=crypto.randomUUID();
  private replies:MessagePort|null=null;
  private started=false;
  private instance?:string;
  // A cached frame can announce boot before React attaches its listener.
  private probes=0;
  private probeTimer?:ReturnType<typeof setTimeout>;
  probe(){
    if(this.started||this.disposed||this.probes>=20)return;
    this.send('probe');
    if(!this.probeTimer)this.probeTimer=setTimeout(()=>{this.probeTimer=undefined;this.probe();},Math.min(8000,1000*2**this.probes++));
  }
  private disposed=false;
  private pending=new Map<string,{resolve:(bytes:ArrayBuffer)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  private assistance=new Map<string,{resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  constructor(private target:Pick<Window,'postMessage'>,private origin:string,private load:{bytes:Uint8Array|Promise<Uint8Array>;title:string;theme:'light'|'dark';locked:boolean;keyboard?:boolean},private events:{ready:()=>void;change:()=>void;save:()=>void;error:(message:string)=>void;warning?:(message:string)=>void;startupError?:(message:string)=>void}){}
  private send(type:string,extra:Record<string,unknown>={}){this.target.postMessage({channel:OFFICE_MESSAGE,session:this.session,type,...extra},this.origin);}
  receive(event:Pick<MessageEvent,'source'|'origin'|'data'>){
    if(this.disposed||event.source!==this.target||event.origin!==this.origin)return;
    const data=event.data;if(!data||data.channel!==OFFICE_MESSAGE)return;
    if(data.type==='startup-error'){
      if(!this.started&&typeof data.message==='string')(this.events.startupError??this.events.error)(data.message.slice(0,500));
      return;
    }
    if(data.type==='boot'){
      if(this.started){if(this.instance&&data.instance===this.instance)return;this.events.error('编辑器意外重新载入，请核对尚未保存的修改。');return;}
      this.started=true;clearTimeout(this.probeTimer);this.instance=typeof data.instance==='string'?data.instance:undefined;
      const deliver=(bytes:Uint8Array)=>{
        if(this.disposed)return;
        // A port bound to the verified frame survives async WebKit exports, where
        // the reply's window message event can have a different source proxy.
        const channel=new MessageChannel();this.replies=channel.port1;
        this.replies.onmessage=e=>this.receiveReply(e.data);
        this.target.postMessage({channel:OFFICE_MESSAGE,session:this.session,type:'load',...this.load,bytes:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)},this.origin,[channel.port2]);
      };
      if(this.load.bytes instanceof Uint8Array)deliver(this.load.bytes);
      else void this.load.bytes.then(deliver).catch(()=>{if(!this.disposed)this.events.error('Word 文件读取失败，请恢复连接后重试。');});
      return;
    }
    this.receiveReply(data);
  }
  private receiveReply(data:MessageEvent['data']){
    if(this.disposed||data?.channel!==OFFICE_MESSAGE||data.session!==this.session)return;
    if(data.type==='ready')this.events.ready();
    else if(data.type==='change')this.events.change();
    else if(data.type==='save')this.events.save();
    else if(data.type==='warning'&&typeof data.message==='string')this.events.warning?.(data.message.slice(0,500));
    else if(data.type==='error'&&typeof data.message==='string')this.events.error(data.message.slice(0,500));
    else if(data.type==='word-assistance-result'&&typeof data.requestId==='string'){
      const pending=this.assistance.get(data.requestId);if(!pending)return;clearTimeout(pending.timer);this.assistance.delete(data.requestId);
      if(typeof data.error==='string')pending.reject(Error(data.error.slice(0,500)));else pending.resolve(data.value);
    }
    else if(data.type==='serialized'&&typeof data.requestId==='string'){
      const request=this.pending.get(data.requestId);if(!request)return;clearTimeout(request.timer);this.pending.delete(data.requestId);
      if(data.bytes instanceof ArrayBuffer&&data.bytes.byteLength>0&&data.bytes.byteLength<=50*1024*1024)request.resolve(data.bytes);
      else request.reject(Error(typeof data.error==='string'?data.error.slice(0,500):'编辑器返回的文件无效。'));
    }
  }
  state(theme:'light'|'dark',locked:boolean,keyboard=false){if(this.load.theme===theme&&this.load.locked===locked&&!!this.load.keyboard===keyboard)return;this.load={...this.load,theme,locked,keyboard};if(this.started)this.send('state',{theme,locked,keyboard});}
  markSaved(){this.send('saved');}
  save():Promise<ArrayBuffer>{return new Promise((resolve,reject)=>{
    const requestId=crypto.randomUUID(),timer=setTimeout(()=>{this.pending.delete(requestId);reject(Error('文档整理超时，修改仍保留，请稍后重试。'));},30000);
    this.pending.set(requestId,{resolve,reject,timer});this.send('serialize',{requestId});
  });}
  private wordRequest(operation:'snapshot'|'snapshot-v2'|'preview'|'apply'|'undo-assistance',suggestion?:WordSuggestion,previewId?:string):Promise<unknown>{
    if(this.disposed)return Promise.reject(Error('编辑器已关闭。'));
    return new Promise((resolve,reject)=>{const requestId=crypto.randomUUID(),timer=setTimeout(()=>{this.assistance.delete(requestId);reject(Error('修改建议处理超时，草稿仍保留。'));},15000);this.assistance.set(requestId,{resolve,reject,timer});this.send('word-assistance',{operation,requestId,...(suggestion?{suggestion}:{}),...(previewId?{previewId}:{})});});
  }
  async snapshotWord():Promise<WordParagraph[]>{return z.array(wordParagraphSchema).min(1).max(1000).parse(await this.wordRequest('snapshot'));}
  async undoAssistance(){if(await this.wordRequest('undo-assistance')!==true)throw Error('撤销未确认。');}
  async snapshotDocument():Promise<WordSnapshot>{return wordSnapshotSchema.parse(await this.wordRequest('snapshot-v2'));}
  async previewWord(suggestion:WordExecutableSuggestion):Promise<WordActionPreview>{return wordActionPreviewSchema.parse(await this.wordRequest('preview',suggestion));}
  async applyWord(suggestion:WordSuggestion,previewId?:string){if(await this.wordRequest('apply',suggestion,previewId)!==true)throw Error('修改建议未确认应用。');}
  dispose(){this.disposed=true;clearTimeout(this.probeTimer);this.replies?.close();this.replies=null;for(const request of this.assistance.values()){clearTimeout(request.timer);request.reject(Error('编辑器已关闭。'));}this.assistance.clear();for(const request of this.pending.values()){clearTimeout(request.timer);request.reject(Error('编辑器已关闭。'));}this.pending.clear();}
}
