import {pagesQuery} from '../../shared/remote/collection.js';
import {boundedLegacy} from '../remote/collection.js';
import {domainBuilder,domainRouter,remoteBytes,json} from '../remote/domain.js';
import {randomUUID} from 'node:crypto';
import {artifactLookupQuery,DOCUMENTS_CONTRACTS} from '../../shared/remote/documents.js';
import { z } from 'zod';
import type { SessionDetail, SessionItem } from '../../shared/types.js';
import type { UwPdfPreview, UwRequest, UwTask, UwView } from '../../shared/uw.js';
import type { Store } from '../store.js';
import type { SessionImages } from '../session-images.js';
import { readBoundedSessionPresentation, presentSessionDetail } from '../session-presentation.js';

export interface UwHttpPort {
  get(threadId:string):Promise<UwView>;
  display?(threadId:string,before?:string,limit?:number,taskBefore?:string):Promise<UwView>;
  displayFile?(threadId:string,messageId:string,kind:'text'|'source'):Promise<{bytes:Buffer;mime:string;name:string}>;
  send(threadId:string,request:UwRequest):Promise<UwTask>;
  stop(threadId:string,taskId:string):Promise<UwTask>;
}
export interface UwPdfPort {
  location?(threadId:string,token:string):string|undefined;
  project(detail:SessionDetail):Promise<UwPdfPreview[]>;
  read(token:string,kind:'original'|number):Promise<{bytes:Buffer;mime:string;name:string;sourcePath?:string}|undefined>;
}
interface Options {
  uw?:UwHttpPort; pdf?:UwPdfPort;
  adapter:{read(threadId:string,limit?:number,options?:{fileReferences:'visible-window'}):Promise<SessionDetail>};
  store:Pick<Store,'getAttachment'>; images:SessionImages;
}
const uuid=z.string().uuid();
const requestSchema=z.object({requestId:uuid,text:z.string().max(50000),attachmentIds:z.array(uuid).max(10).refine(ids=>new Set(ids).size===ids.length).optional()})
  .strict().refine(value=>value.text.trim().length>0||!!value.attachmentIds?.length);

/** Mounted after the application's shared local/mobile authentication and CSRF gates. */
export function createUwHandlers(options:Options) {
  const {handlers,register}=domainBuilder(DOCUMENTS_CONTRACTS);
  type PreviewJob={threadId:string;ticket:string;result:Promise<UwPdfPreview[]>};
  const pendingPreviews=new Map<string,PreviewJob>();
  const tickets=new Map<string,PreviewJob>();
  register('GET', '/api/uw/codex/sessions/:id/artifacts', async call => {
    const id=uuid.parse(call.params.id);
    const {lookup}=artifactLookupQuery.parse(call.query);
    const pdf=options.pdf;
    if(!pdf)return json({items:[]},200);
    const requested=lookup && lookup!=='start' ? tickets.get(lookup) : undefined;
    let job=requested?.threadId===id ? requested : pendingPreviews.get(id);
    if(!job){
      const ticket=randomUUID();
      const result=options.adapter.read(id,200,{fileReferences:'visible-window'})
        .then(detail=>pdf.project(detail))
        .finally(()=>{
          pendingPreviews.delete(id);
          if(tickets.has(ticket))setTimeout(()=>tickets.delete(ticket),60_000).unref();
        });
      job={threadId:id,ticket,result};
      pendingPreviews.set(id,job);
    }
    if(!lookup)return json({items:await job.result},200);
    // A short response keeps the read off the socket while the host renders. A
    // reconnect can collect the same result, under the original thread's grant.
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      const items=await Promise.race([job.result,new Promise<undefined>(resolve=>{
        timer=setTimeout(()=>resolve(undefined),400);
      })]);
      if(items!==undefined)return json({items},200);
      tickets.set(job.ticket,job);
      return json({pending:job.ticket,items:[]},202);
    }finally{clearTimeout(timer);}
  });
  register('GET', '/api/uw/codex/sessions/:id', async (call,context) => {
    const wireQuery = call.query;
    const id = uuid.parse(call.params.id);
    if (!options.uw)
        return json({ error: "浮动云舱尚未启动。" }, 409);
    const pageQuery=pagesQuery.extend({before:uuid.optional(),taskBefore:uuid.optional()}).strict().parse(wireQuery);
    if(pageQuery.pages!=='true'&&(pageQuery.before||pageQuery.taskBefore))throw Object.assign(Error('历史分页需要 pages=true。'),{status:400});
    const project=async(limit:number)=>{
    const view = pageQuery.pages==='true'&&options.uw!.display?await options.uw!.display(id,pageQuery.before,limit,pageQuery.taskBefore):await options.uw!.get(id);
    // Both UW uploads and original turn evidence use the existing authenticated image reader.
    const shell = await options.adapter.read(id, 1);
    const messages = [];const sourceCache=new Map<string,{turnId:string;items:SessionItem[];truncated?:boolean}>();
    for (const raw of view.messages) {
        const message={...raw};const base=`/api/uw/codex/sessions/${id}/messages/${message.id}`;
        if(pageQuery.pages==='true'&&options.uw!.displayFile&&message.text.length>32768){message.text=message.text.slice(0,32768).replace(/[\uD800-\uDBFF]$/u,'');message.textTruncated=true;message.textUrl=base+'/text';}
        const item: SessionItem = { id: message.id, role: message.role, text: message.text, kind: message.role === 'user' ? 'userMessage' : 'agentMessage', timestamp: message.createdAt,
            imageSources: message.attachmentIds.flatMap(attachmentId => {
                const file = options.store.getAttachment(attachmentId);
                return file && /^image\//.test(file.mimeType) ? [{ id: file.id, name: file.name, path: file.path }] : [];
            }) };
        const projected = await options.images.project({ ...shell, items: [item] }, 'codex');
        let source: {turnId:string;items:SessionItem[];truncated?:boolean;originalUrl?:string}|undefined;
        if(message.source){
          source=sourceCache.get(message.source.turnId);
          if(!source){source={turnId:message.source.turnId,items:presentSessionDetail(await options.images.project({...shell,items:message.source.items},'codex')).items};
            if(pageQuery.pages==='true'&&options.uw!.displayFile&&Buffer.byteLength(JSON.stringify(source))>256*1024)source={turnId:source.turnId,items:[],truncated:true};
            sourceCache.set(source.turnId,source);
          }
          if(source.truncated)source={...source,originalUrl:base+'/source'};
        }
        messages.push({ ...message, images: projected.items[0].images, ...(source ? { source } : {}) });
    }
    // Remote clients see the billing scope and model, never personal labels
    // or the owner's local usage reminders.
    if(view.modelSource&&context.accessMode!=='local'){
      const {scope,model}=view.modelSource;
      return {...view,messages,modelSource:{scope,model}};
    }
    return {...view,messages};};
    const body=pageQuery.pages==='true'?await readBoundedSessionPresentation(100,project):boundedLegacy(await project(300));
    return json(body, 200);
});
  register('GET','/api/uw/codex/sessions/:id/messages/:messageId/:kind',async(call)=>{
    if(!options.uw?.displayFile)return json({error:'此主机不支持完整 UW 记录。'},409);
    const file=await options.uw.displayFile(uuid.parse(call.params.id),uuid.parse(call.params.messageId),z.enum(['text','source']).parse(call.params.kind));
    return remoteBytes(file.bytes,file.mime,{'Content-Disposition':`attachment; filename="${file.name}"`},file.name);
  });
  register('POST', '/api/uw/codex/sessions/:id/messages', async (call) => {
    const id = uuid.parse(call.params.id);
    const request = requestSchema.parse(call.body);
    if (!options.uw)
        return json({ error: "浮动云舱尚未启动。" }, 409);
    return json(await options.uw.send(id, request), 202);
});
  register('POST', '/api/uw/codex/sessions/:id/tasks/:taskId/stop', async (call) => {
    const id = uuid.parse(call.params.id), taskId = uuid.parse(call.params.taskId);
    z.object({}).strict().parse(call.body);
    if (!options.uw)
        return json({ error: "浮动云舱尚未启动。" }, 409);
    return json(await options.uw.stop(id, taskId), 200);
});
  async function pdf(call:import('../../shared/remote/contracts.js').RemoteCall,kind:'original'|number) {
    const token=z.string().regex(/^[A-Za-z0-9_-]{43}$/).parse(call.params.token);
    z.object({}).strict().parse(call.query);
    const file=await options.pdf?.read(token,kind);
    if(!file)return json({error:'PDF 预览已过期或原文件不可用，请刷新会话。'},404);
    return remoteBytes(file.bytes,file.mime,{'Content-Security-Policy':"sandbox; default-src 'none'",'Content-Disposition':kind==='original'?`attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`:'inline'},file.name);
  }
  register('GET', '/api/uw/pdf/:token/original', async (call) => {
    return pdf(call, 'original');
});
  register('GET', '/api/uw/pdf/:token/page/:page', async (call) => {
    return pdf(call, z.coerce.number().int().min(1).max(3).parse(call.params.page));
});
  return handlers;
}

export function uwRoutes(options:Options){return domainRouter(createUwHandlers(options),DOCUMENTS_CONTRACTS,'/api/uw');}
