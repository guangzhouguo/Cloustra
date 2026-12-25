import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DeepSeekHarness, type RunResult} from '@deepseek-ai/dsh-sdk-client';
import {afterEach, expect, it, vi} from 'vitest';
import {createFileSearchPlanner} from '../src/server/file-search-planner.js';
import {runFileSearch} from '../src/server/file-search.js';

const roots:string[]=[];
afterEach(async()=>{
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));
});

function reply(finalResponse:string, events:unknown[]):RunResult {
  return {finalResponse,events,finishReason:'completed',sessionId:'fixture',notifications:[]} as RunResult;
}
const msg=(usage:unknown)=>({type:'assistant/message',data:{usage}});
async function search(useDsh=true, feedback=true){
  const root=await mkdtemp(join(tmpdir(),'file-search-usage-'));
  roots.push(root);
  const planner=createFileSearchPlanner({dataDir:root,connection:()=>({
    model:'fixture',revision:'test',apiKey:'test',baseUrl:'http://127.0.0.1:1',
  })});
  return runFileSearch({query:'关于薄壳网格锁定的资料',source:'file',task_status:'',use_dsh:useDsh,use_feedback:feedback,local_sources_only:true},{
    planner,plannerAvailable:()=>true,
    worker:async()=>{throw Error('local only');},
    spotlight:{available:true,search:async()=>[],detail:async()=>({chunks:[]}),action:async()=>{}},
  },new AbortController().signal);
}

it('attaches each provider message to its stage even if the model decision cannot be parsed',async()=>{
  const counters={inputTokens:10,cacheReadTokens:20,cacheWriteTokens:2,outputTokens:4,totalTokens:36};
  const run=vi.spyOn(DeepSeekHarness.prototype,'run')
    .mockResolvedValueOnce(reply('{"terms":["mesh locking"]}',[msg({...counters,reasoningTokens:2,internal:'private fixture'})]))
    .mockResolvedValueOnce(reply('invalid decision',[
      {type:'assistant/attempt',data:{stream:['unreported retry']}},
      msg({inputTokens:5,outputTokens:3}),msg({inputTokens:-1,outputTokens:0}),
    ]));
  const result=await search();
  expect(run).toHaveBeenCalledTimes(2);
  expect(result.file_search?.feedback?.stop).toBe('review_unavailable');
  expect(result.file_search?.usage).toEqual([
    {stage:'expand',round:1,model_ms:expect.any(Number),complete:true,messages:[counters]},
    {stage:'review',round:1,model_ms:expect.any(Number),complete:false,messages:[{inputTokens:5,outputTokens:3,cacheReadTokens:null,cacheWriteTokens:null,totalTokens:null}]},
  ]);
});

it('keeps review receipts in retrieval-round order and counts every settled message once',async()=>{
  const receipt=(n:number)=>msg({inputTokens:n,outputTokens:1,totalTokens:n+1});
  vi.spyOn(DeepSeekHarness.prototype,'run')
    .mockResolvedValueOnce(reply('{"terms":["mesh locking"]}',[receipt(8)]))
    .mockResolvedValueOnce(reply('{"action":"retry","reason":"no_matches","terms":["thin shell locking"]}',[receipt(7)]))
    .mockResolvedValueOnce(reply('{"action":"stop","reason":"exhausted","terms":[]}',[receipt(6),receipt(5)]));
  const result=await search();
  expect(result.file_search?.feedback?.stop).toBe('exhausted');
  expect(result.file_search?.usage?.map(({stage,round,complete,messages})=>
    [stage,round,complete,messages.map(message=>message.totalTokens)])).toEqual([
    ['expand',1,true,[9]], ['review',1,true,[8]], ['review',2,true,[7,6]],
  ]);
});

it('distinguishes a failed runtime with unknown spend from a local-only run without DSH',async()=>{
  const run=vi.spyOn(DeepSeekHarness.prototype,'run').mockRejectedValue(Error('failed after dispatch'));
  const [failed,local]=await Promise.all([search(true,false),search(false,false)]);
  expect(run).toHaveBeenCalledTimes(1);
  expect(failed.file_search?.usage).toEqual([{stage:'expand',round:1,model_ms:expect.any(Number),complete:false,messages:[]}]);
  expect(local.file_search?.usage).toBeUndefined();
});

it('accounts for a corrected DSH plan in the same round and dispatches only its new qualifier predicate',async()=>{
  const root=await mkdtemp(join(tmpdir(),'file-review-usage-'));
  roots.push(root);
  const planner=createFileSearchPlanner({dataDir:root,connection:()=>({model:'fixture',revision:'test',apiKey:'test',baseUrl:'http://127.0.0.1:1'})});
  const plans=[
    {terms:['α′修正的弦宇宙学','alpha-prime corrected string cosmology','α′-corrected string cosmology','string cosmology','alpha prime','弦宇宙学']},
    {action:'retry',reason:'weak_matches',terms:['string cosmology']},
    {action:'retry',reason:'weak_matches',terms:['α′ corrections']},
  ];
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  for(const [i,plan] of plans.entries()) run.mockResolvedValueOnce(reply(JSON.stringify(plan),[msg({inputTokens:10,outputTokens:i+1,totalTokens:11+i})]));
  const paper={kind:'file' as const,id:'fixture-pdf',name:'String Cosmology.pdf',path:'/fixture/subject.pdf',
    mtime:1,source:'Spotlight',label:'',status:'ready',snippet:'',reasons:[]};
  const search=vi.fn(async(_terms:string[])=>[paper]);
  const result=await runFileSearch({query:'alpha prime修正的弦宇宙学、',source:'file',task_status:'',use_dsh:true,use_feedback:true,local_sources_only:true},{
    planner,plannerAvailable:()=>true,worker:async()=>{throw Error('local only');},
    spotlight:{available:true,search,detail:async()=>({chunks:[]}),action:async()=>{},
      verifyQualifier:async()=>({status:'unconfirmed',evidence:'fixture private receipt',checkedFrom:1,checkedThrough:3})},
  },new AbortController().signal);
  expect(result.file_search?.feedback?.stop).toBe('no_gain');
  expect(search.mock.calls.map(([terms])=>terms).slice(1)).toEqual([['α′ corrections']]);
  expect(result.file_search?.usage?.map(c=>[c.stage,c.round,c.complete,c.messages[0]?.totalTokens])).toEqual([
    ['expand',1,true,11],['review',1,true,12],['review',1,true,13],
  ]);
});

it.each([
  {proof:'unconfirmed',repair:false,verdicts:['exhausted'],stop:'exhausted'},
  {proof:'unconfirmed',repair:true,verdicts:['exhausted'],stop:'exhausted'},
  {proof:'matched',repair:false,verdicts:['specific_match'],stop:'satisfied'},
  {proof:'matched',repair:false,verdicts:['exhausted','specific_match'],stop:'satisfied'},
  {proof:'matched',repair:false,verdicts:['exhausted','exhausted'],stop:'review_unavailable'},
] as const)('meters and distinguishes model decisions for $proof, $verdicts, expansion repair=$repair',async({proof,repair,verdicts,stop})=>{
  const root=await mkdtemp(join(tmpdir(),'file-leader-usage-'));
  roots.push(root);
  const planner=createFileSearchPlanner({dataDir:root,connection:()=>({model:'fixture',revision:'test',apiKey:'test',baseUrl:'http://127.0.0.1:1'})});
  const plans=[
    {terms:['α′修正的弦宇宙学','alpha-prime corrected string cosmology','α′-corrected string cosmology','string cosmology','alpha prime','弦宇宙学']},
    {action:'verify_leader',reason:'weak_matches',terms:['α′ corrections']},
    ...verdicts.map(reason=>({action:'stop',reason,terms:[]})),
  ];
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  if(repair) run.mockResolvedValueOnce(reply('{"readings":[{"zh":false}]}',[msg({inputTokens:10,outputTokens:8,totalTokens:18})]));
  for(const [i,plan] of plans.entries()) run.mockResolvedValueOnce(reply(JSON.stringify(plan),[msg({inputTokens:10,outputTokens:i+1,totalTokens:11+i})]));
  const paper={kind:'file' as const,id:'fixture-leader',name:'Note on string cosmology.pdf',path:'/fixture/leader.pdf',
    mtime:1,source:'Spotlight',label:'',status:'ready',snippet:'',reasons:[]};
  const search=vi.fn(async()=>[paper]);
  const read=vi.fn(async()=>({status:proof,evidence:'Private receipt',checkedFrom:1,checkedThrough:3,textCoverage:'bounded_text' as const,
    ...(proof==='matched' && {page:3,phrase:'α′ corrections',snippet:'Private fixture text'})}));
  const query='alpha prime修正的弦宇宙学、';
  const result=await runFileSearch({query,source:'file',task_status:'',use_dsh:true,use_feedback:true,local_sources_only:true},{
    planner,plannerAvailable:()=>true,worker:async()=>{throw Error('local only');},
    spotlight:{available:true,search,detail:async()=>({chunks:[]}),action:async()=>{},verifyLeaderQualifier:read},
  },new AbortController().signal);
  expect(search).toHaveBeenCalledOnce();
  expect(result.file_search?.planner).toBe('dsh');
  expect(result.file_search?.usage?.flatMap(c=>c.expansion_issue?[c.expansion_issue]:[])).toEqual(repair?['invalid_schema']:[]);
  expect(read).toHaveBeenCalledExactlyOnceWith(paper.id,query,1,expect.any(AbortSignal),1,'α′ corrections');
  expect(result.file_search?.feedback?.stop).toBe(stop);
  expect(result.message.includes('DSH 已按明确匹配停止搜索')).toBe(stop==='satisfied');
  expect(result.file_search?.feedback?.rounds).toHaveLength(1);
  expect(result.results[0]?.qualifier_verification?.status).toBe(proof);
  const assessments=result.file_search?.usage?.filter(call=>call.purpose==='assess_leader_result')??[];
  if(proof==='matched'){
    expect(assessments.map(call=>call.model_verdict)).toEqual(verdicts.map(reason=>({action:'stop',reason})));
    expect(assessments.map(call=>call.review_issue)).toEqual(verdicts.map(reason=>reason==='exhausted'?'conflicting_match_verdict':undefined));
    if(stop==='satisfied') expect(result.file_search?.feedback?.rounds[0]).toMatchObject({action:'stop',decision:'specific_match'});
    expect(JSON.stringify(assessments)).not.toContain('Private');
  }
  expect(assessments.every(call=>Number.isSafeInteger(call.model_ms) && call.model_ms!>=0)).toBe(true);
  expect(result.file_search?.usage?.map(c=>[c.purpose??c.stage,c.round,c.messages[0]?.totalTokens])).toEqual([
    ...(repair?[['expand',1,18]]:[]),['expand',1,11],['select_leader_probe',1,12],...verdicts.map((_,i)=>['assess_leader_result',1,13+i]),
  ]);
});

it.each([
  {documents:false,repair:false},{documents:true,repair:false},{documents:true,repair:true},
])('meters widening and document permission, capability=$documents repair=$repair',async({documents,repair})=>{
  const root=await mkdtemp(join(tmpdir(),'file-image-usage-'));
  roots.push(root);
  const planner=createFileSearchPlanner({dataDir:root,connection:()=>({model:'fixture',revision:'test',apiKey:'test',baseUrl:'http://127.0.0.1:1'})});
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  const decisions=[
    {type:'image',person:'林岚'},
    {action:'retry',reason:'weak_matches',terms:['手写签名']},
    ...(repair?['malformed review']:[]),
    ...(documents?[{action:'inspect_documents',reason:'weak_matches',terms:[]}]:[]),
    {action:'stop',reason:'exhausted',terms:[]},
  ];
  for(const [i,decision] of decisions.entries()){
    run.mockResolvedValueOnce(reply(typeof decision==='string'?decision:JSON.stringify(decision),[msg({inputTokens:10,outputTokens:i+1,totalTokens:11+i})]));
  }
  const hit=(name:string)=>({kind:'file' as const,id:name,name,path:'/fixture/'+name,mtime:1,source:'Spotlight',label:'',status:'ready',snippet:'',reasons:[]});
  const lookups:string[][]=[];
  const result=await runFileSearch({query:'帮我查一张林岚的电子签名',source:'file',task_status:'',use_dsh:true,use_feedback:true,local_sources_only:true},{
    planner,plannerAvailable:()=>true,worker:async()=>{throw Error('local only');},
    spotlight:{available:true,search:async()=>{throw Error('typed retrieval required');},detail:async()=>({chunks:[]}),action:async()=>{},
      ...(documents && {searchEmbeddedSignatures:async()=>{
        expect(run).toHaveBeenCalledTimes(repair?4:3);
        return {state:'complete' as const,hits:[],diagnostics:{roots:{configured:1,accepted:1,rejected:0,missing:0,metadataUnavailable:0},
          documentsFound:1,inspected:1,matched:0,unconfirmed:0,limited:0,unsupported:0,rejected:0,errors:0,capped:false,timedOut:false}};
      }}),
      searchWithStatus:async(terms,_signal,intent)=>{
        expect(run).toHaveBeenCalledTimes(lookups.length+1);
        lookups.push([...terms]);
        return {state:'complete',hits:[hit('林岚.pdf'),hit(intent?.imageSearch?.phase==='person'?'林岚.png':'手写签名.png')]};
      }},
  },new AbortController().signal);
  expect(lookups).toEqual([['林岚'],['手写签名']]);
  expect(result.file_search?.image_intent).toEqual({type:'image',person:'林岚'});
  expect(result.file_search?.usage?.map(c=>[c.purpose,c.round,c.messages[0]?.totalTokens])).toEqual([
    ['plan_signature_image',1,11],['assess_signature_images',1,12],['assess_signature_images',2,13],
    ...(repair?[['assess_signature_images',2,14]]:[]),
    ...(documents?[['assess_embedded_signatures',3,repair?15:14]]:[]),
  ]);
  expect(result.file_search?.feedback?.rounds.map(r=>[r.action,r.decision,r.image_search?.paired])).toEqual([
    ['retry','weak_matches',0],
    ...(documents?[['inspect_documents','weak_matches',0],['stop','exhausted',undefined]]:[['stop','exhausted',0]]),
  ]);
  if(repair){
    expect(result.file_search?.usage?.filter(c=>c.round===2).map(c=>[c.image_verdict_issue,c.model_verdict?.action])).toEqual([
      ['invalid_json',undefined],[undefined,'inspect_documents'],
    ]);
  }
  expect(result.results.map(f=>f.name)).toEqual(['林岚.png','手写签名.png']);
});

it('records the DSH confirmation verdict for a probable signature named only by title',async()=>{
  const root=await mkdtemp(join(tmpdir(),'file-titled-image-'));
  roots.push(root);
  const planner=createFileSearchPlanner({dataDir:root,connection:()=>({model:'fixture',revision:'test',apiKey:'test',baseUrl:'http://127.0.0.1:1'})});
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  run.mockResolvedValueOnce(reply('{"type":"image","person":"林岚"}',[msg({inputTokens:9,outputTokens:5,totalTokens:14})]));
  run.mockResolvedValueOnce(reply('{"action":"stop","reason":"candidate_confirmation","terms":[]}',[msg({inputTokens:12,outputTokens:8,totalTokens:20})]));
  const candidate={kind:'file' as const,id:'title-only',name:'林老师.jpg',path:'/private/fixture/林老师.jpg',mtime:1,
    source:'Spotlight',label:'',status:'ready',snippet:'',reasons:[],signature_image:{alias:true,appearance:'ink_like' as const}};
  const result=await runFileSearch({query:'帮我查一张林岚的电子签名',source:'file',task_status:'',use_dsh:true,use_feedback:true,local_sources_only:true},{
    planner,plannerAvailable:()=>true,worker:async()=>{throw Error('local only');},
    spotlight:{available:true,search:async()=>[],detail:async()=>({chunks:[]}),action:async()=>{},
      searchWithStatus:async()=>({state:'complete',hits:[candidate]})},
  },new AbortController().signal);
  expect(result.file_search?.feedback?.stop).toBe('candidate_confirmation');
  expect(result.results.map(c=>c.id)).toEqual(['title-only']);
  expect(result.file_search?.usage?.map(c=>[c.purpose,c.round,c.messages[0].totalTokens,c.model_verdict?.reason])).toEqual([
    ['plan_signature_image',1,14,undefined],['assess_signature_images',1,20,'candidate_confirmation'],
  ]);
  expect(run).toHaveBeenCalledTimes(2);
  expect(String(run.mock.calls.at(-1)?.[0])).not.toContain('林老师.jpg');
});
