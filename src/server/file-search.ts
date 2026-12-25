import type {FileSearchCoverage, FileSearchFeedback, FileSearchImageScope, FileSearchQualifierVerification, FileSearchReviewInput, FileSearchRound, FileSearchSnapshot, FileSearchUsage, SearchHit, SearchKind, SearchResponse, SignatureLanguage} from '../shared/unified-search.js';
import {signatureNeedsConfirmation, signatureScopeSatisfied, type FileSearchPlanner} from './file-search-planner.js';
import {fileIdentity, fileLeaderQualifierProbes, fileQualifierRetryProbes, fileSearchQualifier, informativeFileEvidenceClues, preferredFileSearchTopics, selectFileSearchClues, planFileDiscoveryAfterLeaderCheck, planFileRetryClues, rankFileSearchHits, rankSignatureImages, planSignatureImageRetry, requestedSignatureLanguages, signatureImageLanguages, signatureImageEvidence, summarizeSignatureImages, summarizeFileEvidence, wantsSearchDocument, wantsSignatureImage} from './file-search-ranking.js';
import type {createSpotlightSearch, SpotlightSearchResult} from './file-search-spotlight.js';

export interface FileSearchRequest {
  query:string;
  source:SearchKind;
  task_status:string;
  previous_query?:string;
  use_dsh?:boolean;
  use_feedback?:boolean;
  use_spotlight?:boolean;
  local_sources_only?:boolean;
}
export type WorkerQuery = (query:string, source:SearchKind, status:string, signal:AbortSignal)=>Promise<SearchResponse>;

type Spotlight = ReturnType<typeof createSpotlightSearch>;
type OptionalSpotlight = 'searchWithStatus'|'searchNames'|'verify'|'verifyQualifier'|'verifyLeaderQualifier'|'searchEmbeddedSignatures';
export type SpotlightProvider = Omit<Spotlight,OptionalSpotlight> & Partial<Pick<Spotlight,OptionalSpotlight>>;

interface Sources {
  worker:WorkerQuery;
  spotlight:SpotlightProvider;
  planner?:FileSearchPlanner;
  plannerAvailable:()=>boolean;
}

function interleave(files:SearchHit[], other:SearchHit[], fileFirst:boolean) {
  const ordered:SearchHit[]=[];
  const groups=fileFirst?[files,other]:[other,files];
  for(let i=0; ordered.length<12 && i<Math.max(files.length,other.length); i++){
    for(const group of groups) if(group[i] && ordered.length<12) ordered.push(group[i]);
  }
  return ordered;
}

async function searchNative(provider:SpotlightProvider, terms:string[], signal:AbortSignal, preferDocuments:boolean, verifyPhrases:boolean, topicTerms?:string[], onHits?:(hits:SearchHit[])=>void, imageSearch?:FileSearchImageScope):Promise<SpotlightSearchResult> {
  let running=true;
  try {
    if (provider.searchWithStatus) return await provider.searchWithStatus(terms,signal,{
      preferDocuments,...(imageSearch && {imageSearch}),...(verifyPhrases && {verifyPhrases}),...(topicTerms?.length && {topicTerms}),
      ...(onHits && {onHits:(hits:SearchHit[])=>{if(running && !signal.aborted) onHits(hits);}}),
    });
    if(imageSearch) return {state:'unavailable',hits:[],reason:'当前 Spotlight 接口不支持按图片类型和目录检索。'};
    return {state:'complete',hits:await provider.search(terms,signal)};
  } catch {
    signal.throwIfAborted();
    return {state:'unavailable',hits:[],reason:'Spotlight 无法完成本轮检索。'};
  } finally {running=false;}
}

function termKey(term:string) {
  return term.normalize('NFKC').toLowerCase().replace(/[‐‑‒–—−]/gu,'-').trim().replace(/\s+/gu,' ');
}

function combinedCoverage<S extends keyof FileSearchCoverage>(history:FileSearchCoverage[], source:S):FileSearchCoverage[S] {
  const first=history[0][source];
  return history.every(round=>round[source]===first) ? first : 'partial';
}

// Keep corroborating evidence across passes, but discard previous evidence for a path
// if the same provider now reports a different version of that file.
function addGroups(prior:SearchHit[][], next:SearchHit[][]) {
  const versions=new Map<string,SearchHit>();
  const key=(hit:SearchHit)=>JSON.stringify([hit.source,hit.path]);
  for(const group of next) for(const hit of group) if(hit.path) versions.set(key(hit),hit);
  const previous=prior.map(group=>group.filter(hit=>{
    const current=versions.get(key(hit));
    return !current || (hit.id===current.id && hit.mtime===current.mtime);
  }));
  return [...previous,...next];
}

function hitVersion(hit:SearchHit) {
  return JSON.stringify([hit.source,hit.id,hit.path,hit.mtime]);
}

type Evidence = FileSearchReviewInput['evidence'];
type Row = NonNullable<Evidence['top']>[number];

// Evaluate the same probes against both snapshots. Rediscovering a phrase
// that the previous title or excerpt already contained is not new evidence.
function compareLeaders(query:string, previous:SearchHit[], ranked:SearchHit[], before:Evidence, priorSnapshot:Evidence, after:Evidence,
  priorCoverage:FileSearchCoverage, coverage:FileSearchCoverage) {
  const priorRows=before.top??[], rows=after.top??[];
  const old=new Map(priorRows.map((_,i)=>[hitVersion(previous[i]),i]));
  const grade=(row?:Row)=>row?.whole?.length?2:row?.core?.length?1:0;
  const flags=informativeFileEvidenceClues(query,after.clues);
  const informative=(index:number)=>flags[index];
  let retained=0, strongerTitle=false, newSnippet=false;
  for(const [i,row] of rows.entries()){
    const index=old.get(hitVersion(ranked[i]));
    if(index!==undefined) retained++;
    const previousGrade=index===undefined ? 0 : grade(priorRows[index]);
    const observed=index===undefined ? undefined : priorSnapshot.top?.[index];
    const movedUp=index!==undefined && index>i && grade(row)>grade(priorRows[i]);
    if(movedUp || grade(row)>previousGrade || row.title.some(n=>informative(n) && !observed?.title.includes(n))) strongerTitle=true;
    if((row.qualifier && !observed?.qualifier) || row.snippet.some(n=>informative(n) && !observed?.snippet.includes(n))) newSnippet=true;
  }
  const levels={disabled:0,unavailable:0,partial:1,complete:2};
  const coverageImproved=levels[coverage.index]>levels[priorCoverage.index] || levels[coverage.spotlight]>levels[priorCoverage.spotlight];
  const sameLeaders=old.size===rows.length && retained===old.size;
  const stableTitles=sameLeaders && rows.some(row=>!row.reference && grade(row)>0);
  const unresolved=sameLeaders && rows.length>1 && rows.every(row=>!grade(row) &&
    !row.title.some(informative) && !row.snippet.some(informative));
  return {progress:{compared:old.size,retained,strongerTitle,coverageImproved},newSnippet,stableTitles,unresolved};
}

// A retry may discover useful additional files while its new terminology
// pushes a more faithful title out of the leading positions.
function lostPrimaryTitle(position:number, after:Evidence, fresh:Set<string>, primary:Set<string>) {
  if(position<0 || !after.top) return false;
  return !after.top.slice(0,position+1).some(row=>{
    if(row.core?.length) return true;
    const verified=[...row.title,...row.snippet].map(i=>after.clues[i].term);
    // A newly verified phrase can advance another interpretation if the same
    // file also has visible support for an original multi-word topic.
    const original=verified.filter(term=>primary.has(termKey(term)) &&
      (/\S\s+\S/u.test(term) || /\p{Script=Han}{4}/u.test(term)));
    return original.length>0 && (new Set(original).size>1 || verified.some(term=>fresh.has(termKey(term))));
  });
}

function retainedOrder(previous:SearchHit[], ranked:SearchHit[], groups:SearchHit[][], query:string, terms:string[], primary:string[]) {
  const activeVersions=new Set(groups.flat().map(hitVersion));
  const valid=previous.filter(hit=>activeVersions.has(hitVersion(hit)));
  const leaders=new Set(previous.slice(0,4).map(fileIdentity));
  if(!valid.some(hit=>leaders.has(fileIdentity(hit)))) return;
  const identities=new Set(valid.map(fileIdentity));
  const current=rankFileSearchHits(query,terms,groups.map(group=>group.filter(hit=>identities.has(fileIdentity(hit)))),primary);
  const byIdentity=new Map(current.map(hit=>[fileIdentity(hit),hit]));
  // Rebuild excerpts and actions from the current provider observations.
  const retained=valid.flatMap(hit=>byIdentity.get(fileIdentity(hit))??[]);
  const head=retained.filter(hit=>leaders.has(fileIdentity(hit)));
  if(!head.length) return;
  const seen=new Set(retained.map(fileIdentity));
  const newcomers=ranked.filter(hit=>!seen.has(fileIdentity(hit)));
  const remainder=retained.filter(hit=>!leaders.has(fileIdentity(hit)));
  return [...head,...newcomers,...remainder].slice(0,12);
}

// Keep the original image candidates visible after a bounded document check.
function rankEmbeddedResults(person:string, images:SearchHit[], documents:SearchHit[], languages:SignatureLanguage[]) {
  function priority(hit:SearchHit) {
    if(hit.embedded_signature){
      switch(hit.embedded_signature.level){
        case 'signature_image_clue':return 5;
        case 'person_and_signature':return 4;
        case 'person':return 2;
      }
    }
    if(languages.length && signatureImageLanguages(hit,person).some(language=>languages.includes(language))) return 6;
    const clues=signatureImageEvidence(hit,person);
    return clues.filenamePerson || clues.directoryPerson ? 3 : 1;
  }
  const eligible=documents.filter(hit=>hit.kind==='file' && /\.(pdf|docx?)$/iu.test(hit.path) && hit.embedded_signature);
  const unique=new Map([...images,...eligible].map(hit=>[fileIdentity(hit),hit]));
  return [...unique.values()].sort((a,b)=>priority(b)-priority(a)).slice(0,12);
}

function differentOrder(left:SearchHit[],right:SearchHit[],limit=12) {
  const n=Math.min(limit,left.length);
  return n!==Math.min(limit,right.length) || left.slice(0,n).some((hit,i)=>fileIdentity(hit)!==fileIdentity(right[i]));
}

export async function runFileSearch(body:FileSearchRequest, sources:Sources, signal:AbortSignal, onProgress?:(snapshot:FileSearchSnapshot)=>void):Promise<SearchResponse> {
  signal.throwIfAborted();
  const started=performance.now();
  const query=body.previous_query ? [body.previous_query.slice(0,600),body.query].join('\n补充线索：').slice(-600) : body.query;
  const planner=body.use_dsh && sources.plannerAvailable() ? sources.planner : undefined;
  const reviewer=body.use_feedback ? planner?.review : undefined;
  const feedbackDeadline=reviewer ? AbortSignal.timeout(60_000) : undefined;
  const warnings=new Set<string>();
  const useSpotlight=body.use_spotlight ?? body.local_sources_only;
  const nativeEnabled=useSpotlight && sources.spotlight.available;
  let workerUsedModel=false;
  const qualifier=reviewer && nativeEnabled && (sources.spotlight.verifyQualifier || sources.spotlight.verifyLeaderQualifier) && fileSearchQualifier(query);
  const verifications=new Map<string,FileSearchQualifierVerification>();
  function withVerification(hit:SearchHit):SearchHit {
    const proof=verifications.get(hitVersion(hit));
    if(proof) return {...hit,qualifier_verification:proof};
    if(hit.qualifier_verification){const {qualifier_verification:_,...rest}=hit;return rest;}
    return hit;
  }

  // The preliminary name search only feeds the display. Its timing must never
  // change the evidence supplied to the reviewer or the final ranking.
  let lastSnapshot='';
  function publish(stage:FileSearchSnapshot['stage'], round:number, results:SearchHit[], terms:string[]) {
    if(!onProgress || signal.aborted || (!lastSnapshot && !results.length && stage!=='round')) return;
    const snapshot={stage,round,results:results.map(withVerification),terms:[...terms]};
    const serialized=JSON.stringify(snapshot);
    if(serialized===lastSnapshot) return;
    lastSnapshot=serialized;
    onProgress(snapshot);
  }
  const imageRequested=!!body.use_dsh && wantsSignatureImage(query);
  const baseline=body.local_sources_only || imageRequested ? Promise.resolve(undefined) : sources.worker(query,body.source,body.task_status,signal).catch(()=>undefined);
  const early=new AbortController();
  let localHits:SearchHit[]=[];
  if(!imageRequested && onProgress && planner && nativeEnabled && sources.spotlight.searchNames){
    const original=selectFileSearchClues(query);
    const stop=AbortSignal.any([signal,early.signal]);
    void sources.spotlight.searchNames(original,stop,hits=>{
      if(stop.aborted) return;
      localHits=hits;
      publish('local',1,rankFileSearchHits(query,original,[hits]),original);
    }).catch(()=>{}); // The normal retrieval reports availability and coverage.
  }
  const usage:FileSearchUsage[]=[];
  const recordUsage=(stage:FileSearchUsage['stage'],round:number,purpose?:FileSearchUsage['purpose'])=>(receipt:Omit<FileSearchUsage,'stage'|'round'|'purpose'>)=>{
    usage.push({stage,round,...(purpose && {purpose}),...receipt});
  };
  const expansionStarted=performance.now();
  const imagePlan=imageRequested && planner?.planImage
    ? await planner.planImage(query,signal,recordUsage('expand',1,'plan_signature_image')).catch(()=>undefined) : undefined;
  signal.throwIfAborted();
  if(imageRequested && !imagePlan){
    const message=planner?.planImage?'DSH 未能确定签名图片对应的姓名。可以补充完整姓名后重试。':'DSH 当前无法规划签名图片检索。';
    return {results:[],
      duration_ms:Math.round(performance.now()-started),message,warnings:[message],used_deepseek:usage.some(c=>c.messages.length>0),
      file_search:{planner:planner?.planImage?'dsh':'local',variants:[],terms:[],spotlight:false,usage}};
  }
  const languages=imagePlan ? requestedSignatureLanguages(query,imagePlan.person) : [];
  const variants=imagePlan ? imagePlan.terms : planner ? await planner(query,signal,recordUsage('expand',1)).catch(()=>[]) : [];
  const expansionMs=planner ? Math.round(performance.now()-expansionStarted) : undefined;
  signal.throwIfAborted();
  if(body.use_dsh && !variants.length) warnings.add(planner?'DSH 未返回可用线索，已按原始描述检索。':'DSH 当前不可用，已按原始描述检索。');
  const documentRequested=!imagePlan && wantsSearchDocument(query);
  const documentFeedback=!!reviewer && documentRequested;
  const terms=imagePlan ? [imagePlan.person] : selectFileSearchClues(query,variants,8,{documentFeedback});
  const topicTerms=imagePlan ? [] : preferredFileSearchTopics(query,variants).filter(topic=>terms.includes(topic));
  const preferDocuments=documentRequested || topicTerms.length>0;

  async function retrieve(terms:string[], alternates:string[], active:AbortSignal, initial:boolean, onHits?:(hits:SearchHit[])=>void) {
    const retrievalStarted=performance.now();
    const searchAlternates=()=>Promise.allSettled(alternates.map(term=>sources.worker(term,'file','',active)));
    const [native,indexed,extra]=await Promise.all([
      nativeEnabled ? searchNative(sources.spotlight,terms,active,preferDocuments,!!reviewer && preferDocuments,initial?topicTerms:undefined,onHits,
        imagePlan?{person:imagePlan.person,phase:initial?'person':'widen'}:undefined) : undefined,
      initial && !imagePlan ? baseline : undefined,
      body.local_sources_only ? [] : initial && !imagePlan ? baseline.then(result=>Array.isArray(result?.results)?searchAlternates():[]) : searchAlternates(),
    ]);
    active.throwIfAborted();
    const indexedHits=Array.isArray(indexed?.results)?[indexed]:[];
    const completed=extra.flatMap(result=>result.status==='fulfilled' && Array.isArray(result.value?.results)?[result.value]:[]);
    const responses=[...indexedHits,...completed];
    const hasIndex=responses.length>0;
    const coverage:FileSearchCoverage={
      spotlight:native?.state??(useSpotlight?'unavailable':'disabled'),
      index:body.local_sources_only?'disabled':!hasIndex?'unavailable':completed.length<extra.length?'partial':'complete',
    };
    if(coverage.spotlight==='partial') warnings.add(native?.reason??'Spotlight 仅完成部分检索。');
    if(coverage.spotlight==='unavailable') warnings.add(native?.reason??'Spotlight 在这台设备上不可用。');
    if(coverage.index==='unavailable') warnings.add('文件与会话索引服务暂时不可用。');
    if(coverage.index==='partial') warnings.add('独立索引未完成部分扩展词检索。');
    if(initial && !imagePlan && !hasIndex && (!native || native.state==='unavailable')){
      throw Object.assign(new Error('当前没有可用的文件搜索来源。'+[...warnings].join(' ')),{status:503});
    }
    for(const response of responses) {
      if(response.used_deepseek) workerUsedModel=true;
      for(const warning of response.warnings??[]) warnings.add(warning);
    }
    const groups=responses.map(r=>r.results.filter(hit=>hit.kind==='file').map(hit=>{
      if(!imagePlan || !hit.signature_image) return hit;
      // Appearance evidence is valid only for an image examined by this host.
      const {signature_image:_,...metadata}=hit;
      return metadata;
    }));
    if(native) groups.push(native.hits);
    return {groups,coverage,retrieval_ms:Math.round(performance.now()-retrievalStarted),spotlight_reason:native?.reason,diagnostics:native?.diagnostics,
      imageDiagnostics:native?.imageDiagnostics,nativeCount:native?.hits.length??0};
  }

  // An independently supported subject can be a contiguous part of two
  // longer model suggestions. Dispatch it to the index as well as Spotlight.
  const proposed=new Set([...variants,...topicTerms].map(termKey));
  const alternates=terms.filter(term=>termKey(term)!==termKey(query) && proposed.has(termKey(term)));
  // Pair a long interpretation with its dispatched three-word core. This gives
  // the independent index the same title recall without exceeding three calls.
  const indexTerms=[...new Set(alternates.map(term=>{
    if(!documentFeedback) return term;
    const words=termKey(term).split(' ');
    if(words.length<4) return term;
    return terms.find(core=>termKey(core).split(' ').length===words.length-1 &&
      (termKey(core)===words.slice(0,-1).join(' ') || termKey(core)===words.slice(1).join(' ')))??term;
  }))].slice(0,3);
  const primary=!imagePlan && reviewer && !nativeEnabled ? [...new Set([query,...indexTerms])]:terms;
  const first=await retrieve(terms,imagePlan?terms:indexTerms,signal,true,onProgress && (hits=>{
    // Once checked by the main pass, a path is solely its responsibility. A
    // later withdrawal must not resurrect the preliminary copy of that path.
    if(!hits.length && !early.signal.aborted) return;
    early.abort();
    const seen=new Set(hits.map(fileIdentity));
    localHits=localHits.filter(hit=>!seen.has(fileIdentity(hit)));
    publish('searching',1,imagePlan?rankSignatureImages(imagePlan.person,[hits],'person',languages):rankFileSearchHits(query,terms,[localHits,hits],reviewer?primary:undefined),terms);
  })).finally(()=>early.abort());
  let groups=first.groups, files=imagePlan?rankSignatureImages(imagePlan.person,groups,'person',languages):rankFileSearchHits(query,terms,groups,reviewer?primary:undefined);
  publish('round',1,files,primary);
  const tried=[...primary], coverageHistory=[first.coverage];
  let feedback:FileSearchFeedback|undefined;
  if(body.use_feedback && body.use_dsh){
    const round=(n:number,clues:string[],pass:typeof first):FileSearchRound=>({
      round:n,terms:clues,candidates:files.length,coverage:pass.coverage,names:files.map(hit=>hit.name),
      ...(imagePlan && {image_search:{person:imagePlan.person,phase:n===1?'person':'widen',...summarizeSignatureImages(imagePlan.person,files,languages)},
        image_ranking:{spotlightReturned:pass.nativeCount,distinctInput:new Set(groups.flat().map(fileIdentity)).size,retained:files.length},
        ...(pass.imageDiagnostics && {image_diagnostics:pass.imageDiagnostics})}),
      retrieval_ms:pass.retrieval_ms,...(pass.spotlight_reason && {spotlight_reason:pass.spotlight_reason}),
      ...(pass.diagnostics && {spotlight_diagnostics:pass.diagnostics}),
    });
    const rounds:FileSearchRound[]=[{...round(1,primary,first),...(expansionMs!==undefined && {expansion_ms:expansionMs})}];
    let roundStarted=started;
    feedback={rounds,stop:'review_unavailable'};
    const primaryKeys=new Set(primary.map(termKey));
    if(imagePlan && reviewer && feedbackDeadline){
      const active=AbortSignal.any([signal,feedbackDeadline]);
      try{
        for(const phase of ['person','widen'] as const){
          active.throwIfAborted();
          const last=rounds[rounds.length-1],person=imagePlan.person;
          const counts=last.image_search!;
          const satisfied=signatureScopeSatisfied(counts);
          const canConfirm=signatureNeedsConfirmation(counts);
          const mustConfirm=canConfirm && !counts.languages;
          const inspect=sources.spotlight.searchEmbeddedSignatures;
          const canInspect=!!(nativeEnabled && inspect && !satisfied && !mustConfirm && last.coverage.spotlight!=='unavailable');
          const evidence={total:files.length,uniqueNames:new Set(files.map(hit=>termKey(hit.name))).size,clues:[]};
          const reviewStarted=performance.now();
          const decision=await reviewer({query,round:last.round,tried:[...tried],coverage:last.coverage,evidence,imageSearch:{...counts,...(canInspect && {embeddedAvailable:true})}},
            active,recordUsage('review',last.round,'assess_signature_images'))
            .finally(()=>{last.review_ms=Math.round(performance.now()-reviewStarted);});
          active.throwIfAborted();
          if((decision.action==='inspect_documents' && !canInspect) || decision.action==='verify_leader' || (phase==='widen' && decision.action==='retry')) throw Error('无效的签名图片评估。');
          const asksConfirmation=decision.action==='stop' && decision.reason==='candidate_confirmation';
          if((mustConfirm && !asksConfirmation) || (asksConfirmation && !canConfirm))
            throw Error('签名候选的确认依据与评估结果不一致。');
          last.decision=decision.reason;
          last.action=decision.action;
          if(decision.action==='stop'){
            if(decision.reason==='specific_match' && !satisfied) last.decision='weak_matches';
            feedback.stop=asksConfirmation?'candidate_confirmation':last.decision==='specific_match'?'satisfied':'exhausted';
            break;
          }
          if(decision.action==='inspect_documents'){
            if(!inspect || decision.terms.length) throw Error('当前无法检查签名文档。');
            const checkStarted=performance.now();
            last.duration_ms=Math.round(checkStarted-roundStarted);
            roundStarted=checkStarted;
            const docRound=last.round+1;
            const current:FileSearchRound={round:docRound,terms:[person],names:files.map(hit=>hit.name),candidates:files.length,
              coverage:{spotlight:'unavailable',index:'disabled'}};
            rounds.push(current);
            publish('searching',docRound,files,[person]);
            let embedded:Awaited<ReturnType<typeof inspect>>;
            try{
              embedded=await inspect(person,active);
              active.throwIfAborted();
            }catch{
              current.spotlight_reason='本机文档检查未能完成。';
              warnings.add(current.spotlight_reason);
              coverageHistory.push(current.coverage);
              active.throwIfAborted();
              publish('round',docRound,files,[person]);
              feedback.stop='sources_unavailable';
              break;
            }finally{
              current.retrieval_ms=Math.round(performance.now()-checkStarted);
            }
            const diagnostics=embedded.diagnostics;
            current.coverage.spotlight=embedded.state;
            coverageHistory.push(current.coverage);
            if(embedded.reason){
              current.spotlight_reason=embedded.reason;
              warnings.add(embedded.reason);
            }
            files=rankEmbeddedResults(person,files,embedded.hits,languages);
            current.embedded_search=diagnostics;
            current.names=files.map(hit=>hit.name);
            current.candidates=files.length;
            publish('round',docRound,files,[person]);
            if(embedded.state==='unavailable'){feedback.stop='sources_unavailable';break;}
            const docs=files.filter(hit=>hit.embedded_signature);
            const localized=docs.filter(hit=>hit.embedded_signature?.level==='signature_image_clue').length;
            const reviewStarted=performance.now();
            const verdict=await reviewer({query,round:docRound,tried:[...tried],coverage:current.coverage,imageSearch:counts,
              embeddedSearch:{checked:diagnostics.inspected,candidateCount:docs.length,localized,limited:diagnostics.limited},
              evidence:{total:docs.length,uniqueNames:new Set(docs.map(hit=>hit.name)).size,clues:[]}},
              active,recordUsage('review',docRound,'assess_embedded_signatures'))
              .finally(()=>{current.review_ms=Math.round(performance.now()-reviewStarted);});
            active.throwIfAborted();
            // Locating a signature object in a document supplies no evidence of its language.
            const documentMatch=counts.languages ? satisfied : localized>0;
            const documentConfirmation=counts.languages && signatureNeedsConfirmation(counts,localized);
            if(verdict.action!=='stop' || (verdict.reason==='candidate_confirmation' && !documentConfirmation) ||
              (verdict.reason==='specific_match' && !documentMatch)) throw Error('无效的文档签名评估。');
            current.action=verdict.action;
            current.decision=verdict.reason;
            feedback.stop=verdict.reason==='specific_match'?'satisfied':verdict.reason==='candidate_confirmation'?'candidate_confirmation':'exhausted';
            break;
          }
          const languageCounts=counts.languages;
          const missing=languageCounts?.requested.filter(language=>!languageCounts[language]);
          const plan=planSignatureImageRetry(person,decision.terms,tried,missing);
          last.retry_attempts=[{action:'retry',reason:decision.reason,offered:decision.terms,selected:plan.terms,rejected:plan.rejected}];
          if(!plan.terms.length){feedback.stop='no_new_terms';break;}
          const retryStarted=performance.now();
          last.duration_ms=Math.round(retryStarted-roundStarted);
          roundStarted=retryStarted;
          const seen=new Set<string>();
          const pass=await retrieve(plan.terms,plan.terms,active,false,onProgress && (hits=>{
            const visible=new Set(hits.map(fileIdentity));
            const surviving=groups.map(group=>group.filter(hit=>!seen.has(fileIdentity(hit)) || visible.has(fileIdentity(hit))));
            for(const key of visible) seen.add(key);
            publish('searching',2,rankSignatureImages(person,addGroups(surviving,[hits]),'widen',languages),plan.terms);
          }));
          active.throwIfAborted();
          groups=addGroups(groups,pass.groups);
          files=rankSignatureImages(person,groups,'widen',languages);
          tried.push(...plan.terms);
          coverageHistory.push(pass.coverage);
          rounds.push(round(2,plan.terms,pass));
          publish('round',2,files,plan.terms);
          if(![pass.coverage.spotlight,pass.coverage.index].some(state=>state==='complete'||state==='partial')){
            feedback.stop='sources_unavailable';
            break;
          }
        }
      }catch{
        signal.throwIfAborted();
        feedback.stop=feedbackDeadline.aborted?'budget':'review_unavailable';
      }
    }else if(reviewer && feedbackDeadline){
      const active=AbortSignal.any([signal,feedbackDeadline]);
      let progress:FileSearchReviewInput['progress'];
      let adoptedRound=1;
      const review=reviewer;
      let usedRetryRepair=false;
      let alternative:{files:SearchHit[]; evidence:Evidence; comparison:NonNullable<FileSearchReviewInput['comparison']>; protect:boolean}|undefined;
      function adoptPrevious(order:SearchHit[], origin:number) {
        files=order;
        adoptedRound=origin;
        rounds[rounds.length-1].retained=false;
      }
      function evidenceFor(candidates:SearchHit[], probes:string[], observations:SearchHit[][]) {
        const evidence:Evidence=summarizeFileEvidence(candidates,probes,observations,primary);
        if(verifications.size) evidence.top?.forEach((row,i)=>{
          if(verifications.get(hitVersion(candidates[i]))?.status==='matched') row.qualifier=true;
        });
        return evidence;
      }
      const leaderProbes=qualifier && sources.spotlight.verifyLeaderQualifier ? fileLeaderQualifierProbes(query,qualifier) : [];
      const inspectedLeaders=new Map<string,string>();
      function eligibleLeader(evidence:Evidence,order=files) {
        const hit=order[0];
        return !!(qualifier && evidence.top?.[0]?.core?.length && hit?.source==='Spotlight' && /\.pdf$/iu.test(hit.path));
      }
      function needsLeaderCheck(evidence:Evidence,order=files) {
        return leaderProbes.length>0 && eligibleLeader(evidence,order) && !inspectedLeaders.has(hitVersion(order[0]));
      }
      function leaderScope(evidence:Evidence,order=files,canContinue=false):FileSearchReviewInput['leaderCheck'] {
        if(!qualifier || !leaderProbes.length || !eligibleLeader(evidence,order)) return;
        const version=hitVersion(order[0]),term=inspectedLeaders.get(version);
        if(!term) return {phase:'ready',term:qualifier,probes:leaderProbes};
        const proof=verifications.get(version);
        if(!proof) return;
        const names=new Set([order[0].name.normalize('NFKC').trim().toLowerCase()]);
        const otherCandidateRanks:number[]=[];
        evidence.top?.forEach((row,i)=>{
          const name=order[i].name.normalize('NFKC').trim().toLowerCase();
          if(row.core?.length && !names.has(name)){names.add(name);otherCandidateRanks.push(i+1);}
        });
        return {phase:'checked',term:qualifier,probes:[term],otherCandidateRanks,
          checkedFrom:proof.checkedFrom,checkedThrough:proof.checkedThrough,textCoverage:proof.textCoverage,
          ...(proof.checkedThrough && {hasMorePages:!!proof.nextPage}),
          ...(canContinue && proof.status==='unconfirmed' && proof.nextPage && {canContinue:true})};
      }
      async function checkLeader(probes:string[], current:FileSearchRound, selectedProbe?:string) {
        const evidence=evidenceFor(files,probes,groups), hit=files[0], row=evidence.top?.[0];
        if(!qualifier || !row || !eligibleLeader(evidence) || !(selectedProbe || sources.spotlight.verifyQualifier)) return evidence;
        const version=hitVersion(hit);
        const previousProof=verifications.get(version);
        if(previousProof && !previousProof.nextPage) return evidence;
        let batch:FileSearchQualifierVerification|undefined;
        const verificationStarted=performance.now();
        if(selectedProbe) inspectedLeaders.set(version,selectedProbe);
        try {
          const verify=sources.spotlight.verifyQualifier!;
          let proof:FileSearchQualifierVerification=selectedProbe
            ? await sources.spotlight.verifyLeaderQualifier!(hit.id,query,hit.mtime,active,previousProof?.nextPage??1,selectedProbe)
            : previousProof?.nextPage
            ? await verify(hit.id,query,hit.mtime,active,previousProof.nextPage)
            : await verify(hit.id,query,hit.mtime,active);
          active.throwIfAborted();
          batch=proof;
          if(previousProof?.checkedThrough && !proof.checkedThrough && proof.status==='unconfirmed'){
            proof={...previousProof,evidence:previousProof.evidence+' 后续页本次未能完成核验。'};
          } else if(previousProof?.checkedThrough && proof.checkedFrom===previousProof.checkedThrough+1 && proof.checkedThrough){
            proof={...proof,checkedFrom:previousProof.checkedFrom,
              ...(proof.textCoverage && previousProof.textCoverage && proof.textCoverage!==previousProof.textCoverage && {textCoverage:'limited_text'}),
              ...(proof.status==='unconfirmed' && {evidence:'已检查 PDF 前 '+proof.checkedThrough+' 页的可提取文本，未核实所述限定词。'})};
          }
          verifications.set(version,proof);
          if(proof.status==='matched') row.qualifier=true;
        } catch(error) {
          active.throwIfAborted();
          const status=(error as {status?:number})?.status;
          if(status===404 || status===409){
            verifications.delete(version);
            groups=groups.map(group=>group.filter(candidate=>hitVersion(candidate)!==version));
            files=rankFileSearchHits(query,tried,groups,primary);
            current.candidates=files.length;
            current.names=files.map(candidate=>candidate.name);
            return evidenceFor(files,probes,groups);
          }
          verifications.set(version,previousProof??{status:'unconfirmed',evidence:'本轮未能核验这份 PDF 的正文限定词。'});
        } finally {
          const duration_ms=Math.round(performance.now()-verificationStarted);
          current.qualifier_ms=(current.qualifier_ms??0)+duration_ms;
          if(selectedProbe && !active.aborted){
            const status=verifications.has(version)?batch?.status??'unconfirmed':'withdrawn';
            (current.leader_checks??=[]).push({term:selectedProbe,rank:1,duration_ms,status,
              checkedFrom:batch?.checkedFrom,checkedThrough:batch?.checkedThrough,nextPage:batch?.nextPage,page:batch?.page,textCoverage:batch?.textCoverage});
          }
        }
        return evidence;
      }
      try {
        active.throwIfAborted();
        let probes=tried.filter(term=>!/[\p{Cc}]/u.test(term));
        let before=evidenceFor(files,probes,groups);
        if(!leaderProbes.length) before=await checkLeader(probes,rounds[0]);
        if(qualifier) publish('round',1,files,primary);
        function applyRanking(current:FileSearchRound,ranking:FileSearchRound['ranking']) {
          if(!alternative) return;
          current.ranking=ranking;
          current.comparison=alternative.comparison;
          current.evidence=before;
          if(ranking==='previous'){
            adoptPrevious(alternative.files,alternative.comparison.previousRound);
            before=alternative.evidence;
          }
          alternative=undefined;
        }
        reviewRounds: while(rounds.length<3 || alternative || needsLeaderCheck(before)) {
          active.throwIfAborted();
          const last=rounds[rounds.length-1];
          const reviewed=before.clues.map(clue=>clue.term);
          let input:FileSearchReviewInput={query,round:last.round,tried:reviewed,primary:reviewed.filter(term=>primaryKeys.has(termKey(term))),
            coverage:last.coverage,evidence:before,...(progress && {progress}),...(alternative && {comparison:alternative.comparison})};
          if(alternative && qualifier && [files,alternative.files].some(order=>
            order.slice(0,4).some(hit=>verifications.has(hitVersion(hit))))) input.qualifierChecked=true;
          if(!alternative){
            const scope=leaderScope(before);
            if(scope) input.leaderCheck=scope;
          }
          const leader=files[0];
          const proof=leader && verifications.get(hitVersion(leader));
          if(!input.leaderCheck && qualifier && proof?.status==='unconfirmed' && before.top?.[0].core?.length){
            const available=fileQualifierRetryProbes(query,tried,qualifier);
            const probes=fileQualifierRetryProbes(query,reviewed,qualifier).filter(term=>available.includes(term));
            const gap={term:qualifier,rank:1,probes,
              ...(proof.checkedFrom && proof.checkedThrough && {checkedFrom:proof.checkedFrom,checkedThrough:proof.checkedThrough,hasMorePages:!!proof.nextPage})};
            input.qualifierGap=gap;
            last.qualifier_gap=gap;
          }
          async function assess(request:FileSearchReviewInput) {
            const reviewStarted=performance.now();
            try {
              const phase=request.leaderCheck?.phase;
              const purpose=phase==='ready'?'select_leader_probe':phase==='checked'?'assess_leader_result':undefined;
              const decision=await review(request,active,recordUsage('review',last.round,purpose));
              if(decision.action==='inspect_documents' || decision.reason==='candidate_confirmation') throw Error('签名图片评估仅适用于图片查找。');
              active.throwIfAborted();
              if(alternative && decision.ranking!=='previous' && decision.ranking!=='current') throw Error('缺少有效的候选排序选择。');
              if((phase==='ready' && decision.action==='retry') || decision.action==='verify_leader' &&
                (!request.leaderCheck || phase==='checked' && !request.leaderCheck.canContinue || decision.terms.length!==1 ||
                !request.leaderCheck.probes.includes(decision.terms[0]))) throw Error('无效的首位 PDF 核验动作。');
              if(phase==='checked' && decision.action==='retry' && (!decision.discovery ||
                decision.discovery==='other_files' && !request.leaderCheck?.otherCandidateRanks?.length))
                throw Error('缺少扩大搜索的依据。');
              const focus=decision.ranking==='previous' ? undefined : request.qualifierGap?.term;
              const chosenScope=alternative && (decision.ranking==='previous'
                ? leaderScope(alternative.evidence,alternative.files) : leaderScope(before));
              const scopedDecision=chosenScope?.phase==='checked' && decision.action!=='retry' ? undefined : chosenScope;
              const plan=decision.action!=='retry' || scopedDecision ? {terms:[],rejected:[]} : phase==='checked' && qualifier
                ? planFileDiscoveryAfterLeaderCheck(query,decision.terms,tried,qualifier,decision.discovery)
                : planFileRetryClues(query,decision.terms,tried,focus);
              if(!scopedDecision && (decision.action==='retry' || request.retryFeedback)){
                (last.retry_attempts??=[]).push({action:decision.action,...(decision.discovery && {discovery:decision.discovery}),reason:decision.reason,offered:decision.terms,selected:plan.terms,rejected:plan.rejected});
              }
              return {decision,plan,scopedDecision};
            } finally {last.review_ms=(last.review_ms??0)+Math.round(performance.now()-reviewStarted);}
          }
          let assessment=await assess(input);
          if(assessment.scopedDecision){
            // First choose the ordering, then inspect that version of the first
            // PDF before evaluating a stop or another library search.
            applyRanking(last,assessment.decision.ranking);
            const {comparison:_,qualifierGap:_gap,qualifierChecked:_checked,...selected}=input;
            input={...selected,evidence:before,leaderCheck:assessment.scopedDecision};
            assessment=await assess(input);
          }
          while(assessment.decision.action==='verify_leader' && input.leaderCheck){
            const term=assessment.decision.terms[0], version=hitVersion(files[0]);
            before=await checkLeader(probes,last,term);
            publish('round',last.round,files,last.terms);
            // Scope the next call to the actual remaining leader. Never attach a
            // withdrawn version's receipt or continuation to its replacement.
            const same=files[0] && hitVersion(files[0])===version;
            const withinLimit=(last.leader_checks?.length??0)<2;
            const scope=leaderScope(before,files,same && withinLimit);
            if(!scope || scope.phase==='ready' && !withinLimit){
              feedback.stop='leader_changed';
              break reviewRounds;
            }
            input={...input,evidence:before,leaderCheck:scope};
            assessment=await assess(input);
          }
          if(!usedRetryRepair && last.round<3 && input.qualifierGap && assessment.decision.ranking!=='previous' &&
            assessment.decision.action==='retry' && !assessment.plan.terms.length &&
            [last.coverage.spotlight,last.coverage.index].some(state=>state==='complete' || state==='partial')){
            usedRetryRepair=true;
            assessment=await assess({...input,retryFeedback:{rejected:assessment.plan.rejected.map(entry=>entry.term)}});
          }
          const {decision,plan}=assessment;
          last.decision=decision.reason;
          last.action=decision.action;
          last.evidence??=before;
          applyRanking(last,decision.ranking);
          if(decision.action==='stop'){
            const unverified=leaderProbes.length>0 && eligibleLeader(before) && !before.top?.[0]?.qualifier;
            if(unverified && decision.reason==='specific_match') last.decision='weak_matches';
            feedback.stop=last.decision==='specific_match' && files.length?'satisfied':'exhausted';
            break;
          }
          if(rounds.length===3){feedback.stop='limit';break;}
          const fresh=plan.terms;
          if(!fresh.length){feedback.stop='no_new_terms';break;}
          const previous=files;
          const previousRound=adoptedRound;
          const former=new Set(previous.map(hitVersion));
          const nextRound=rounds.length+1;
          const retryStarted=performance.now();
          last.duration_ms=Math.round(retryStarted-roundStarted);
          const nextTerms=[...tried,...fresh];
          const seenInPass=new Set<string>();
          const pass=await retrieve(fresh,fresh,active,false,onProgress && (hits=>{
            const visible=new Set(hits.map(fileIdentity));
            // A provider can withdraw an earlier provisional hit after checking
            // it again. Do not expose the old row for that path in its place.
            const surviving=groups.map(group=>group.filter(hit=>!seenInPass.has(fileIdentity(hit)) || visible.has(fileIdentity(hit))));
            for(const path of visible) seenInPass.add(path);
            publish('searching',nextRound,rankFileSearchHits(query,nextTerms,addGroups(surviving,[hits]),primary),fresh);
          }));
          active.throwIfAborted();
          probes=[...probes,...fresh];
          const priorSnapshot=evidenceFor(previous,probes,groups);
          groups=addGroups(groups,pass.groups);
          tried.push(...fresh);
          coverageHistory.push(pass.coverage);
          files=rankFileSearchHits(query,tried,groups,primary);
          roundStarted=retryStarted;
          rounds.push(round(nextRound,fresh,pass));
          const after=leaderProbes.length ? evidenceFor(files,probes,groups) : await checkLeader(probes,rounds[rounds.length-1]);
          publish('round',nextRound,files,fresh);
          adoptedRound=rounds.length;
          const gainedFile=files.some(hit=>!former.has(hitVersion(hit)));
          const changes=compareLeaders(query,previous,files,before,priorSnapshot,after,last.coverage,pass.coverage);
          progress=changes.progress;
          rounds[rounds.length-1].progress=progress;
          const newKeys=new Set(fresh.map(termKey));
          const gainedPhrase=after.clues.some(clue=>{
            if(!newKeys.has(termKey(clue.term))) return false;
            const prior=priorSnapshot.clues.find(item=>termKey(item.term)===termKey(clue.term));
            return clue.titlePhrase>(prior?.titlePhrase??0) || clue.snippetPhrase>(prior?.snippetPhrase??0);
          });
          const currentVersions=new Set(groups.flat().map(hitVersion));
          const corePosition=before.top?.findIndex((row,i)=>row.core?.length && currentVersions.has(hitVersion(previous[i])))??-1;
          const lostTitle=lostPrimaryTitle(corePosition,after,newKeys,primaryKeys);
          const searchable=['complete','partial'].includes(pass.coverage.index) || ['complete','partial'].includes(pass.coverage.spotlight);
          if(!searchable && !changes.newSnippet && !progress.strongerTitle){
            feedback.stop='sources_unavailable';
            break;
          }
          const noGain=previous.length>0 && !changes.unresolved && !gainedPhrase && (!gainedFile || corePosition>=0);
          if(progress.strongerTitle){
            const restored=retainedOrder(previous,files,groups,query,tried,primary);
            if(restored && differentOrder(restored,files,4)){
              // Both orders use the same live evidence and clue indices; the
              // reviewer sees anonymous rows, never the local file identities.
              const evidence=evidenceFor(restored,probes,groups);
              alternative={files:restored,evidence,comparison:{previousRound,previousTop:evidence.top??[]},
                protect:lostTitle && !progress.coverageImproved};
            }
          } else if(!progress.coverageImproved && (lostTitle || !changes.newSnippet && (noGain || changes.stableTitles))){
            // Stable leaders may have changed places and gained useful tail
            // results. Keep the actual latest ranking in this case.
            const restored=lostTitle || !changes.stableTitles ? retainedOrder(previous,files,groups,query,tried,primary) : undefined;
            if(restored && differentOrder(restored,files)) adoptPrevious(restored,previousRound);
            const adopted=adoptedRound===previousRound ? evidenceFor(files,probes,groups) : after;
            if(needsLeaderCheck(adopted)){
              before=adopted;
              continue;
            }
            feedback.stop='no_gain';
            break;
          }
          before=after;
          feedback.stop='limit';
        }
      } catch {
        signal.throwIfAborted();
        if(alternative?.protect) adoptPrevious(alternative.files,alternative.comparison.previousRound);
        feedback.stop=feedbackDeadline.aborted?'budget':'review_unavailable';
      }
      if(adoptedRound<rounds.length) feedback.retained_round=adoptedRound;
    }
    rounds[rounds.length-1].duration_ms=Math.round(performance.now()-roundStarted);
  }
  signal.throwIfAborted();
  const indexed=await baseline;
  const other=body.source==='all' && Array.isArray(indexed?.results) ? indexed.results.filter(hit=>hit.kind!=='file') : [];
  const results=interleave(files.map(withVerification),other,indexed?.results?.[0]?.kind==='file' || !other.length);
  const coverage:FileSearchCoverage={spotlight:combinedCoverage(coverageHistory,'spotlight'),
    index:combinedCoverage(coverageHistory,'index')};
  const incomplete=['partial','unavailable'].includes(coverage.index) || coverage.spotlight==='partial' || coverage.spotlight==='unavailable';
  let message='已完成的搜索范围内没有匹配候选。可以补充文件类型、原文或另一种语言的写法。';
  if(results.length) message=incomplete?'以下候选来自已检查的范围，本轮覆盖有限。':'找到以下候选，可结合来源和匹配依据继续缩小范围。';
  else if(incomplete) message='本轮覆盖有限，已检查的范围内没有找到匹配候选。';
  if(imagePlan){
    const documentRound=feedback?.rounds.find(r=>r.embedded_search);
    const counts=summarizeSignatureImages(imagePlan.person,files.filter(hit=>!hit.embedded_signature),languages);
    let documentMessage='';
    if(documentRound?.embedded_search){
      const checked=documentRound.embedded_search.inspected;
      const docs=files.filter(hit=>hit.embedded_signature);
      const located=docs.filter(hit=>hit.embedded_signature?.level==='signature_image_clue').length;
      documentMessage='已检查 '+checked+' 份 PDF 或 Word 文档。';
      if(located) documentMessage+='其中 '+located+' 份有可定位的签名图像线索，可打开原文核对。';
      else if(docs.length) documentMessage+='有 '+docs.length+' 份相关文档，尚未定位到与姓名关联的签名图像。';
      else documentMessage+='在已检查范围内没有找到可定位的签名图像。';
      message=(counts.paired?'':'未找到同时有姓名和签名线索的独立图片。')+documentMessage;
    }else if(counts.paired) message='有 '+counts.paired+' 张图片的文件名或所在目录同时含姓名和签名线索。';
    else if(counts.exactInk) message='有 '+counts.exactInk+' 张图片的文件名或目录含完整姓名，图中也有签名样笔画。请打开候选确认是否是'+imagePlan.person+'的签名。';
    else if(counts.aliasInk) message='有 '+counts.aliasInk+' 张图片以同姓称呼命名或位于相应目录，外观也符合签名的常见特征。请打开候选确认是否是'+imagePlan.person+'的签名。';
    else if(files.length) message='找到 '+files.length+' 张候选图片，尚缺同一图片上的姓名和签名用途线索。';
    else message='在已检查的图片文件名和目录中没有找到合适候选。';
    if(counts.languages){
      const labels=counts.languages;
      const status=labels.requested.map(lang=>{
        const name=lang==='zh'?'中文签名':'英文签名';
        return labels[lang] ? name+'有 '+labels[lang]+' 张候选图片' : name+'尚未找到有明确标注的图片';
      });
      message='按文件名和目录中的姓名、签名用途和语种标注，'+status.join('，')+'。'+documentMessage+
        (files.length?'请打开候选核对实际签名。':'');
    }
    const imageRound=feedback?.rounds.filter(r=>r.image_diagnostics).at(-1);
    const imageDiagnostics=imageRound?.image_diagnostics;
    if(imageDiagnostics && !imageRound?.image_ranking?.retained){
      if(imageDiagnostics.scopedUntypedImageNames)
        message+='索引中另有 '+imageDiagnostics.scopedUntypedImageNames+' 个名称和图像扩展名命中，但 Spotlight 没有将其标记为图片。';
      else if(imageDiagnostics.roots.byRoot?.some(root=>root.state==='accepted' && root.scopedIndexedItems===0))
        message+='部分目录在 Spotlight 中没有可见索引条目。';
      else if(imageRound?.coverage.spotlight==='complete' && !imageDiagnostics.filenameHits && !imageDiagnostics.subtreeHits && !imageDiagnostics.folderHits &&
        !imageDiagnostics.errors && !imageDiagnostics.capped && !imageDiagnostics.timedOut && !imageDiagnostics.aliasSearch?.filenameHits && !imageDiagnostics.aliasSearch?.folderHits && imageDiagnostics.roots.accepted>0)
        message+='该轮在可用目录的 Spotlight 索引中没有图片名或目录名命中。';
      else if(imageDiagnostics.filenameHits || imageDiagnostics.subtreeHits)
        message+='Spotlight 返回过原始图片路径，经过文件检查和排序后没有保留候选。';
    }
    if(incomplete) message+='本轮仅覆盖了部分搜索范围。';
    if(feedback?.stop==='review_unavailable') message+='DSH 未能完成候选评估。';
  }
  const verdict=usage.at(-1);
  if(feedback?.stop==='satisfied' && verdict?.purpose==='assess_leader_result' && verdict.model_verdict?.reason==='specific_match' &&
    files[0] && verifications.get(hitVersion(files[0]))?.status==='matched'){
    message='首位 PDF 的题名命中主题，正文已核实限定词。DSH 已按明确匹配停止搜索。'+(incomplete?'其他候选仅覆盖已检查的范围。':'');
  }
  if(feedback?.stop==='sources_unavailable'){
    const last=feedback.rounds.at(-1)!;
    message='第 '+last.round+' 轮搜索来源不可用。'+(last.spotlight_reason??'')+(results.length?'已保留此前的候选。':'');
  }
  return {
    results,duration_ms:Math.round(performance.now()-started),message,warnings:[...warnings],
    used_deepseek:variants.length>0 || workerUsedModel || !!feedback?.rounds.some(r=>r.decision),
    file_search:{...(nativeEnabled && sources.spotlight.backend && {backend:sources.spotlight.backend}),planner:variants.length?'dsh':'local',...(imagePlan && {image_intent:{type:'image',person:imagePlan.person,...(languages.length && {languages})}}),variants,terms:tried,coverage,...(usage.length>0 && {usage}),
      spotlight:coverageHistory.some(r=>r.spotlight==='complete'||r.spotlight==='partial'),...(feedback?{feedback}:{})},
  };
}
