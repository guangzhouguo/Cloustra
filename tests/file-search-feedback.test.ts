import {expect,it,vi} from 'vitest';
import {runFileSearch, type FileSearchRequest} from '../src/server/file-search';
import type {FileSearchPlanner} from '../src/server/file-search-planner';
import type {EmbeddedSearchDiagnostics, ImageSearchDiagnostics, FileSearchDecision, FileSearchReviewInput, FileSearchSnapshot, SearchHit, SearchResponse} from '../src/shared/unified-search';

const request:FileSearchRequest={query:'一篇关于潮汐共振的论文，好像来自某大学。',source:'file',task_status:'',use_dsh:true,use_spotlight:true,use_feedback:true};
const empty:SearchResponse={results:[],warnings:[],message:'',used_deepseek:false,duration_ms:1};
function file(id:string,name:string,reasons:string[]=[]):SearchHit {
  return {id,name,path:'/private/fixture/'+name,kind:'file',source:'Spotlight',mtime:1,status:'ready',snippet:'',label:'',reasons};
}
const broad=file('spot-1','Private Handbook of Tides.pdf',['Spotlight 正文索引命中：tidal','Spotlight 正文索引命中：resonance']);
const target=file('spot-2','Orbital libration in coastal basins.pdf');
const retry=(...terms:string[]):FileSearchDecision=>({action:'retry',reason:'weak_matches',terms});
const satisfied:FileSearchDecision={action:'stop',reason:'specific_match',terms:[]};

function deferred<T>() {
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {resolve,promise};
}

it('streams openable names while translation and the index are pending, then enriches them before the feedback-free result',async()=>{
  const planning=deferred<string[]>(), indexing=deferred<SearchResponse>(), enteredNative=deferred<void>(), doneNative=deferred<void>();
  const f=fixture(async()=>satisfied,()=>[]);
  const early=file('spot-local','潮汐共振笔记.pdf'), paper=file('spot-paper','Tidal resonance.pdf');
  const verified={...paper,snippet:'Tidal resonance in coastal basins',label:'PDF 正文片段',reasons:['PDF 第 1 页正文短语：tidal resonance']};
  let local!:(hits:SearchHit[])=>void, partial!:(hits:SearchHit[])=>void, localSignal!:AbortSignal;
  const planner=vi.fn(()=>planning.promise),worker=vi.fn(()=>indexing.promise);
  const snapshots:FileSearchSnapshot[]=[];
  const pending=runFileSearch({...request,use_feedback:false},{...f.sources,planner,worker,spotlight:{
    ...f.sources.spotlight,
    searchNames:async(_terms,stop,onHits)=>{local=onHits;localSignal=stop;await new Promise<void>(()=>{});},
    searchWithStatus:async(_terms,_stop,intent)=>{
      partial=intent!.onHits!;enteredNative.resolve();
      await doneNative.promise;
      return {state:'complete',hits:[verified]};
    },
  }},new AbortController().signal,s=>snapshots.push(s));
  expect(planner).toHaveBeenCalledOnce();expect(worker).toHaveBeenCalledOnce();
  local([early]);local([early]);
  expect(snapshots.map(s=>[s.stage,s.round,s.results[0]?.id])).toEqual([['local',1,early.id]]);
  planning.resolve(['tidal resonance']);await enteredNative.promise;
  partial([]);expect(snapshots).toHaveLength(1);
  partial([paper]);
  expect(snapshots.at(-1)?.results.map(h=>h.id)).toEqual(expect.arrayContaining([early.id,paper.id]));
  expect(localSignal.aborted).toBe(true);
  const count=snapshots.length;
  local([target]);partial([paper]);
  expect(snapshots).toHaveLength(count);
  partial([verified]);expect(snapshots.at(-1)?.results.find(h=>h.id===paper.id)?.snippet).toBe(verified.snippet);
  doneNative.resolve();indexing.resolve(empty);
  const result=await pending;
  expect(snapshots.at(-1)).toMatchObject({stage:'round',round:1,results:result.results});
  expect(result.results.map(h=>h.id)).toEqual([paper.id]);
  const complete=snapshots.length;
  partial([target]);local([target]);
  expect(snapshots).toHaveLength(complete);
});

it('keeps a provisional second round separate from the ranking the reviewer ultimately adopts',async()=>{
  const prior=file('spot-prior','Tidal resonance handbook.pdf');
  const decision=deferred<FileSearchDecision>(), inReview=deferred<void>();
  const f=fixture(async input=>{
    if(input.round===1) return retry('orbital libration');
    inReview.resolve();return decision.promise;
  },terms=>terms.includes('orbital libration')?[target]:[prior]);
  const snapshots:FileSearchSnapshot[]=[];
  const pending=runFileSearch(request,f.sources,new AbortController().signal,s=>snapshots.push(s));
  await inReview.promise;
  expect(snapshots.map(s=>[s.stage,s.round,s.results[0].id])).toEqual([['round',1,prior.id],['round',2,target.id]]);
  decision.resolve({...satisfied,ranking:'previous'});
  const result=await pending;
  expect(result.results[0].id).toBe(prior.id);
  expect(result.file_search?.feedback?.retained_round).toBe(1);
});

it('withdraws a rechecked path instead of resurrecting its earlier version in the retry preview',async()=>{
  const earlier=file('spot-earlier','Tidal resonance notes.pdf'), updated={...earlier,id:'spot-replaced',mtime:2};
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,()=>[]);
  const snapshots:FileSearchSnapshot[]=[];
  await runFileSearch(request,{...f.sources,spotlight:{...f.sources.spotlight,searchWithStatus:async(terms,_signal,intent)=>{
    if(!terms.includes('orbital libration')) return {state:'complete',hits:[earlier]};
    intent!.onHits!([updated]);
    intent!.onHits!([]);
    return {state:'complete',hits:[target]};
  }}},new AbortController().signal,s=>snapshots.push(s));
  expect(snapshots.filter(s=>s.stage==='searching').map(s=>s.results.map(h=>h.id))).toEqual([[updated.id],[]]);
});

it('drops late local callbacks on cancellation and tolerates a failed name lookup',async()=>{
  const f=fixture(async()=>satisfied,()=>[broad]);
  const planning=deferred<string[]>(),cancel=new AbortController(),snapshots=vi.fn();
  let emit!:(hits:SearchHit[])=>void, localSignal!:AbortSignal;
  const early=file('spot-local','潮汐共振笔记.pdf');
  const spotlight={...f.sources.spotlight,searchNames:async(_terms:string[],stop:AbortSignal,onHits:typeof emit)=>{
    emit=onHits;localSignal=stop;throw Error('local names unavailable');
  }};
  const pending=runFileSearch(request,{...f.sources,planner:()=>planning.promise,spotlight},cancel.signal,snapshots);
  cancel.abort();expect(localSignal.aborted).toBe(true);
  emit([early]);planning.resolve(['tidal resonance']);
  await expect(pending).rejects.toThrow();expect(snapshots).not.toHaveBeenCalled();
  const result=await runFileSearch(request,{...f.sources,spotlight},new AbortController().signal,snapshots);
  expect(result.results[0].id).toBe(broad.id);
});

function fixture(review:(input:FileSearchReviewInput,signal?:AbortSignal)=>Promise<FileSearchDecision>,search:(terms:string[])=>SearchHit[]) {
  const reviewer=vi.fn(async(input:FileSearchReviewInput,signal?:AbortSignal)=>{
    const decision=await review(input,signal);
    return input.comparison?{ranking:'current' as const,...decision}:decision;
  });
  const planner:FileSearchPlanner=Object.assign(vi.fn(async()=>['tidal resonance']),{review:reviewer});
  const native=vi.fn(async(terms:string[])=>({hits:search(terms),state:'complete' as const}));
  const worker=vi.fn(async()=>empty);
  const sources={planner,plannerAvailable:()=>true,worker,spotlight:{available:true,search:async()=>[],searchWithStatus:native,detail:async()=>({chunks:[]}),action:async()=>{}}};
  return {reviewer,planner,native,worker,sources,run:(patch:Partial<FileSearchRequest>={},signal=new AbortController().signal)=>runFileSearch({...request,...patch},sources,signal)};
}

it('reviews anonymous evidence, changes the searches used by both backends, preserves round one and promotes a newly supported paper',async()=>{
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,terms=>terms.includes('orbital libration')?[target]:[broad]);
  const result=await f.run();
  expect(result.results.map(hit=>hit.id)).toEqual([target.id,broad.id]);
  expect(f.reviewer).toHaveBeenCalledTimes(2);
  const input=f.reviewer.mock.calls[0][0];
  expect(input).toMatchObject({round:1,query:request.query,evidence:{total:1,clues:expect.arrayContaining([{term:'tidal resonance',titlePhrase:0,snippetPhrase:0,indexOnly:1}])}});
  expect(JSON.stringify(f.reviewer.mock.calls)).not.toMatch(/private\/fixture|Private Handbook|Orbital libration in coastal basins|spot-[12]/);
  expect(f.native.mock.calls[1][0]).toEqual(['orbital libration']);
  expect(f.native).toHaveBeenNthCalledWith(1,expect.any(Array),expect.any(AbortSignal),{preferDocuments:true,verifyPhrases:true});
  expect(f.worker).toHaveBeenCalledWith('orbital libration','file','',expect.any(AbortSignal));
  const feedback=result.file_search?.feedback;
  expect(feedback).toMatchObject({stop:'satisfied',rounds:[{round:1,candidates:1,names:[broad.name],decision:'weak_matches'},{round:2,candidates:2,names:[target.name,broad.name],decision:'specific_match'}]});
  expect(feedback?.rounds.map(round=>round.evidence)).toEqual(f.reviewer.mock.calls.map(([input])=>input.evidence));
  expect(JSON.stringify(feedback?.rounds.map(round=>round.evidence))).not.toContain(broad.name);
});

it.each(['previous','current'] as const)('applies the DSH %s ranking independently from its stop decision',async ranking=>{
  const prior=file('old','Tidal resonance handbook.pdf');
  const f=fixture(async input=>input.round===1?retry('orbital libration'):{...satisfied,ranking},
    terms=>terms.includes('orbital libration')?[target]:[prior]);
  const result=await f.run();
  const second=f.reviewer.mock.calls[1][0];
  const clue=second.evidence.clues.findIndex(item=>item.term==='orbital libration');
  expect(second.comparison?.previousRound).toBe(1);
  expect(second.evidence.top?.[0].title).toContain(clue);
  expect(second.evidence.top?.[0].core).toEqual([]);
  expect(second.comparison?.previousTop[0].core?.length).toBeGreaterThan(0);
  expect(second.comparison?.previousTop[0].title).not.toContain(clue);
  expect(second.comparison?.previousTop[1].title).toContain(clue);
  expect(result.results.map(hit=>hit.id)).toEqual(ranking==='previous'?[prior.id,target.id]:[target.id,prior.id]);
  const feedback=result.file_search!.feedback!;
  expect(feedback.rounds[1]).toMatchObject({ranking,action:'stop',decision:'specific_match',comparison:second.comparison,evidence:second.evidence});
  expect(feedback.retained_round).toBe(ranking==='previous'?1:undefined);
  expect(JSON.stringify(f.reviewer.mock.calls)).not.toMatch(/fixture\/|Tidal resonance handbook|Orbital libration in coastal basins|spot-[12]/);
});

it('dispatches a common research subject in the first pass when both English suggestions retain the qualifier',async()=>{
  const subject='lattice dynamics';
  const qualified=['β′修正的晶格动力学', "beta' corrections in lattice dynamics", '晶格动力学', 'beta prime',
    'beta-prime corrected lattice dynamics'];
  const note=file('subject','Note on lattice dynamics.pdf'), other=file('generic','Dynamics.pdf');
  const f=fixture(async()=>satisfied,terms=>terms.includes(subject)?[note,other]:[other]);
  const planner=Object.assign(async()=>qualified,{review:f.reviewer});
  const result=await runFileSearch({...request,query:'beta prime修正的晶格动力学、',local_sources_only:true},
    {...f.sources,planner},new AbortController().signal);
  expect(f.native.mock.calls[0][0].slice(0,3)).toContain(subject);
  expect(f.native).toHaveBeenCalledWith(expect.any(Array),expect.any(AbortSignal),expect.objectContaining({topicTerms:expect.arrayContaining([subject])}));
  expect(result.results[0].id).toBe(note.id);
  const {evidence}=f.reviewer.mock.calls[0][0];
  expect(evidence.top?.[0].core).toContain(evidence.clues.findIndex(clue=>clue.term===subject));
});

it.each(['previous','current'] as const)('bases a third-pass %s choice on the ranking DSH actually adopted and caps retrievals at three',async ranking=>{
  const prior=file('old','Tidal resonance handbook.pdf'), last=file('last','Coastal oscillations.pdf');
  const f=fixture(async input=>{
    if(input.round===1) return retry('orbital libration');
    if(input.round===2) return {...retry('coastal oscillations'),ranking:'previous'};
    return {...retry('another interpretation'),ranking};
  },terms=>terms.includes('coastal oscillations')?[last]:terms.includes('orbital libration')?[target]:[prior]);
  const result=await f.run();
  expect(f.native).toHaveBeenCalledTimes(3);
  expect(f.reviewer).toHaveBeenCalledTimes(3);
  const third=f.reviewer.mock.calls[2][0], orbital=third.evidence.clues.findIndex(item=>item.term==='orbital libration');
  expect(third.comparison?.previousRound).toBe(1);
  expect(third.comparison?.previousTop[0].reference).toBe(true);
  expect(third.comparison?.previousTop[1].title).toContain(orbital);
  const feedback=result.file_search!.feedback!;
  expect(feedback.stop).toBe('limit');
  expect(feedback.rounds[1]).toMatchObject({ranking:'previous',retained:false,action:'retry'});
  expect(feedback.rounds[2]).toMatchObject({ranking,action:'retry',comparison:third.comparison,evidence:third.evidence});
  expect(feedback.retained_round).toBe(ranking==='previous'?1:undefined);
  expect(result.results.map(hit=>hit.name)).toEqual(ranking==='previous'?[prior.name,target.name,last.name]:feedback.rounds[2].names);
});

it.each(['missing','failed','timeout'] as const)('uses local title protection on a %s ranking decision without recording a model verdict',async failure=>{
  const deadline=new AbortController();
  if(failure==='timeout') vi.spyOn(AbortSignal,'timeout').mockReturnValue(deadline.signal);
  try{
    const prior=file('old','Tidal resonance handbook.pdf');
    const f=fixture(async()=>satisfied,terms=>terms.includes('orbital libration')?[target]:[prior]);
    f.reviewer.mockImplementationOnce(async()=>retry('orbital libration')).mockImplementationOnce(async input=>{
      expect(input.comparison?.previousRound).toBe(1);
      if(failure==='missing') return satisfied;
      if(failure==='timeout') deadline.abort();
      throw Error('synthetic unavailable');
    });
    const result=await f.run(), feedback=result.file_search!.feedback!;
    expect(feedback.stop).toBe(failure==='timeout'?'budget':'review_unavailable');
    expect(feedback.retained_round).toBe(1);
    expect(result.results.map(hit=>hit.id)).toEqual([prior.id,target.id]);
    expect(feedback.rounds[1]).toMatchObject({retained:false,progress:{strongerTitle:true}});
    for(const field of ['ranking','action','decision','comparison','evidence']) expect(feedback.rounds[1]).not.toHaveProperty(field);
  }finally{vi.restoreAllMocks();}
});

it('keeps the current order on a failed comparison when no previous subject title needs protecting',async()=>{
  const f=fixture(async()=>satisfied,terms=>terms.includes('orbital libration')?[target]:[broad]);
  f.reviewer.mockImplementationOnce(async()=>retry('orbital libration')).mockRejectedValueOnce(Error('synthetic failure'));
  const result=await f.run(), feedback=result.file_search!.feedback!;
  expect(result.results.map(hit=>hit.id)).toEqual([target.id,broad.id]);
  expect(feedback.stop).toBe('review_unavailable');
  expect(feedback.retained_round).toBeUndefined();
  expect(feedback.rounds[1].ranking).toBeUndefined();
});

it('accepts a stop without ranking when new metadata strengthens the sole candidate in place',async()=>{
  const old=file('scan','781.pdf',['Spotlight 正文索引命中：tidal','Spotlight 正文索引命中：resonance']);
  const enriched={...old,reasons:[...old.reasons,'标题：Tidal resonance']};
  const f=fixture(async()=>satisfied,terms=>terms.includes('orbital libration')?[enriched]:[old]);
  f.reviewer.mockImplementationOnce(async()=>retry('orbital libration')).mockImplementationOnce(async input=>{
    expect(input.progress?.strongerTitle).toBe(true);
    expect(input.comparison).toBeUndefined();
    return satisfied;
  });
  const result=await f.run();
  expect(result.file_search!.feedback).toMatchObject({stop:'satisfied',rounds:[{action:'retry'},{action:'stop'}]});
  expect(result.file_search!.feedback!.rounds[1].ranking).toBeUndefined();
});

it('preserves every new ranked file at the result cap and excludes a superseded version from the previous option',async()=>{
  const previous=Array.from({length:12},(_,i)=>file('sample-'+i,'Tidal sample '+i+'.pdf'));
  const added=Array.from({length:4},(_,i)=>file('fresh-'+i,'Orbital libration observation '+i+'.pdf'));
  added[0]={...added[0],path:previous[0].path,mtime:2};
  const f=fixture(async input=>input.round===1?retry('orbital libration'):{...satisfied,ranking:'previous'},
    terms=>terms.includes('orbital libration')?added:previous);
  const result=await f.run(), ids=result.results.map(hit=>hit.id);
  expect(result.file_search!.feedback!.rounds[0].candidates).toBe(12);
  expect(result.file_search!.feedback!.retained_round).toBe(1);
  expect(ids).toHaveLength(12);
  expect(ids).toEqual(expect.arrayContaining(added.map(hit=>hit.id)));
  expect(ids).not.toContain(previous[0].id);
  expect(ids[0]).toBe(previous[1].id);
});

it.each([0,2,4])('reserves places for surviving previous leaders when twelve new results displace them (%i superseded)',async replaced=>{
  const previous=Array.from({length:12},(_,i)=>file('sample-'+i,'Tidal sample '+i+'.pdf'));
  const added=Array.from({length:12},(_,i)=>file('fresh-'+i,'Orbital libration observation '+i+'.pdf'));
  for(let i=0;i<replaced;i++) added[i]={...added[i],path:previous[i].path,mtime:2};
  const f=fixture(async input=>input.round===1?retry('orbital libration'):input.comparison?{...satisfied,ranking:'previous'}:satisfied,
    terms=>terms.includes('orbital libration')?added:previous);
  const result=await f.run(), feedback=result.file_search!.feedback!;
  const current=feedback.rounds[1].names!;
  expect(new Set(current)).toEqual(new Set(added.map(hit=>hit.name)));
  const head=feedback.rounds[0].names!.slice(0,4).filter(name=>!previous.slice(0,replaced).some(hit=>hit.name===name));
  expect(head).toHaveLength(4-replaced);
  expect(result.results.map(hit=>hit.name)).toEqual([...head,...current.slice(0,12-head.length)]);
  expect(feedback.retained_round).toBe(head.length?1:undefined);
  expect(!!f.reviewer.mock.calls[1][0].comparison).toBe(head.length>0);
});

it('keeps the original one-pass behavior when feedback, DSH or the reviewer is absent',async()=>{
  const f=fixture(async()=>satisfied,()=>[broad]);
  for(const patch of [{use_feedback:undefined},{use_feedback:false},{use_dsh:false}]){
    expect((await f.run(patch)).file_search?.feedback).toBeUndefined();
  }
  expect(f.reviewer).not.toHaveBeenCalled();
  expect(f.native).toHaveBeenCalledTimes(3);
  expect(f.native).toHaveBeenCalledWith(expect.any(Array),expect.any(AbortSignal),{preferDocuments:true});
  const noReview=await runFileSearch(request,{...f.sources,planner:async()=>['tidal resonance']},new AbortController().signal);
  expect(noReview.results[0].id).toBe(broad.id);
  expect(noReview.file_search?.feedback?.stop).toBe('review_unavailable');
});

it('stops on previously attempted clues, or when a fresh search adds no evidence',async()=>{
  const repeated=fixture(async()=>retry('Ｔｉｄａｌ　Ｒｅｓｏｎａｎｃｅ'),()=>[broad]);
  expect((await repeated.run()).file_search?.feedback?.stop).toBe('no_new_terms');
  expect(repeated.native).toHaveBeenCalledTimes(1);
  const noGain=fixture(async()=>retry('orbital libration'),terms=>terms.includes('orbital libration')?[]:[broad]);
  const result=await noGain.run();
  expect(result.file_search?.feedback).toMatchObject({stop:'no_gain',rounds:[{candidates:1},{candidates:1}]});
  expect(result.results[0].id).toBe(broad.id);
  expect(noGain.reviewer).toHaveBeenCalledTimes(1);
});

it('bounds repeated successful expansions at three searches and stops immediately when the reviewer is satisfied',async()=>{
  const f=fixture(async input=>input.round===1?retry('orbital libration'):retry('coastal oscillations'),terms=>
    terms.includes('coastal oscillations')?[file('spot-3','Coastal oscillations.pdf')]:terms.includes('orbital libration')?[target]:[broad]);
  expect((await f.run()).file_search?.feedback?.stop).toBe('limit');
  expect(f.native).toHaveBeenCalledTimes(3);expect(f.reviewer).toHaveBeenCalledTimes(3);
  const good=fixture(async()=>satisfied,()=>[broad]);
  expect((await good.run()).file_search?.feedback?.stop).toBe('satisfied');
  expect(good.native).toHaveBeenCalledTimes(1);
});

it('preserves verified results on review failure or budget expiry and propagates caller cancellation',async()=>{
  const offline=fixture(async()=>{throw Error('provider offline');},()=>[broad]);
  const kept=await offline.run();
  expect(kept.results[0].id).toBe(broad.id);expect(kept.file_search?.feedback?.stop).toBe('review_unavailable');
  expect(kept.file_search?.feedback?.rounds[0].evidence).toBeUndefined();
  const blocked=()=>{let start!:()=>void;const begun=new Promise<void>(resolve=>{start=resolve;});
    return {begun,f:fixture(async(_input,signal)=>{start();return new Promise((_resolve,reject)=>signal!.addEventListener('abort',()=>reject(signal!.reason),{once:true}));},()=>[broad])};};
  const a=blocked(),cancel=new AbortController(),pending=a.f.run({},cancel.signal);
  await a.begun;cancel.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});
  const deadline=new AbortController(),spy=vi.spyOn(AbortSignal,'timeout').mockReturnValue(deadline.signal);
  try{
    const b=blocked(),waiting=b.f.run();await b.begun;deadline.abort();
    expect((await waiting).file_search?.feedback?.stop).toBe('budget');
    expect(b.f.native).toHaveBeenCalledTimes(1);
  }finally{spy.mockRestore();}
});

it('retries the independent index with the new clue after a transient outage and reports coverage for each pass',async()=>{
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,()=>[broad]);
  f.worker.mockRejectedValueOnce(Error('index restarting')).mockResolvedValue({...empty,results:[target]});
  const result=await f.run();
  expect(result.results[0].id).toBe(target.id);
  expect(result.file_search?.feedback?.rounds.map(round=>round.coverage.index)).toEqual(['unavailable','complete']);
  expect(result.file_search?.coverage?.index).toBe('partial');
});

it('drops superseded local evidence when a provider reports a changed file at the same path',async()=>{
  const replaced={...target,path:broad.path,mtime:2};
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,terms=>terms.includes('orbital libration')?[replaced]:[broad]);
  const result=await f.run();
  expect(result.results.map(hit=>hit.id)).toEqual([target.id]);
  expect(result.results[0].reasons).not.toContain('Spotlight 正文索引命中：resonance');
  expect(result.file_search?.feedback?.rounds[0].names).toEqual([broad.name]);
});

it('keeps each verified phrase on the same file available to the next review even though the result shows one excerpt',async()=>{
  const hit=file('spot-fixed','123.45.pdf');
  const earlier={...hit,label:'PDF 正文片段',snippet:'Tidal resonance in this sample.'};
  const later={...hit,label:'PDF 正文片段',snippet:'Orbital libration in this sample.'};
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,terms=>terms.includes('orbital libration')?[later]:[earlier]);
  const result=await f.run();
  expect(result.file_search?.feedback?.stop).toBe('satisfied');
  const evidence=f.reviewer.mock.calls[1][0].evidence;
  const indices=['tidal resonance','orbital libration'].map(term=>evidence.clues.findIndex(c=>c.term===term && c.snippetPhrase===1));
  expect(Math.min(...indices)).toBeGreaterThanOrEqual(0);
  expect(evidence.top?.[0].snippet).toEqual(expect.arrayContaining(indices));
  expect(JSON.stringify(evidence)).not.toContain('in this sample');
});

it('gives DSH the original topic and anonymous title evidence, while keeping a weak retry only in the history',async()=>{
  const main=file('spot-subject','Tidal resonances.pdf');
  const extra=file('spot-related','11480.pdf',['Spotlight 正文索引命中：orbital','Spotlight 正文索引命中：libration']);
  const f=fixture(async()=>retry('orbital libration'),terms=>terms.includes('orbital libration')?[extra]:[main]);
  const result=await f.run();
  const review=f.reviewer.mock.calls[0][0];
  const clue=review.evidence.clues.findIndex(c=>c.term==='tidal resonance');
  expect(review.primary).toContain('tidal resonance');
  expect(review.evidence.top?.[0].core).toContain(clue);
  expect(JSON.stringify(review)).not.toContain(main.name);
  expect(result.file_search?.feedback).toMatchObject({stop:'no_gain',rounds:[{names:[main.name]},{candidates:2}]});
  expect(result.file_search?.feedback?.retained_round).toBeUndefined();
  expect(result.results.map(hit=>hit.id)).toEqual([main.id,extra.id]);
});

it('does not award new evidence for an old excerpt discovered again by a new search phrase',async()=>{
  const known={...target,snippet:'Tidal resonance and orbital libration.',label:'正文'};
  const f=fixture(async()=>retry('orbital libration'),()=>[known]);
  const result=await f.run();
  expect(result.file_search?.feedback).toMatchObject({stop:'no_gain'});
  expect(result.file_search?.feedback?.retained_round).toBeUndefined();
  expect(f.reviewer).toHaveBeenCalledTimes(1);
});

it('stops after two passes when the same four grounded titles lead and only the tail gains a new phrase',async()=>{
  const leaders=['Tidal resonance.pdf','Tidal resonances.pdf','Tidal-resonance.pdf','Tidal Resonance Observations.pdf']
    .map((name,i)=>file('lead-'+i,name));
  const before=Array.from({length:8},(_,i)=>file('weak-'+i,'Tidal records '+i+'.pdf'));
  const tail=file('new-tail','Unidentified sample.pdf');
  tail.snippet='The new sample exhibits orbital libration.';
  const f=fixture(async input=>retry(input.round===1?'orbital libration':'elastic relaxation'),terms=>
    terms.includes('tidal resonance')?[...leaders,...before]:[tail]);
  const result=await f.run();
  const rounds=result.file_search!.feedback!.rounds;
  expect(new Set(rounds[1].names?.slice(0,4))).toEqual(new Set(rounds[0].names?.slice(0,4)));
  expect(rounds[1].names).toContain(tail.name);
  expect(f.native).toHaveBeenCalledTimes(2);
  expect(result.file_search!.feedback).toMatchObject({stop:'no_gain'});
  expect(result.file_search!.feedback!.retained_round).toBeUndefined();
  expect(rounds[0].progress).toBeUndefined();
  expect(rounds[1].evidence).toBeUndefined();
  expect(rounds[1].progress).toEqual({compared:4,retained:4,strongerTitle:false,coverageImproved:false});
  expect(result.results.map(hit=>hit.id)).toContain(tail.id);
});

it('keeps asking for a new direction when both passes have no candidates and a source is usable',async()=>{
  const f=fixture(async input=>retry(input.round===1?'basin deflection':'orbital libration'),terms=>
    terms.includes('orbital libration')?[target]:[]);
  const result=await f.run();
  expect(result.results.map(hit=>hit.id)).toContain(target.id);
  expect(f.reviewer.mock.calls[0][0].progress).toBeUndefined();
  expect(f.reviewer.mock.calls[1][0].progress).toEqual({compared:0,retained:0,strongerTitle:false,coverageImproved:false});
  expect(f.native).toHaveBeenCalledTimes(3);
});

it('allows a distinct third direction when the same top four still show only weak evidence',async()=>{
  const weak=Array.from({length:4},(_,i)=>file('weak-'+i,'Tidal samples '+i+'.pdf'));
  const f=fixture(async input=>retry(input.round===1?'basin deflection':'orbital libration'),terms=>
    terms.includes('orbital libration')?[target]:weak);
  const result=await f.run();
  const second=f.reviewer.mock.calls[1][0];
  expect(second.evidence.top!.every(row=>!row.core?.length)).toBe(true);
  expect(second.progress).toEqual({compared:4,retained:4,strongerTitle:false,coverageImproved:false});
  expect(result.results.map(hit=>hit.id)).toContain(target.id);
  expect(f.native).toHaveBeenCalledTimes(3);
});

it('reviews an independent new excerpt on a stable leading document and reports progress without its name',async()=>{
  const paper=file('leading','Tidal resonance.pdf');
  const later={...paper,snippet:'Measured orbital libration at the estuary.',label:'正文'};
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,
    terms=>terms.includes('orbital libration')?[later]:[paper]);
  const result=await f.run();
  const progress={compared:1,retained:1,strongerTitle:false,coverageImproved:false};
  expect(f.reviewer.mock.calls[1][0].progress).toEqual(progress);
  expect(result.file_search!.feedback!.rounds[1].progress).toEqual(progress);
  expect(result.file_search!.feedback!.stop).toBe('satisfied');
  expect(JSON.stringify(f.reviewer.mock.calls)).not.toContain(paper.name);
});

it('reports a recovering source even if it returns no new file or phrase',async()=>{
  const paper=file('leading','Tidal resonance.pdf');
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,()=>[paper]);
  f.worker.mockRejectedValueOnce(Error('synthetic unavailable'));
  const result=await f.run();
  expect(f.reviewer.mock.calls[1][0].progress).toEqual({compared:1,retained:1,strongerTitle:false,coverageImproved:true});
  expect(result.file_search!.feedback!.stop).toBe('satisfied');
});

it('reviews a page-verified qualifier on the ranked subject and keeps the page text local',async()=>{
  const paper=file('spot-paper','Tidal resonance.pdf'), other=file('spot-other','Tidal records.pdf');
  const f=fixture(async input=>input.evidence.top?.[0].qualifier?satisfied:retry('other applied physics'),()=>[other,paper]);
  const proof={status:'matched' as const,page:3,phrase:'β′ corrections',snippet:'Private measured β′ corrections.',
    evidence:'PDF 第 3 页：Private measured β′ corrections.'};
  const verifyQualifier=vi.fn(async()=>proof);
  const result=await runFileSearch({...request,query:'beta prime 修正的潮汐共振论文',local_sources_only:true},{
    ...f.sources,spotlight:{...f.sources.spotlight,verifyQualifier},
  },new AbortController().signal);
  expect(result.file_search?.feedback?.stop).toBe('satisfied');
  expect(result.results[0]).toMatchObject({id:paper.id,qualifier_verification:proof});
  expect(verifyQualifier).toHaveBeenCalledExactlyOnceWith(paper.id,expect.any(String),paper.mtime,expect.any(AbortSignal));
  const review=f.reviewer.mock.calls[0][0];
  expect(review.evidence.top?.map(row=>!!row.qualifier)).toEqual([true,false]);
  expect(JSON.stringify(review)).not.toMatch(/Private measured|spot-paper|Tidal resonance\.pdf/);
});

it('distinguishes an interrupted retry from a successful search with no gain',async()=>{
  const paper=file('spot-paper','Tidal resonance.pdf');
  const f=fixture(async()=>retry('β′ corrections'),()=>[paper]);
  const reason='Spotlight 的文件名回退也未能完成。';
  const diagnostics={rootMetadataRetries:1,filenameFallback:true};
  const searchWithStatus=vi.fn().mockResolvedValueOnce({state:'complete',hits:[paper]})
    .mockResolvedValueOnce({state:'unavailable',hits:[],reason,diagnostics});
  const verifyQualifier=vi.fn(async()=>({status:'unconfirmed' as const,evidence:'已检查前 3 页。'}));
  const result=await runFileSearch({...request,query:'beta prime 修正的潮汐共振论文',local_sources_only:true},{
    ...f.sources,spotlight:{...f.sources.spotlight,searchWithStatus,verifyQualifier},
  },new AbortController().signal);
  const feedback=result.file_search!.feedback!;
  expect(feedback.stop).toBe('sources_unavailable');
  expect(verifyQualifier).toHaveBeenCalledTimes(1);
  expect(f.reviewer).toHaveBeenCalledTimes(1);
  expect(f.reviewer.mock.calls[0][0].evidence.top?.[0].qualifier).toBeUndefined();
  expect(feedback.rounds[1]).toMatchObject({names:[paper.name],spotlight_reason:reason,spotlight_diagnostics:diagnostics});
  for(const round of feedback.rounds) expect(round.duration_ms!).toBeGreaterThanOrEqual(round.retrieval_ms!);
  expect(feedback.rounds[0].review_ms).toBeGreaterThanOrEqual(0);
  expect(feedback.rounds[1].review_ms).toBeUndefined();
});

it.each(['new probe','stop','same probe'] as const)('returns a filtered retry to DSH once for the same unconfirmed PDF (%s)',async choice=>{
  const query='alpha prime修正的弦宇宙学、', paper=file('spot-note','String cosmology.pdf');
  const reviews:FileSearchReviewInput[]=[];
  const f=fixture(async input=>{
    reviews.push(input);
    if(input.round>1) return satisfied;
    if(!input.retryFeedback) return retry('string cosmology');
    if(choice==='stop') return {action:'stop',reason:'exhausted',terms:[]};
    return retry(choice==='new probe'?input.qualifierGap!.probes![0]:'string cosmology');
  },()=>[paper]);
  const verifyQualifier=vi.fn().mockResolvedValueOnce({status:'unconfirmed',checkedFrom:1,checkedThrough:3,
    ...(choice==='new probe' && {nextPage:4}),evidence:'Private PDF content.'})
    .mockResolvedValueOnce({status:'matched',checkedFrom:4,checkedThrough:4,page:4,evidence:'Verified on page 4.'});
  const planner=Object.assign(async()=>['α′修正的弦宇宙学','alpha-prime corrected string cosmology','α′-corrected string cosmology','string cosmology','alpha prime','弦宇宙学'],{review:f.reviewer});
  const result=await runFileSearch({...request,query,local_sources_only:true},{...f.sources,planner,
    spotlight:{...f.sources.spotlight,verifyQualifier}},new AbortController().signal);
  const feedback=result.file_search!.feedback!;
  expect(reviews[0].qualifierGap).toMatchObject({term:'α′ 修正',rank:1,checkedFrom:1,checkedThrough:3,hasMorePages:choice==='new probe'});
  expect(reviews[1]).toMatchObject({retryFeedback:{rejected:['string cosmology']}});
  expect(reviews[1].evidence).toBe(reviews[0].evidence);
  expect(JSON.stringify(reviews)).not.toMatch(/Private PDF content|spot-note|cosmology\.pdf/);
  expect(feedback.rounds[0].retry_attempts?.[0]).toMatchObject({offered:['string cosmology'],selected:[],rejected:[{term:'string cosmology'}]});
  expect(feedback.rounds[0].retry_attempts).toHaveLength(2);
  if(choice==='new probe'){
    const selected=reviews[1].qualifierGap!.probes![0];
    expect(f.native.mock.calls.map(([terms])=>terms).slice(1)).toEqual([[selected]]);
    expect(feedback.stop).toBe('satisfied');
    expect(result.results[0].qualifier_verification?.page).toBe(4);
  } else {
    expect(reviews).toHaveLength(2);
    expect(f.native).toHaveBeenCalledTimes(1);
    expect(feedback.stop).toBe(choice==='stop'?'exhausted':'no_new_terms');
  }
});

it.each(['matched','unconfirmed','continue','other_files','reworded','withdrawn','continued_unreadable','continued_withdrawn'] as const)(
  'checks the DSH-selected literal in the first PDF before deciding whether to widen (%s)',async mode=>{
    const query='alpha prime修正的弦宇宙学、', paper=file('paper','String cosmology.pdf');
    const other=file('other','String cosmology survey.pdf');
    const variants=['α′修正的弦宇宙学','alpha-prime corrected string cosmology','α′-corrected string cosmology','string cosmology','alpha prime','弦宇宙学'];
    const f=fixture(async input=>{
      const check=input.leaderCheck;
      if(check?.phase==='ready' || check?.canContinue)
        return {action:'verify_leader',reason:'weak_matches',terms:['α′ corrections']};
      if(mode==='other_files' && input.round===1) return {...retry('α′ corrections'),discovery:'other_files'};
      if(mode==='reworded') return {...retry('α′ 修正 宇宙学'),discovery:'unused_clue'};
      return input.evidence.top?.[0].qualifier?satisfied:{action:'stop',reason:'exhausted',terms:[]};
    },()=>mode==='other_files'?[paper,other]:[paper]);
    const verifyLeaderQualifier=vi.fn(async(id:string,_query:string,mtime:number,_signal:AbortSignal,from:number,term:string)=>{
      expect([id,mtime,term]).toEqual([paper.id,paper.mtime,'α′ corrections']);
      if(mode==='continued_unreadable' && from>1) return {status:'unconfirmed' as const,evidence:'Unreadable'};
      if(mode==='withdrawn' || mode==='continued_withdrawn' && from>1) throw Object.assign(Error('changed'),{status:409});
      if(mode==='matched') return {status:'matched' as const,checkedFrom:1,checkedThrough:2,page:2,textCoverage:'bounded_text' as const,evidence:'Private PDF text'};
      return {status:'unconfirmed' as const,checkedFrom:from,checkedThrough:from+2,textCoverage:'bounded_text' as const,
        ...((mode==='continue' || mode.startsWith('continued_')) && {nextPage:from+3}),evidence:'Private PDF text'};
    });
    const result=await runFileSearch({...request,query,local_sources_only:true},{...f.sources,
      planner:Object.assign(async()=>variants,{review:f.reviewer}),spotlight:{...f.sources.spotlight,verifyLeaderQualifier}},
    new AbortController().signal);
    const reviews=f.reviewer.mock.calls.map(([input])=>input), feedback=result.file_search!.feedback!;
    expect(reviews[0].leaderCheck).toMatchObject({phase:'ready',probes:expect.arrayContaining(['α′ corrections'])});
    expect(JSON.stringify(reviews)).not.toMatch(/Private PDF text|cosmology\.pdf/i);
    expect(f.native.mock.calls.length).toBe(mode==='other_files'?2:1);
    expect(feedback.rounds[0].leader_checks?.[0]).toMatchObject({term:'α′ corrections',rank:1,status:mode==='matched'?'matched':mode==='withdrawn'?'withdrawn':'unconfirmed'});
    if(mode==='withdrawn'){
      expect(reviews).toHaveLength(1);expect(feedback.stop).toBe('leader_changed');expect(result.results).toEqual([]);
    } else {
      expect(reviews[1].leaderCheck).toMatchObject({phase:'checked',probes:['α′ corrections'],checkedFrom:1});
      expect(reviews[1].evidence.top?.[0].qualifier).toBe(mode==='matched'?true:undefined);
    }
    if(mode==='continue'){
      expect(verifyLeaderQualifier.mock.calls.map(args=>args[4])).toEqual([1,4]);
      expect(reviews[2].leaderCheck).toMatchObject({phase:'checked',checkedThrough:6,hasMorePages:true});
      expect(reviews[2].leaderCheck?.canContinue).toBeUndefined();
    }
    if(mode==='continued_unreadable'){
      expect(result.results[0].qualifier_verification).toMatchObject({checkedFrom:1,checkedThrough:3,nextPage:4});
      expect(feedback.rounds[0].leader_checks?.[1].checkedThrough).toBeUndefined();
    }
    if(mode==='continued_withdrawn'){
      expect(feedback.stop).toBe('leader_changed');
      expect(feedback.rounds[0].leader_checks?.[1].status).toBe('withdrawn');
      expect(result.results).toEqual([]);
    }
    if(mode==='other_files') expect(feedback.rounds[1].terms).toEqual(['α′ corrections']);
    if(mode==='matched') expect(feedback.stop).toBe('satisfied');
    if(mode==='unconfirmed') expect(feedback.stop).toBe('exhausted');
    if(mode==='reworded') expect(feedback.stop).toBe('no_new_terms');
  });

it.each([2,3])('prefers a scoped check when round %i first discovers a subject PDF, including at the retrieval limit',async foundRound=>{
  const paper=file('late','Tidal resonance.pdf'), query='beta prime 修正的潮汐共振论文';
  const lateQuery=foundRound===2?'orbital libration':'coastal oscillation';
  const f=fixture(async input=>{
    if(input.leaderCheck?.phase==='ready') return {action:'verify_leader',reason:'weak_matches',terms:['β′ corrections']};
    if(input.leaderCheck?.phase==='checked') return satisfied;
    return retry(input.round===1?'orbital libration':'coastal oscillation');
  },terms=>terms.includes(lateQuery)?[paper]:[]);
  const verifyQualifier=vi.fn(async()=>{throw Error('wrong verifier');});
  const verifyLeaderQualifier=vi.fn(async()=>({status:foundRound===2?'matched' as const:'unconfirmed' as const,
    checkedFrom:1,checkedThrough:2,evidence:'Private receipt'}));
  const result=await runFileSearch({...request,query,local_sources_only:true},{...f.sources,
    spotlight:{...f.sources.spotlight,verifyQualifier,verifyLeaderQualifier}},new AbortController().signal);
  const feedback=result.file_search!.feedback!;
  expect(f.native).toHaveBeenCalledTimes(foundRound);
  expect(f.reviewer.mock.calls.map(([i])=>[i.round,i.leaderCheck?.phase]).slice(-2)).toEqual([[foundRound,'ready'],[foundRound,'checked']]);
  expect(verifyQualifier).not.toHaveBeenCalled();
  expect(verifyLeaderQualifier).toHaveBeenCalledExactlyOnceWith(paper.id,query,paper.mtime,expect.any(AbortSignal),1,'β′ corrections');
  expect(feedback.stop).toBe(foundRound===2?'satisfied':'exhausted');
  expect(feedback.rounds.at(-1)?.decision).toBe(foundRound===2?'specific_match':'weak_matches');
});

it.each(['current','previous'] as const)('applies the %s ranking before offering a newly eligible leader for PDF verification',async ranking=>{
  const old=file('old','Tidal resonance handbook.txt'), paper=file('new','Tidal resonance.pdf');
  const f=fixture(async input=>{
    if(input.round===1) return retry('orbital libration');
    if(input.comparison) return {action:'stop',reason:'exhausted',terms:[],ranking};
    if(input.leaderCheck?.phase==='ready') return {action:'verify_leader',reason:'weak_matches',terms:['β′ corrections']};
    return satisfied;
  },terms=>terms.includes('orbital libration')?[paper]:[old]);
  const verifyLeaderQualifier=vi.fn(async()=>({status:'matched' as const,evidence:'Private receipt'}));
  const result=await runFileSearch({...request,query:'beta prime 修正的潮汐共振论文',local_sources_only:true},
    {...f.sources,spotlight:{...f.sources.spotlight,verifyLeaderQualifier}},new AbortController().signal);
  const reviews=f.reviewer.mock.calls.map(([i])=>i),feedback=result.file_search!.feedback!;
  expect(reviews[1].comparison).toBeDefined();
  expect(reviews[1].leaderCheck).toBeUndefined();
  expect(feedback.rounds[1].ranking).toBe(ranking);
  expect(result.results[0].id).toBe(ranking==='current'?paper.id:old.id);
  expect(verifyLeaderQualifier).toHaveBeenCalledTimes(ranking==='current'?1:0);
  if(ranking==='current'){
    expect(reviews.slice(2).map(i=>[i.leaderCheck?.phase,!!i.comparison])).toEqual([['ready',false],['checked',false]]);
    expect(feedback.stop).toBe('satisfied');
  } else expect(feedback.stop).toBe('exhausted');
});

it.each(['new leader','same leader'] as const)('retains the targeted scope across later rankings (%s)',async mode=>{
  const query='alpha prime修正的弦宇宙学、',first=file('a','String cosmology A.pdf'),second=file('b','String cosmology B.pdf');
  const variants=['α′修正的弦宇宙学','alpha-prime corrected string cosmology','α′-corrected string cosmology','string cosmology','alpha prime','弦宇宙学'];
  const f=fixture(async input=>{
    if(input.leaderCheck?.phase==='ready') return {action:'verify_leader',reason:'weak_matches',terms:['α′ corrections']};
    if(input.round===1) return {...retry('α′ corrections'),discovery:'other_files'};
    return {...retry('α′ 修正 宇宙学'),discovery:'unused_clue'};
  },()=>[]);
  const hits=[first,second];
  const searchWithStatus=vi.fn().mockResolvedValueOnce({hits,state:mode==='same leader'?'partial':'complete'})
    .mockResolvedValueOnce({hits:mode==='new leader'?[second]:hits,state:'complete'});
  const verifyLeaderQualifier=vi.fn(async(_id:string)=>({status:'unconfirmed' as const,checkedFrom:1,checkedThrough:3,evidence:'private'}));
  const result=await runFileSearch({...request,query,local_sources_only:true},{...f.sources,
    planner:Object.assign(async()=>variants,{review:f.reviewer}),spotlight:{...f.sources.spotlight,searchWithStatus,verifyLeaderQualifier}},new AbortController().signal);
  const feedback=result.file_search!.feedback!, secondRound=feedback.rounds[1];
  expect(searchWithStatus).toHaveBeenCalledTimes(2);
  expect(secondRound.progress).toMatchObject({retained:2,strongerTitle:false,coverageImproved:mode==='same leader'});
  const phases=f.reviewer.mock.calls.map(([i])=>i).filter(i=>i.round===2).map(i=>i.leaderCheck?.phase);
  expect(phases).toEqual(mode==='new leader'?['ready','checked']:['checked']);
  expect(verifyLeaderQualifier.mock.calls.map(([id])=>id)).toEqual(mode==='new leader'?[first.id,second.id]:[first.id]);
  expect(feedback.stop).toBe('no_new_terms');
});

it('withdraws a replaced file when its qualifier check detects the version change',async()=>{
  const paper=file('old','Tidal resonance.pdf');
  const f=fixture(async()=>({action:'stop',reason:'no_matches',terms:[]}),()=>[paper]);
  const result=await runFileSearch({...request,query:'beta prime 修正的潮汐共振论文',local_sources_only:true},{
    ...f.sources,spotlight:{...f.sources.spotlight,verifyQualifier:async()=>{throw Object.assign(Error('changed'),{status:409});}},
  },new AbortController().signal);
  expect(result.results).toEqual([]);
  expect(result.file_search?.feedback?.rounds[0]).toMatchObject({names:[],candidates:0});
  expect(f.reviewer.mock.calls[0][0].evidence.total).toBe(0);
});

it('continues the page check only after DSH retries and reviews new proof on unchanged leaders',async()=>{
  const paper=file('spot-paper','Tidal resonance.pdf');
  const f=fixture(async input=>input.evidence.top?.[0].qualifier?satisfied:retry('β′ corrections'),()=>[paper]);
  const verifyQualifier=vi.fn()
    .mockResolvedValueOnce({status:'unconfirmed',checkedFrom:1,checkedThrough:8,nextPage:9,evidence:'前八页未核实'})
    .mockResolvedValueOnce({status:'matched',checkedFrom:9,checkedThrough:12,page:12,phrase:'β′ corrections',
      snippet:'Measured β′ corrections.',evidence:'PDF 第 12 页：Measured β′ corrections.'});
  const description='beta prime 修正的潮汐共振论文';
  const result=await runFileSearch({...request,query:description,local_sources_only:true},{
    ...f.sources,spotlight:{...f.sources.spotlight,verifyQualifier},
  },new AbortController().signal);
  expect(verifyQualifier).toHaveBeenNthCalledWith(2,paper.id,description,paper.mtime,expect.any(AbortSignal),9);
  expect(f.reviewer.mock.calls.map(([i])=>!!i.evidence.top?.[0].qualifier)).toEqual([false,true]);
  expect(result.results[0].qualifier_verification).toMatchObject({status:'matched',checkedFrom:1,page:12});
  expect(result.file_search?.feedback?.stop).toBe('satisfied');
});

it.each([
  {query:'beta prime 修正的潮汐共振论文',stop:'satisfied',reviews:2},
  {query:'gamma prime 修正的潮汐共振论文',stop:'no_gain',reviews:1},
])('checks a newly visible scientific symbol against the requested qualifier: $query',async({query,stop,reviews})=>{
  const paper=file('leader','Tidal resonance.pdf');
  const indexed={...paper,reasons:['Spotlight 正文索引命中：β′']};
  const visible={...paper,snippet:'Measured β′ in the basin.',label:'PDF 正文片段'};
  const f=fixture(async input=>input.round===1?retry('β′'):satisfied,terms=>terms.includes('β′')?[visible]:[indexed]);
  const result=await f.run({query,local_sources_only:true});
  expect(f.native).toHaveBeenCalledTimes(2);
  expect(f.reviewer).toHaveBeenCalledTimes(reviews);
  expect(result.file_search?.feedback?.stop).toBe(stop);
  if(reviews===2){
    const {evidence}=f.reviewer.mock.calls[1][0];
    const symbol=evidence.clues.findIndex(clue=>clue.term==='β′');
    expect(evidence.top?.[0].snippet).toContain(symbol);
  }
});

it('preserves a newly verified complete title that moves from third to second behind an unchanged first result',async()=>{
  const first={...file('head','Tidal resonance.pdf'),snippet:'Tidal resonance data.',label:'正文'};
  const second=file('second','Tidal resonance estimates.pdf');
  const third=file('third','741.pdf',['Spotlight 正文索引命中：tidal','Spotlight 正文索引命中：resonance']);
  const enriched={...third,reasons:[...third.reasons,'标题：Tidal resonances']};
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,terms=>
    terms.includes('orbital libration')?[enriched]:[first,second,third]);
  const result=await f.run();
  expect(result.file_search!.feedback!.rounds.map(r=>r.names)).toEqual([
    [first.name,second.name,third.name],[first.name,third.name,second.name],
  ]);
  expect(f.reviewer.mock.calls[1][0].progress).toEqual({compared:3,retained:3,strongerTitle:true,coverageImproved:false});
  expect(result.results.map(hit=>hit.id)).toEqual([first.id,third.id,second.id]);
  expect(result.file_search!.feedback!.retained_round).toBeUndefined();
});

it('keeps speculative retry terms out of the primary evidence given to the second review',async()=>{
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,terms=>terms.includes('orbital libration')?[target]:[broad]);
  await f.run();
  const [,second]=f.reviewer.mock.calls;
  expect(second[0].primary).toContain('tidal resonance');
  expect(second[0].primary).not.toContain('orbital libration');
  expect(second[0].tried).toContain('orbital libration');
});

it('ignores a superseded core title when deciding whether to retain a round',async()=>{
  const anchor=file('spot-old','Tidal resonances.pdf');
  const updated={...file('spot-next','Unidentified revision.pdf',['Spotlight 正文索引命中：orbital','Spotlight 正文索引命中：libration']),path:anchor.path,mtime:2};
  const fixed=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,terms=>terms.includes('orbital libration')?[updated]:[anchor,broad]);
  const result=await fixed.run();
  expect(result.results.some(hit=>hit.id===anchor.id)).toBe(false);
  expect(result.file_search?.feedback?.retained_round).toBeUndefined();
  expect(fixed.reviewer).toHaveBeenCalledTimes(2);
});

it('recognizes newly verified primary metadata on an already visible file when the retry wording itself adds no match',async()=>{
  const code=file('spot-number','1049.pdf',['Spotlight 正文索引命中：tidal','Spotlight 正文索引命中：resonance']);
  const metadata={...code,reasons:[...code.reasons,'标题：Tidal resonances']};
  const f=fixture(async input=>input.round===1?retry('orbital libration'):satisfied,terms=>terms.includes('orbital libration')?[metadata]:[broad,code]);
  const result=await f.run();
  expect(result.results[0].id).toBe(code.id);
  expect(result.file_search?.feedback?.stop).toBe('satisfied');
  expect(result.file_search?.feedback?.retained_round).toBeUndefined();
  expect(f.reviewer.mock.calls[1][0].evidence.top?.[0].core?.length).toBeGreaterThan(0);
});

it('dispatches a shortened title to an index-only host and sends the reviewer just the probes actually attempted',async()=>{
  const query='想找一篇有关玄武岩裂纹的论文。';
  const variants=['basalt layer crystal ratio','basalt layer shear ratio','basalt fracture strain ratio'];
  const f=fixture(async()=>satisfied,()=>[]);
  const seen:string[]=[];
  const paper=file('library-1','Basalt fracture strain.pdf');
  const result=await runFileSearch({...request,query,use_spotlight:false},{
    ...f.sources,planner:Object.assign(async()=>variants,{review:f.reviewer}),
    worker:async term=>{seen.push(term);return {...empty,results:term==='basalt fracture strain'?[paper]:[]};},
  },new AbortController().signal);
  expect(seen[0]).toBe(query);
  expect(seen.length).toBeLessThanOrEqual(4);
  expect(seen).toContain('basalt fracture strain');
  expect(result.results[0]?.id).toBe(paper.id);
  const review=f.reviewer.mock.calls[0][0];
  expect(review.primary).toEqual(review.tried);
  expect(review.tried.every(term=>seen.includes(term))).toBe(true);
  expect(review.evidence.top?.[0].core).toContain(review.tried.indexOf('basalt fracture strain'));
  expect(f.native).not.toHaveBeenCalled();
});

it.each([true,false])('searches both complete themes on the first pass with Spotlight enabled=%s',async useSpotlight=>{
  const query='alpha prime修正的弦宇宙学、';
  const mixed="α'修正弦宇宙学";
  const variants=['alpha-prime-corrected string cosmology','alpha-prime expansion',"string cosmology with α' corrections",
    'higher-derivative alpha-prime corrections','string cosmology',mixed,"α'修正弦论宇宙学","α'展开","高阶α'修正"];
  const topic=file('topic','String Cosmology.pdf');
  const unrelated=[file('form','考核表-修正.docx'),file('code','String.js')];
  const calls:string[]=[];
  const f=fixture(async()=>satisfied,()=>unrelated);
  const result=await runFileSearch({...request,query,use_spotlight:useSpotlight},{
    ...f.sources,planner:Object.assign(async()=>variants,{review:f.reviewer}),
    worker:async term=>{calls.push(term);return {...empty,results:term==='string cosmology'?[topic]:unrelated};},
  },new AbortController().signal);
  expect(calls[0]).toBe(query);
  expect(calls.slice(1)).toEqual(expect.arrayContaining(['string cosmology',mixed]));
  expect(calls.length).toBeLessThanOrEqual(4);
  if(useSpotlight){
    expect(f.native).toHaveBeenCalledWith(expect.any(Array),expect.any(AbortSignal),{
      preferDocuments:true,verifyPhrases:true,topicTerms:expect.arrayContaining(['string cosmology',mixed]),
    });
    expect(f.native.mock.calls[0][0].slice(0,3)).toEqual(expect.arrayContaining(['string cosmology',mixed]));
  } else {
    expect(f.native).not.toHaveBeenCalled();
  }
  expect(result.results[0]?.id).toBe(topic.id);
  expect(f.reviewer.mock.calls[0][0].tried).toEqual(expect.arrayContaining(['string cosmology',mixed]));
});

it('actually sends the shared English subject to the independent index when it only occurs inside longer suggestions',async()=>{
  const query='alpha prime修正的弦宇宙学、', mixed='α′修正的弦宇宙学';
  const variants=[mixed,'α′ string cosmology','弦理论中的α′修正','alpha prime corrections',
    'alpha prime','string cosmology with α′ corrections','α′ corrections in string theory','α′ corrections'];
  const f=fixture(async()=>satisfied,()=>[]);
  const seen:string[]=[];
  const result=await runFileSearch({...request,query,use_spotlight:false},{
    ...f.sources,planner:Object.assign(async()=>variants,{review:f.reviewer}),
    worker:async term=>{
      seen.push(term);
      return {...empty,results:term==='string cosmology'?[file('theme','String Cosmology.pdf')]:[]};
    },
  },new AbortController().signal);
  expect(seen).toEqual(expect.arrayContaining([mixed,'string cosmology']));
  expect(seen).toHaveLength(4);
  expect(result.results[0]?.id).toBe('theme');
  expect(f.reviewer.mock.calls[0][0].tried).toEqual(seen);
});

const imageQuery='帮我找到一张陈澄的电子签名';
const plannedSignature=async()=>({type:'image' as const,person:'陈澄',terms:['陈澄']});

it('streams and ranks only images with filename or folder evidence in a DSH signature search',async()=>{
  const doc=file('doc','陈澄电子签名.pdf'), picture=file('pic','陈澄.png'), signature=file('sign','签名.png');
  signature.path='/private/fixture/陈澄/签名.png';
  const f=fixture(async()=>satisfied,()=>[]),early=vi.fn(async()=>{});
  const planner=Object.assign(vi.fn(async()=>['old untyped search']),{planImage:vi.fn(plannedSignature),review:f.reviewer});
  const searchWithStatus:NonNullable<typeof f.sources.spotlight.searchWithStatus>=vi.fn(async()=>({state:'complete',hits:[doc,picture,signature]}));
  const snapshots:FileSearchSnapshot[]=[];
  const result=await runFileSearch({...request,query:imageQuery,local_sources_only:true},{
    ...f.sources,planner,spotlight:{...f.sources.spotlight,searchNames:early,searchWithStatus},
  },new AbortController().signal,s=>snapshots.push(s));
  expect(early).not.toHaveBeenCalled();expect(planner).not.toHaveBeenCalled();expect(f.worker).not.toHaveBeenCalled();
  expect(searchWithStatus).toHaveBeenCalledExactlyOnceWith(['陈澄'],expect.any(AbortSignal),expect.objectContaining({imageSearch:{person:'陈澄',phase:'person'}}));
  expect(result.results.map(r=>r.id)).toEqual(['sign','pic']);
  expect(snapshots.flatMap(s=>s.results.map(h=>h.id))).not.toContain('doc');
  expect(result.file_search).toMatchObject({image_intent:{type:'image',person:'陈澄'},terms:['陈澄'],
    feedback:{stop:'satisfied',rounds:[{candidates:2,image_search:{filenamePerson:1,directoryPerson:1,signatureHint:1,paired:1}}]}});
  expect(JSON.stringify(f.reviewer.mock.calls[0][0])).not.toMatch(/\/private|签名\.png/);
});

it.each(['stop','widen','repeated'] as const)('allows a second image search only after an actionable DSH verdict (%s)',async mode=>{
  const doc=file('no','陈澄合同.docx'), generic=file('weak','手写签名.png'), unrelated=file('other','旅游.jpg');
  const f=fixture(async input=>{
    if(input.round===1 && mode!=='stop') return retry(mode==='repeated'?'陈澄':'手写签名');
    return {action:'stop',reason:'exhausted',terms:[]};
  },terms=>terms.includes('手写签名')?[doc,unrelated,generic]:[doc,unrelated]);
  const snapshots:FileSearchSnapshot[]=[];
  const result=await runFileSearch({...request,query:imageQuery,local_sources_only:true},{...f.sources,
    planner:Object.assign(f.planner,{planImage:plannedSignature})},new AbortController().signal,s=>snapshots.push(s));
  expect(f.native.mock.calls.map(([terms])=>terms)).toEqual(mode==='widen'?[['陈澄'],['手写签名']]:[['陈澄']]);
  expect(result.results.map(h=>h.id)).toEqual(mode==='widen'?['weak']:[]);
  expect(snapshots.flatMap(s=>s.results.map(h=>h.id))).not.toContain('no');
  expect(result.file_search?.feedback?.rounds[0].image_search?.paired).toBe(0);
  expect(result.file_search?.feedback?.stop).toBe(mode==='repeated'?'no_new_terms':'exhausted');
  expect(f.reviewer.mock.calls.map(([input])=>input.imageSearch?.phase)).toEqual(mode==='widen'?['person','widen']:['person']);
});

it('keeps an explicit image request constrained to pictures even in all-source mode',async()=>{
  const f=fixture(async()=>satisfied,()=>[]), conversation={...file('chat','会话'),kind:'conversation' as const};
  const worker=vi.fn(async(_q:string,source:string)=>({...empty,results:source==='all'?[conversation,file('doc','陈澄签名.pdf')]:
    [file('actual','陈澄-签名.png'),file('other','报告.pdf')]}));
  const result=await runFileSearch({...request,query:imageQuery,source:'all',use_spotlight:false},{...f.sources,worker,
    planner:Object.assign(f.planner,{planImage:plannedSignature})},new AbortController().signal);
  expect(worker.mock.calls.map(([q,source])=>[q,source])).toEqual([['陈澄','file']]);
  expect(result.results.map(h=>h.id).sort()).toEqual(['actual']);
  expect(result.file_search?.feedback?.stop).toBe('satisfied');
});

it('does not fall back to unconstrained documents when the requested image plan is unavailable',async()=>{
  const f=fixture(async()=>satisfied,()=>[broad]),early=vi.fn(async()=>{});
  const result=await runFileSearch({...request,query:imageQuery,source:'all'},{...f.sources,worker:vi.fn().mockRejectedValue(Error('unconstrained search')),
    planner:Object.assign(f.planner,{planImage:async()=>{throw Error('unavailable');}}),spotlight:{...f.sources.spotlight,searchNames:early}},
  new AbortController().signal,()=>{});
  expect(result.results).toEqual([]);expect(f.native).not.toHaveBeenCalled();expect(early).not.toHaveBeenCalled();
  expect(result.message).toContain('DSH 未能确定');
});

const approvedDocuments:FileSearchDecision={action:'inspect_documents',reason:'weak_matches',terms:[]};
const searchedRoots={configured:3,accepted:3,missing:0,rejected:0,metadataUnavailable:0};
const imageDiagnostics:ImageSearchDiagnostics={roots:searchedRoots,filenameHits:2,folderHits:0,foldersScanned:0,
  subtreeHits:0,rejectedPath:0,rejectedName:0,rejectedType:0,rejectedAccess:2,verified:0,errors:0,capped:false,timedOut:false};
const checkedDocuments:EmbeddedSearchDiagnostics={roots:searchedRoots,documentsFound:4,inspected:3,matched:1,unconfirmed:1,
  unsupported:1,limited:1,rejected:0,errors:0,capped:false,timedOut:false};

it.each([true,false])('runs one bounded document inspection only after DSH approval (widen first=%s)',async widen=>{
  const photo=file('photo','陈澄.png');
  const localized={...file('located','表格.pdf'),embedded_signature:{level:'signature_image_clue' as const,limited:false,unit:'page' as const,location:2}};
  const weak={...file('weak','附录.docx'),embedded_signature:{level:'person' as const,limited:false}};
  const decisions:string[]=[];
  const f=fixture(async input=>{
    decisions.push(input.embeddedSearch?'assess documents':input.imageSearch!.phase);
    if(input.embeddedSearch){
      expect(input).toMatchObject({embeddedSearch:{checked:3,candidateCount:2,localized:1,limited:1},evidence:{total:2}});
      expect(JSON.stringify(input)).not.toMatch(/表格|附录|private\/fixture/);
      return satisfied;
    }
    expect(input.imageSearch?.embeddedAvailable).toBe(true);
    return widen && input.round===1?retry('签字'):approvedDocuments;
  },()=>[]);
  const embedded=vi.fn(async()=>{
    decisions.push('read documents');
    return {state:'partial' as const,hits:[weak,localized,file('decoy','通用表单.pdf')],diagnostics:checkedDocuments,reason:'扫描限额'};
  });
  const snapshots:FileSearchSnapshot[]=[];
  const result=await runFileSearch({...request,query:imageQuery,local_sources_only:true},{...f.sources,
    planner:Object.assign(f.planner,{planImage:plannedSignature}),spotlight:{...f.sources.spotlight,
      searchWithStatus:async()=>({state:'complete',hits:[photo],imageDiagnostics:{...imageDiagnostics,filenameHits:1,rejectedAccess:0,verified:1}}),
      searchEmbeddedSignatures:embedded}},new AbortController().signal,s=>snapshots.push(s));
  expect(embedded).toHaveBeenCalledExactlyOnceWith('陈澄',expect.any(AbortSignal));
  expect(decisions).toEqual(widen?['person','widen','read documents','assess documents']:['person','read documents','assess documents']);
  expect(result.results.map(h=>h.id)).toEqual(['located','photo','weak']);
  const rounds=result.file_search!.feedback!.rounds;
  expect(rounds[0]).toMatchObject({image_diagnostics:{verified:1},image_ranking:{spotlightReturned:1,distinctInput:1,retained:1}});
  expect(rounds.at(-1)).toMatchObject({embedded_search:{matched:1},action:'stop',decision:'specific_match',candidates:3});
  expect(result.file_search?.feedback?.stop).toBe('satisfied');
  expect(result.message).toContain('1 份有可定位的签名图像线索');
  expect(snapshots.filter(s=>s.stage==='round').at(-1)?.results.map(hit=>hit.id)).toEqual(['located','photo','weak']);
  expect(f.worker).not.toHaveBeenCalled();
});

it('lets DSH decline inspecting documents with zero images and distinguishes filtering from a raw index miss',async()=>{
  const f=fixture(async()=>({action:'stop',reason:'exhausted',terms:[]}),()=>[]);
  const embedded=vi.fn(async()=>({state:'complete' as const,hits:[],diagnostics:checkedDocuments}));
  const result=await runFileSearch({...request,query:imageQuery,local_sources_only:true},{...f.sources,
    planner:Object.assign(f.planner,{planImage:plannedSignature}),spotlight:{...f.sources.spotlight,
      searchWithStatus:async()=>({state:'complete',hits:[],imageDiagnostics}),searchEmbeddedSignatures:embedded}},new AbortController().signal);
  expect(embedded).not.toHaveBeenCalled();
  expect(result.file_search?.feedback?.rounds[0]).toMatchObject({candidates:0,image_diagnostics:{filenameHits:2,rejectedAccess:2},
    image_ranking:{spotlightReturned:0,retained:0}});
  expect(result.message).toContain('返回过原始图片路径');
});

it('retains first-round images and records a source failure if an approved document inspector fails',async()=>{
  const f=fixture(async()=>approvedDocuments,()=>[file('photo','陈澄.png')]);
  const result=await runFileSearch({...request,query:imageQuery,local_sources_only:true},{...f.sources,
    planner:Object.assign(f.planner,{planImage:plannedSignature}),spotlight:{...f.sources.spotlight,
      searchEmbeddedSignatures:async()=>{throw Error('transport');}}},new AbortController().signal);
  expect(f.reviewer).toHaveBeenCalledTimes(1);
  expect(result.results.map(hit=>hit.id)).toEqual(['photo']);
  expect(result.file_search?.feedback).toMatchObject({stop:'sources_unavailable',rounds:[
    {action:'inspect_documents'},{round:2,coverage:{spotlight:'unavailable'},names:['陈澄.png']},
  ]});
  expect(result.message).toContain('已保留此前的候选');
});

it('stops for confirmation on a titled ink-like image without assigning identity or checking documents',async()=>{
  const ink={...file('ink','陈老师.jpg'),signature_image:{alias:true,appearance:'ink_like' as const}};
  const photo={...file('photo','陈教授.jpg'),signature_image:{alias:true,appearance:'other' as const}};
  const inspect=vi.fn(async()=>{throw Error('no document inspection expected');});
  const f=fixture(async input=>{
    expect(input.imageSearch).toMatchObject({person:'陈澄',paired:0,aliasInk:1});
    expect(input.imageSearch?.embeddedAvailable).toBeFalsy();
    expect(JSON.stringify(input)).not.toContain('陈老师.jpg');
    return {action:'stop',reason:'candidate_confirmation',terms:[]};
  },()=>[photo,ink]);
  const result=await runFileSearch({...request,query:imageQuery,local_sources_only:true},{
    ...f.sources,planner:Object.assign(f.planner,{planImage:plannedSignature}),
    spotlight:{...f.sources.spotlight,searchEmbeddedSignatures:inspect},
  },new AbortController().signal);
  expect(result.results[0].id).toBe('ink');
  expect(result.file_search?.feedback).toMatchObject({stop:'candidate_confirmation',rounds:[
    {round:1,decision:'candidate_confirmation',action:'stop',image_search:{paired:0,aliasInk:1}},
  ]});
  expect(result.message).toContain('打开候选确认');
  expect(inspect).not.toHaveBeenCalled();
  expect(f.native).toHaveBeenCalledTimes(1);
});

it('requires locally observed ink for confirmation even when the independent index supplies the same shape of data',async()=>{
  const worker=async()=>({...empty,results:[{...file('index','陈老师.jpg'),signature_image:{alias:true,appearance:'ink_like' as const}}]});
  const f=fixture(async input=>{
    expect(input.imageSearch?.aliasInk??0).toBe(0);
    return {action:'stop',reason:'exhausted',terms:[]};
  },()=>[]);
  const result=await runFileSearch({...request,query:imageQuery,use_spotlight:false},{...f.sources,worker,
    planner:Object.assign(f.planner,{planImage:plannedSignature})},new AbortController().signal);
  expect(result.file_search?.feedback?.stop).toBe('exhausted');
});

it('keeps the signed language found in the first pass and searches for the missing one before stopping',async()=>{
  const chinese=file('chinese','陈澄-中文签名.png'),english=file('english','陈澄-英文签名.jpg');
  const f=fixture(async input=>{
    expect(input.imageSearch?.languages).toEqual({requested:['zh','en'],zh:1,en:input.round===1?0:1});
    return input.round===1?retry('英文签名'):satisfied;
  },terms=>terms.includes('英文签名')?[english]:[chinese,file('unrelated','陈澄项目.pdf')]);
  const result=await runFileSearch({...request,query:'陈澄的中英文电子签名',local_sources_only:true},{...f.sources,
    planner:Object.assign(f.planner,{planImage:plannedSignature})},new AbortController().signal);
  expect(result.file_search).toMatchObject({image_intent:{person:'陈澄',languages:['zh','en']},
    feedback:{stop:'satisfied',rounds:[{action:'retry',terms:['陈澄']},{action:'stop',terms:['英文签名'],decision:'specific_match'}]}});
  expect(result.results.map(hit=>hit.id).sort()).toEqual(['chinese','english']);
  expect(result.message).toContain('中文签名有 1 张');
  expect(result.message).toContain('英文签名有 1 张');
});

it('keeps a labelled image visible while checking documents and leaves the unlabelled language unresolved',async()=>{
  const image=file('chinese','陈澄-中文签名.png');
  const pdf={...file('doc','申请表.pdf'),embedded_signature:{level:'signature_image_clue' as const,limited:false,unit:'page' as const,location:2}};
  const f=fixture(async input=>{
    if(!input.embeddedSearch){
      expect(input.imageSearch?.embeddedAvailable).toBe(true);
      return approvedDocuments;
    }
    expect(input.imageSearch?.languages).toEqual({requested:['zh','en'],zh:1,en:0});
    expect(input.embeddedSearch.localized).toBe(1);
    return {action:'stop',reason:'candidate_confirmation',terms:[]};
  },()=>[image]);
  const result=await runFileSearch({...request,query:'陈澄的中英文电子签名',local_sources_only:true},{...f.sources,
    planner:Object.assign(f.planner,{planImage:plannedSignature}),spotlight:{...f.sources.spotlight,
      searchEmbeddedSignatures:async()=>({state:'complete',hits:[pdf],diagnostics:checkedDocuments})}},new AbortController().signal);
  expect(result.file_search?.feedback?.stop).toBe('candidate_confirmation');
  expect(result.results.map(hit=>hit.id)).toEqual(['chinese','doc']);
  expect(result.message).toContain('英文签名尚未找到');
  expect(result.message).toContain('1 份有可定位');
});

it('does not mark a bilingual request satisfied by one labelled signature even if the reviewer calls it specific',async()=>{
  const f=fixture(async()=>satisfied,()=>[file('chinese','陈澄-中文签名.png')]);
  const result=await runFileSearch({...request,query:'陈澄的中英文电子签名',local_sources_only:true},{...f.sources,
    planner:Object.assign(f.planner,{planImage:plannedSignature})},new AbortController().signal);
  expect(result.file_search?.feedback).toMatchObject({stop:'exhausted',rounds:[{decision:'weak_matches'}]});
  expect(result.message).toContain('英文签名尚未找到');
});
