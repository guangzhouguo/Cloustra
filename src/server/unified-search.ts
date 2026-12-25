import express from 'express';
import {z} from 'zod';
import {createSpotlightSearch} from './file-search-spotlight.js';
import {runFileSearch, type SpotlightProvider} from './file-search.js';
import type {FileSearchPlanner} from './file-search-planner.js';
import type {FileSearchStreamEvent, SearchResponse, SearchStatus} from '../shared/unified-search.js';

export function searchWorkerUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !url.port || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('搜索服务必须是本机 HTTP 地址。');
  return url.origin;
}

// Only explicitly declared operations are exposed; the worker token stays on the host.
export function unifiedSearchRoutes(options: {
  workerUrl?:string; sourceUrl?:string; spotlight?:SpotlightProvider;
  planner?:FileSearchPlanner; plannerAvailable?:()=>boolean;
} = {}) {
  const spotlight=options.spotlight??createSpotlightSearch();
  const plannerAvailable=options.plannerAvailable??(()=>!!options.planner);
  const router = express.Router();
  let token = '';
  const worker = searchWorkerUrl(options.workerUrl ?? process.env.MAC_BUTLER_SEARCH_URL ?? 'http://127.0.0.1:8765');
  const source = searchWorkerUrl(options.sourceUrl ?? `http://127.0.0.1:${process.env.MAC_BUTLER_PORT || '4317'}`);
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (res.locals.accessMode !== 'local') return res.status(403).json({error: '统一搜索仅允许从运行管家的主机访问。'});
    next();
  });
  async function call<T=unknown>(path:string, body?:unknown, requestSignal?:AbortSignal, timeoutMs?:number):Promise<T> {
    const deadline=AbortSignal.timeout(timeoutMs??(path==='/api/status'?4_000:125_000));
    const signal=requestSignal?AbortSignal.any([requestSignal,deadline]):deadline;
    if (!token) {
      const home = await fetch(worker, {signal, redirect: 'error'});
      if (!home.ok) throw new Error('搜索服务未就绪。');
      token = (await home.text()).match(/name="yuncang-token" content="([A-Za-z0-9_-]+)"/)?.[1] ?? '';
      if (!token) throw new Error('搜索服务版本不兼容。');
    }
    const response = await fetch(worker + path, {method: body === undefined ? 'GET' : 'POST', signal, redirect: 'error', headers: {'X-Yuncang-Token': token, 'Content-Type': 'application/json'}, ...(body === undefined ? {} : {body: JSON.stringify(body)})});
    if (response.status === 403) { token = ''; throw new Error('搜索服务刚刚重启，请重试。'); }
    const value = await response.json() as {detail?: unknown};
    if (!response.ok) throw new Error(typeof value.detail === 'string' ? value.detail : '搜索请求未完成。');
    return value as T;
  }
  router.get('/status', async (_req,res)=>{
    const capabilities={...(spotlight.backend && {backend:spotlight.backend}),spotlight:spotlight.available,dsh:plannerAvailable(),index:true,...(options.planner?.review?{feedback:true}:{})};
    try{
      const value=await call<SearchStatus>('/api/status');
      res.json({...value,file_search:capabilities});
    }catch(error){
      if(!spotlight.available) throw error;
      const fallback:SearchStatus={
        file_search:{...capabilities,index:false},roots:[],stats:{files:0},scan:{running:false},semantic:{status:'unavailable'},
        settings:{deepseek_configured:false,share_content_snippets:false},
        knowledge:{enabled:false,include_codex:false,counts:{},state:{running:false,phase:'offline',error:null},sources:[]},
      };
      res.json(fallback);
    }
  });
  router.post('/query', async (req,res)=>{
    const body=z.object({
      query:z.string().trim().min(1).max(600), source:z.enum(['all','file','conversation','task']).default('all'),
      task_status:z.enum(['','failed','running','completed','cancelled','unknown','ready','waiting']).default(''),
      previous_query:z.string().trim().max(600).optional(),use_dsh:z.boolean().optional(),use_feedback:z.boolean().optional(),use_spotlight:z.boolean().optional(),
      local_sources_only:z.boolean().optional(),
    }).strict().refine(value=>!value.local_sources_only || value.source==='file' && !value.task_status).parse(req.body);
    const lifetime=new AbortController();
    const abort=()=>{if(!res.writableEnded) lifetime.abort();};
    res.once('close',abort);
    try{
      const legacy=!body.local_sources_only && body.use_spotlight===undefined && body.use_dsh===undefined && body.previous_query===undefined;
      if(legacy||body.source==='conversation'||body.source==='task'||body.task_status) {
        res.json(await call<SearchResponse>('/api/search',{query:body.query,source:body.source,task_status:body.task_status},lifetime.signal));
      }else{
        const workerDeadline=AbortSignal.timeout(105_000);
        const perCall=body.use_spotlight && spotlight.available ? 12_000 : undefined;
        const worker=(query:string,source:string,task_status:string,signal:AbortSignal)=>call<SearchResponse>('/api/search',{query,source,task_status},AbortSignal.any([signal,workerDeadline]),perCall);
        const sources={worker,spotlight,planner:options.planner,plannerAvailable};
        res.vary('Accept');
        if(req.accepts(['application/json','application/x-ndjson'])!=='application/x-ndjson') {
          const result=await runFileSearch(body,sources,lifetime.signal);
          if(!lifetime.signal.aborted) res.json(result);
          return;
        }
        // A snapshot replaces the preceding one. A slow local client needs only
        // the latest pending snapshot, followed by the authoritative terminal event.
        let pending:FileSearchStreamEvent|undefined;
        const send=(event:FileSearchStreamEvent)=>{
          if(lifetime.signal.aborted || res.destroyed) return;
          if(!res.headersSent) res.set('Content-Type','application/x-ndjson; charset=utf-8');
          res.write(JSON.stringify(event)+'\n');
        };
        const drain=()=>{if(pending){const latest=pending;pending=undefined;send(latest);}};
        res.on('drain',drain);
        try {
          const result=await runFileSearch(body,sources,lifetime.signal,snapshot=>{
            const event={type:'progress',snapshot} as const;
            if(res.writableNeedDrain) pending=event;
            else {pending=undefined;send(event);}
          });
          drain();
          send({type:'complete',result});
          if(!lifetime.signal.aborted) res.end();
        } catch(error) {
          if(lifetime.signal.aborted) return;
          // Before the first batch ordinary HTTP status/error handling still applies.
          if(!res.headersSent) throw error;
          send({type:'error',message:'文件搜索中断，请重新查找。'});
          res.end();
        } finally {res.off('drain',drain);}
      }
    }finally{res.off('close',abort);}
  });
  router.post('/connection', async (req, res) => {
    const body = z.object({enabled: z.boolean(), include_codex: z.boolean().default(false)}).strict().parse(req.body);
    res.json(await call('/api/sources/mac-butler', {...body, base_url: source}));
  });
  router.post('/sync', async (_req, res) => res.json(await call('/api/scan', {})));
  router.post('/choose-folder', async (_req, res) => {
    const choice = await call('/api/pick-folder', {}) as {path: string|null};
    res.json(choice.path ? await call('/api/roots', {path: choice.path}) : {cancelled: true});
  });
  const detail = (kind: 'content'|'files') => async (req: express.Request, res: express.Response) => {
    const id = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/).parse(req.params.id);
    res.json(kind==='files' && id.startsWith('spot-') ? await spotlight.detail(id) : await call(`/api/${kind}/${id}`));
  };
  router.get('/content/:id', detail('content'));
  router.get('/files/:id', detail('files'));
  router.post('/files/:id/verify', async (req,res)=>{
    const id=z.string().regex(/^[a-zA-Z0-9-]{1,80}$/).parse(req.params.id);
    const {phrase,mtime}=z.object({phrase:z.string().trim().min(1).max(120).regex(/^[^\p{Cc}]+$/u),mtime:z.number().finite()}).strict().parse(req.body);
    if(!id.startsWith('spot-') || !spotlight.verify){
      return res.json({status:'unconfirmed',evidence:'此候选没有可在本机核对的 Spotlight 文件引用。'});
    }
    res.json(await spotlight.verify(id,phrase,mtime));
  });
  router.post('/files/:id/:action', async (req, res) => {
    const id = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/).parse(req.params.id);
    const action = z.enum(['open','reveal']).parse(req.params.action);
    if(id.startsWith('spot-')){
      await spotlight.action(id,action);
      res.json({ok:true});
    }else res.json(await call(`/api/files/${id}/${action}`, {}));
  });
  router.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof z.ZodError) return res.status(400).json({error: '搜索参数不正确。'});
    const message = error instanceof Error && error.message !== 'fetch failed' ? error.message : '无法连接本机搜索服务。请启动云舱检索服务（默认端口 8765）后重试。';
    const status=(error as {status?:number})?.status;
    res.status(status && [400,403,404,409,410].includes(status)?status:503).json({error:message});
  });
  return router;
}
