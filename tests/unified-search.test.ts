import express from 'express';
import {createServer, type Server} from 'node:http';
import {afterEach, expect, it} from 'vitest';
import {runFileSearch} from '../src/server/file-search';
import type {FileSearchStreamEvent, SearchHit, SearchResponse} from '../src/shared/unified-search';
import {searchWorkerUrl, unifiedSearchRoutes} from '../src/server/unified-search';
const servers:Server[]=[];
afterEach(async()=>{await Promise.all(servers.splice(0).map(s=>new Promise<void>(resolve=>{s.closeAllConnections();s.close(()=>resolve());})));});
async function listen(app:express.Express){const s=createServer(app);servers.push(s);await new Promise<void>(resolve=>s.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${(s.address() as {port:number}).port}`;}
it('restricts worker configuration to local loopback',()=>{
  for(const value of ['https://example.com:8765','http://192.168.1.2:8765','http://user:password@localhost:8765','http://localhost:8765/api','http://localhost:8765/?secret=x'])expect(()=>searchWorkerUrl(value)).toThrow();
  expect(searchWorkerUrl('http://127.0.0.1:8765')).toBe('http://127.0.0.1:8765');
});

it('keeps private chat search and selected phrase checks off the independent worker, including retries',async()=>{
  const calls:string[]=[];
  const worker=express();worker.use((req,res)=>{calls.push(req.path);res.status(500).end();});
  const app=express();app.use(express.json());
  app.use((_req,res,next)=>{res.locals.accessMode='local';next();});
  const hit:SearchHit={name:'Private PDF.pdf',path:'/Synthetic/private.pdf',source:'Spotlight',kind:'file',mtime:1,id:'spot-aa',status:'ready',snippet:'',label:'文件名',reasons:[]};
  const planner=Object.assign(async()=>['string cosmology'],{review:async(input:{round:number})=>{
    expect(JSON.stringify(input)).not.toContain(hit.path);expect(JSON.stringify(input)).not.toContain(hit.name);
    return {action:'retry' as const,reason:'weak_matches' as const,terms:['higher derivative corrections']};
  }});
  const searched:string[][]=[],verified:unknown[][]=[];
  const spotlight={backend:'butler-index' as const,available:true,search:async(terms:string[])=>{searched.push(terms);return [hit];},detail:async()=>({chunks:[]}),action:async()=>{},
    verify:async(id:string,phrase:string,mtime:number)=>{verified.push([id,phrase,mtime]);return {status:'matched' as const,page:1,evidence:'PDF 第 1 页：synthetic'};}};
  app.use('/search',unifiedSearchRoutes({workerUrl:await listen(worker),planner,spotlight}));
  const url=await listen(app);
  const post=(path:string,body:unknown)=>fetch(url+'/search'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const local={query:'α′ corrections',source:'file',local_sources_only:true};
  const response=await post('/query',{...local,use_dsh:true,use_feedback:true});
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({file_search:{backend:'butler-index',planner:'dsh',coverage:{spotlight:'complete',index:'disabled'}}});
  expect(searched).toHaveLength(2);
  expect((await post('/query',local)).status).toBe(200);
  expect((await post('/query',{...local,source:'conversation'})).status).toBe(400);
  expect((await post('/query',{...local,task_status:'failed'})).status).toBe(400);
  const clue={phrase:'α′修正',mtime:1};
  expect(await (await post('/files/spot-aa/verify',clue)).json()).toMatchObject({status:'matched',page:1});
  expect(await (await post('/files/indexed-aa/verify',clue)).json()).toMatchObject({status:'unconfirmed'});
  expect((await post('/files/spot-aa/verify',{...clue,path:hit.path})).status).toBe(400);
  expect(verified).toEqual([['spot-aa',clue.phrase,1]]);
  expect(calls).toEqual([]);
});
it('keeps the worker token private, validates requests and pins the content source to this host',async()=>{
  const calls:{path:string;body:unknown}[]=[];
  const worker=express();worker.use(express.json());
  worker.get('/',(_req,res)=>res.send('<meta name="yuncang-token" content="private-worker-token">'));
  worker.use((req,res)=>{expect(req.header('X-Yuncang-Token')).toBe('private-worker-token');calls.push({path:req.path,body:req.body});res.json(req.path==='/api/status'?{knowledge:{enabled:false}}:{ok:true});});
  const workerUrl=await listen(worker), app=express();app.use(express.json());
  app.use((_req,res,next)=>{res.locals.accessMode='local';next();});app.use('/search',unifiedSearchRoutes({workerUrl,sourceUrl:'http://127.0.0.1:4327'}));
  const url=await listen(app);
  const status=await (await fetch(url+'/search/status')).json();
  expect(JSON.stringify(status)).not.toContain('private-worker-token');
  expect(status.file_search.backend).toBe('butler-index');
  const post=(path:string,body:unknown)=>fetch(url+'/search'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  expect((await post('/connection',{enabled:true,include_codex:false,base_url:'http://outside.example'})).status).toBe(400);
  expect((await post('/connection',{enabled:true,include_codex:false})).status).toBe(200);
  expect(calls.at(-1)).toEqual({path:'/api/sources/mac-butler',body:{enabled:true,include_codex:false,base_url:'http://127.0.0.1:4327'}});
  expect((await post('/query',{query:'上下文复用',source:'conversation'})).status).toBe(200);
  expect((await post('/query',{query:'x',source:'arbitrary'})).status).toBe(400);
  expect((await post('/files/a/execute',{})).status).toBe(400);
});
it.each(['remote','public'])('rejects %s requests before touching the local worker',async mode=>{
  const app=express();app.use((_req,res,next)=>{res.locals.accessMode=mode;next();});app.use('/search',unifiedSearchRoutes({workerUrl:'http://127.0.0.1:1'}));
  expect((await fetch(await listen(app)+'/search/status')).status).toBe(403);
});

it('uses DSH bilingual clues for both search sources and keeps several candidates actionable',async()=>{
  const {vi}=await import('vitest');
  const original='想找关于潮汐方向的资料';
  const phrase='tidal direction';
  const file=(id:string,name:string,origin:string)=>({
    id,name,path:'/Synthetic/'+name,kind:'file' as const,source:origin,mtime:1,status:'ready',
    snippet:'tidal direction observations',label:'摘要',reasons:['名称或正文包含检索词'],
  });
  const indexed=file('index-a','Tidal direction – A.txt','文件索引');
  const native=file('spot-1234','Tidal direction Ｂ.txt','Spotlight');
  const worker=express();worker.use(express.json());
  worker.get('/',(_req,res)=>res.send('<meta name="yuncang-token" content="test-worker">'));
  const workerCalls:string[]=[];
  worker.post('/api/search',(req,res)=>{
    workerCalls.push(req.body.query);
    res.json({results:req.body.query===phrase?[indexed]:[],warnings:[],used_deepseek:false});
  });
  const workerUrl=await listen(worker);
  const search=vi.fn(async (_terms:string[])=>[native]);
  const detail=vi.fn(async()=>({name:native.name,chunks:[]}));
  const action=vi.fn(async()=>{});
  const variants=['潮汐方向','潮流转向','潮汐反转',phrase];
  const planner=vi.fn(async(_query:string)=>variants);
  const app=express();app.use(express.json());
  app.use((_req,res,next)=>{res.locals.accessMode='local';next();});
  app.use('/search',unifiedSearchRoutes({workerUrl,planner,spotlight:{available:true,search,detail,action}}));
  const base=await listen(app);
  const post=(path:string,body:unknown)=>fetch(base+'/search'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const response=await post('/query',{query:original,source:'file',use_dsh:true,use_spotlight:true});expect(response.status).toBe(200);
  const result=await response.json();
  expect(result.results.map((hit:{id:string})=>hit.id).sort()).toEqual([indexed.id,native.id]);
  expect(result.file_search).toMatchObject({planner:'dsh',variants,spotlight:true});
  expect(workerCalls[0]).toBe(original);
  expect(workerCalls.slice(1)).toContain(phrase);
  expect(workerCalls.slice(1).length).toBeLessThanOrEqual(3);
  expect(search.mock.calls[0][0].slice(0,8)).toContain(phrase);
  expect(planner.mock.calls[0][0]).toBe(original);
  expect((await fetch(base+'/search/files/'+native.id)).status).toBe(200);expect(detail).toHaveBeenCalledWith(native.id);
  expect((await post('/files/'+native.id+'/reveal',{})).status).toBe(200);
  expect(action).toHaveBeenCalledWith(native.id,'reveal');
  await post('/query',{query:'第二版',previous_query:original,source:'file',use_dsh:true,use_spotlight:false});
  expect(planner.mock.calls.at(-1)?.[0]).toContain(original);expect(planner.mock.calls.at(-1)?.[0]).toContain('第二版');
  expect(search).toHaveBeenCalledTimes(1);
  await post('/query',{query:'C++ [B]',source:'file',use_dsh:false,use_spotlight:false});
  expect(planner).toHaveBeenCalledTimes(2);
  const legacy=await post('/query',{query:phrase,source:'file'});
  expect(await legacy.json()).toEqual({results:[indexed],warnings:[],used_deepseek:false});
  expect(planner).toHaveBeenCalledTimes(2);
  expect(search).toHaveBeenCalledTimes(1);
});

it('returns available native candidates if the index and DSH are offline',async()=>{
  const title='C++ ［β］.txt';
  const app=express();app.use(express.json());
  app.use((_req,res,next)=>{res.locals.accessMode='local';next();});
  app.use('/search',unifiedSearchRoutes({workerUrl:'http://127.0.0.1:1',
    planner:async()=>{throw Error('synthetic model offline');},
    spotlight:{available:true,search:async()=>[{kind:'file',id:'spot-abc',name:title,path:'/Synthetic/'+title,source:'Spotlight',status:'ready',mtime:1,snippet:'',label:'文件名',reasons:['文件名匹配']}],
      detail:async()=>({chunks:[]}),action:async()=>{}},
  }));
  const base=await listen(app);
  expect((await (await fetch(base+'/search/status')).json()).file_search).toEqual({dsh:true,spotlight:true,index:false});
  const query=(option:object)=>fetch(base+'/search/query',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:'C++ [β]',source:'file',...option})});
  const result=await (await query({use_spotlight:true,use_dsh:true})).json();expect(result.results.map((r:{name:string})=>r.name)).toContain(title);
  expect(result.file_search.planner).toBe('local');expect(result.warnings).toHaveLength(2);
  expect((await query({use_spotlight:false})).status).toBe(503);
});

it('starts Spotlight while the baseline index is pending and keeps its verified partial results',async()=>{
  const hit:SearchHit={id:'spot-1',name:'Tidal atlas.pdf',path:'/Synthetic/Tidal atlas.pdf',kind:'file',source:'Spotlight',mtime:1,status:'ready',snippet:'',label:'文件名',reasons:[]};
  let offline!: (error:Error)=>void, markStarted!: ()=>void;
  const slow=new Promise<SearchResponse>((_resolve,reject)=>{offline=reject;});
  const started=new Promise<void>(resolve=>{markStarted=resolve;});
  const result=runFileSearch({query:'A paper about tidal atlas',source:'file',use_spotlight:true,task_status:''},{
    plannerAvailable:()=>false,worker:()=>slow,
    spotlight:{available:true,search:async()=>[],detail:async()=>({chunks:[]}),action:async()=>{},
      searchWithStatus:async(_terms,_signal,intent)=>{markStarted();expect(intent?.preferDocuments).toBe(true);return {hits:[hit],state:'partial',reason:'部分目录未完成。'};}},
  },new AbortController().signal);
  await started;
  offline(Error('index offline'));
  const response=await result;
  expect(response.results.map(h=>h.id)).toEqual(['spot-1']);
  expect(response.file_search?.coverage).toEqual({spotlight:'partial',index:'unavailable'});
  expect(response.warnings).toContain('部分目录未完成。');
});

it('distinguishes an incomplete empty search from a completed empty search',async()=>{
  const empty:SearchResponse={results:[],warnings:[],duration_ms:0,used_deepseek:false,message:''};
  for(const state of ['partial','complete','unavailable'] as const){
    const response=await runFileSearch({query:'Tidal atlas',source:'file',use_spotlight:true,task_status:''},{
      plannerAvailable:()=>false,worker:async()=>empty,spotlight:{available:true,search:async()=>[],detail:async()=>({chunks:[]}),action:async()=>{},
        searchWithStatus:async()=>({hits:[],state})},
    },new AbortController().signal);
    expect(response.file_search?.coverage).toEqual({spotlight:state,index:'complete'});
    expect(response.file_search?.spotlight).toBe(state!=='unavailable');
    expect(response.message.includes('覆盖有限')).toBe(state!=='complete');
  }
});

it('delivers a usable file over HTTP while DSH is pending and ends the same request with its final response',async()=>{
  const hit:SearchHit={id:'spot-a',name:'潮汐方位.pdf',kind:'file',source:'Spotlight',path:'/Synthetic/潮汐方位.pdf',mtime:1,
    status:'ready',snippet:'',label:'文件名',reasons:['文件名命中：潮汐方位']};
  let finishPlan!:(terms:string[])=>void;
  const plan=new Promise<string[]>(resolve=>{finishPlan=resolve;});
  const worker=express();
  worker.get('/',(_req,res)=>res.send('<meta name="yuncang-token" content="synthetic">'));
  worker.post('/api/search',(_req,res)=>res.json({results:[],warnings:[],used_deepseek:false}));
  const app=express();app.use(express.json());
  app.use((_req,res,next)=>{res.locals.accessMode='local';next();});
  const detail=async()=>({name:hit.name,chunks:[]});
  app.use('/search',unifiedSearchRoutes({workerUrl:await listen(worker),planner:async()=>plan,spotlight:{
    available:true,detail,action:async()=>{},search:async()=>[hit],
    searchNames:async(_terms,_signal,onHits)=>{onHits([hit]);},
  }}));
  const base=await listen(app);
  const response=await fetch(base+'/search/query',{method:'POST',headers:{Accept:'application/x-ndjson','Content-Type':'application/json'},
    body:JSON.stringify({query:'潮汐方位',source:'file',use_spotlight:true,use_dsh:true}),signal:AbortSignal.timeout(5000)});
  try {
    expect(response.headers.get('content-type')).toMatch(/^application\/x-ndjson/);
    const reader=response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let body='';
    while(!body.includes('\n')) {const chunk=await reader.read();if(chunk.done)throw Error('Unexpected end of stream');body+=chunk.value;}
    const first=JSON.parse(body.split('\n')[0]) as FileSearchStreamEvent;
    expect(first).toMatchObject({type:'progress',snapshot:{stage:'local',results:[{id:hit.id}]}});
    const preview=await fetch(base+'/search/files/'+hit.id);
    expect(await preview.json()).toEqual(await detail());
    finishPlan(['tidal direction']);
    for(;;){const chunk=await reader.read();if(chunk.done)break;body+=chunk.value;}
    const events=body.trimEnd().split('\n').map(line=>JSON.parse(line) as FileSearchStreamEvent);
    expect(events.filter(e=>e.type==='complete')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({type:'complete',result:{results:[{id:hit.id}],file_search:{planner:'dsh'}}});
  } finally {finishPlan([]);}
});
