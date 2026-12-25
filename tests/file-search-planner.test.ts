import {afterEach, expect, it, vi} from 'vitest';
import {DeepSeekHarness, type RunResult} from '@deepseek-ai/dsh-sdk-client';
import {once} from 'node:events';
import {createServer, type ServerResponse} from 'node:http';
import {mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createFileSearchPlanner} from '../src/server/file-search-planner.js';
import {fileLeaderQualifierProbes, fileQualifierRetryProbes} from '../src/server/file-search-ranking.js';
import type {FileSearchReviewInput} from '../src/shared/unified-search.js';

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, {recursive: true, force: true});
});
async function temporaryData() {
  const root = await mkdtemp(join(tmpdir(), 'search-planner-fixture-'));
  roots.push(root);
  return root;
}
const connection = {model: 'fixture-model', revision: 'fixture', apiKey: 'synthetic-key', baseUrl: 'http://127.0.0.1:1/anthropic'};
const completed = (finalResponse: string): RunResult =>
  ({finalResponse, finishReason: 'completed', events: [], sessionId: 'fixture', notifications: []});
const weakReview: FileSearchReviewInput = {
  query: '想找有关网格锁定的报告，记不清是哪家研究所。',
  round: 1,
  tried: ['网格锁定', 'grid locking'],
  coverage: {spotlight: 'complete', index: 'partial'},
  evidence: {total: 3, uniqueNames: 2, clues: [
    {term: '网格锁定', titlePhrase: 0, snippetPhrase: 0, indexOnly: 1},
    {term: 'grid locking', titlePhrase: 0, snippetPhrase: 0, indexOnly: 2},
  ]},
};

it('asks DSH for an image type and the exact owner without turning classifiers into file probes',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection});
  const run=vi.spyOn(DeepSeekHarness.prototype,'run'),usage=vi.fn();
  const query='帮我找到一张沈岚的电子签名';
  for(const wrong of ['一张沈岚','别人的姓名','岚','沈岚的电子签名']){
    run.mockResolvedValueOnce(completed(JSON.stringify({type:'image',person:wrong})))
      .mockResolvedValueOnce(completed('{"type":"image","person":"沈岚"}'));
    await expect(planner.planImage!(query,undefined,usage)).resolves.toEqual({type:'image',person:'沈岚',terms:['沈岚']});
    expect(JSON.parse(String(run.mock.calls.at(-1)![0]))).toEqual({query,issue:'invalid_schema'});
    expect(usage.mock.calls.at(-2)![0].expansion_issue).toBe('invalid_schema');
  }
  const longer='找一张沈岚舟的电子签名图片';
  run.mockResolvedValue(completed('{"type":"image","person":"沈岚"}'));
  await expect(planner.planImage!(longer)).rejects.toThrow();
  for(const [description,person] of [['找一张欧阳思远的签名','欧阳思远'],["Find an image of Anne-Marie O’Neill's signature",'Anne-Marie O’Neill']]){
    run.mockResolvedValueOnce(completed(JSON.stringify({type:'image',person})));
    await expect(planner.planImage!(description)).resolves.toEqual({type:'image',person,terms:[person]});
  }
  const before=run.mock.calls.length;
  run.mockResolvedValueOnce(completed('{"type":"image","person":""}'));
  await expect(planner.planImage!('帮我找到一张电子签名图片')).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(before+1);
  const cancel=new AbortController();cancel.abort();const calls=run.mock.calls.length;
  await expect(planner.planImage!(query,cancel.signal)).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(calls);
});

it('reviews image path evidence before authorizing at most one wider image search',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection});
  const run=vi.spyOn(DeepSeekHarness.prototype,'run'),usage=vi.fn();
  const query='帮我找到一张林云的电子签名',person='林云';
  const imageSearch={person,phase:'person' as const,filenamePerson:1,directoryPerson:0,signatureHint:0,paired:0};
  const input:FileSearchReviewInput={query,imageSearch,tried:[person],round:1,coverage:{spotlight:'partial',index:'disabled'},
    evidence:{total:1,uniqueNames:1,clues:[]}};
  const answer=(d:object)=>run.mockResolvedValueOnce(completed(JSON.stringify(d)));
  const retry={action:'retry',reason:'weak_matches',terms:['签名','signature']};
  const specific={action:'stop',reason:'specific_match',terms:[]},stop={...specific,reason:'exhausted'};
  answer(retry); await expect(planner.review!(input,undefined,usage)).resolves.toEqual(retry);
  expect(JSON.parse(String(run.mock.calls.at(-1)![0]))).toEqual({query,type:'image',imageSearch,total:1,spotlight:'partial'});
  expect(usage.mock.calls[0][0].model_verdict).toEqual({action:'retry',reason:'weak_matches'});
  answer(specific); await expect(planner.review!(input)).resolves.toEqual({...specific,reason:'weak_matches'});
  answer(specific); await expect(planner.review!({...input,imageSearch:{...imageSearch,signatureHint:1,paired:1}})).resolves.toEqual(specific);
  const widened={...input,round:2,imageSearch:{...imageSearch,phase:'widen' as const}};
  answer(stop); await expect(planner.review!(widened)).resolves.toEqual(stop);
  answer(retry); await expect(planner.review!(widened)).rejects.toThrow();
  const count=run.mock.calls.length;
  await expect(planner.review!({...input,imageSearch:{...imageSearch,person:'不是原句姓名'}})).rejects.toThrow();
  await expect(planner.review!({...input,imageSearch:{...imageSearch,paired:1}})).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(count);
});

it('requires an explicit in-scope DSH decision to inspect embedded signatures',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection});
  const run=vi.spyOn(DeepSeekHarness.prototype,'run'),usage=vi.fn();
  const query='找一张夏青的电子签名图片',person='夏青';
  const counts={person,phase:'person' as const,filenamePerson:1,directoryPerson:0,signatureHint:0,paired:0};
  const imageSearch={...counts,embeddedAvailable:true,indexDiagnostics:{file:'/test/private/container.docx'}};
  const input={query,imageSearch,tried:[person],round:1,coverage:weakReview.coverage,evidence:{total:1,uniqueNames:1,clues:[]}};
  const choice={action:'inspect_documents',reason:'weak_matches',terms:[]};
  const wider={action:'retry',reason:'weak_matches',terms:['签名']};
  const stop={action:'stop',reason:'exhausted',terms:[]};
  for (const selected of [stop,wider,choice]) {
    run.mockResolvedValueOnce(completed(JSON.stringify(selected)));
    await expect(planner.review!(input,undefined,usage)).resolves.toEqual(selected);
    expect(usage.mock.calls.at(-1)![0].model_verdict).toEqual({action:selected.action,reason:selected.reason});
  }
  expect(JSON.parse(String(run.mock.calls.at(-1)![0]))).toEqual({query,type:'image',imageSearch:{...counts,embeddedAvailable:true},total:1,spotlight:'complete'});
  const widened={...input,round:2,imageSearch:{...imageSearch,phase:'widen' as const}};
  run.mockResolvedValue(completed(JSON.stringify(choice)));
  await expect(planner.review!(widened)).resolves.toEqual(choice);
  for (const unsupported of [weakReview,{...input,imageSearch:counts},{...input,imageSearch:{...imageSearch,signatureHint:1,paired:1}}]) {
    await expect(planner.review!(unsupported,undefined,usage)).rejects.toThrow('评估动作无效');
    expect(usage.mock.calls.at(-1)![0].review_issue).toBe('invalid_image_verdict');
  }
  for (const restriction of ['只要独立图片','不要查 PDF、Word','do not inspect Word documents','standalone pictures only']) {
    await expect(planner.review!({...input,query:query+'，'+restriction},undefined,usage)).rejects.toThrow('评估动作无效');
    expect(JSON.parse(String(run.mock.calls.at(-1)![0])).imageSearch.embeddedAvailable).toBe(false);
  }
  run.mockResolvedValueOnce(completed(JSON.stringify({...choice,terms:['private.docx']})));
  await expect(planner.review!(input,undefined,usage)).rejects.toThrow('评估动作无效');
  expect(usage.mock.calls.at(-1)![0].review_issue).toBe('invalid_image_verdict');
  expect(run).toHaveBeenCalledTimes(12);
});

const genericSignatureRound:FileSearchReviewInput={
  query:'找一张夏青的电子签名图片',round:2,tried:['夏青','签名','signature'],coverage:{spotlight:'partial',index:'disabled'},
  imageSearch:{person:'夏青',phase:'widen',filenamePerson:0,directoryPerson:0,signatureHint:1,paired:0,embeddedAvailable:true},
  evidence:{total:1,uniqueNames:1,clues:[]},
};

it('keeps signature language modifiers out of the owner and never invents a translated name',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection});
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  for (const [query,wrong] of [['请找一下夏青中英文电子签名','夏青中英文'],['帮我找到夏青的中文和英文签名','夏青的中文'],
    ['找一下夏青的中英文签名','Xia Qing'],['找一下夏青的中文和英文签名','中文']]) {
    const result=(person:string)=>completed(JSON.stringify({type:'image',person}));
    run.mockResolvedValueOnce(result(wrong)).mockResolvedValueOnce(result('夏青'));
    await expect(planner.planImage!(query)).resolves.toEqual({type:'image',person:'夏青',terms:['夏青']});
    expect(JSON.parse(String(run.mock.calls.at(-1)![0]))).toEqual({query,issue:'invalid_schema'});
  }
  for (const [query,person] of [['Find Alex English’s signature image','Alex English'],['找一张沈英文的签名','沈英文']]) {
    run.mockResolvedValueOnce(completed(JSON.stringify({type:'image',person})));
    await expect(planner.planImage!(query)).resolves.toEqual({type:'image',person,terms:[person]});
    const input:FileSearchReviewInput={query,round:1,tried:[person],coverage:genericSignatureRound.coverage,
      evidence:{total:1,uniqueNames:1,clues:[]},imageSearch:{person,phase:'person',filenamePerson:1,directoryPerson:0,signatureHint:1,paired:1}};
    const verdict={action:'stop',reason:'specific_match',terms:[]};
    run.mockResolvedValueOnce(completed(JSON.stringify(verdict)));
    await expect(planner.review!(input)).resolves.toEqual(verdict);
  }
});

it('requires scope-complete labeled candidates, and revises an unsupported verdict to a targeted language retry',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection}),usage=vi.fn();
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  const query='找一下夏青的中英文电子签名', counts={person:'夏青',phase:'person' as const,filenamePerson:1,directoryPerson:0,
    paired:1,signatureHint:1,embeddedAvailable:true};
  const input:FileSearchReviewInput={query,round:1,tried:['夏青'],imageSearch:{...counts,languages:{requested:['zh','en'],zh:1,en:0}},
    evidence:{total:1,uniqueNames:1,clues:[]},coverage:genericSignatureRound.coverage};
  const specific={action:'stop',reason:'specific_match',terms:[]},retry={action:'retry',reason:'weak_matches',terms:['English signature']};
  const exhausted={...specific,reason:'exhausted'},confirm={...specific,reason:'candidate_confirmation'};
  const inspect={action:'inspect_documents',reason:'weak_matches',terms:[]};
  const answer=(d:object)=>run.mockResolvedValueOnce(completed(JSON.stringify(d)));
  for (const wrong of [specific,{...retry,terms:['签名']},{...retry,terms:['中文签名','英文签名']}]) {
    answer(wrong);answer(retry);
    await expect(planner.review!(input,undefined,usage)).resolves.toEqual(retry);
    const [first,last]=usage.mock.calls.slice(-2).map(([x])=>x);
    expect(first).toMatchObject({model_verdict:{action:wrong.action,reason:wrong.reason},image_verdict_issue:'action_not_allowed'});
    expect(last).toMatchObject({model_verdict:{action:'retry',reason:'weak_matches'}});
    expect(JSON.parse(String(run.mock.calls.at(-1)![0])).imageSearch.languages).toEqual({requested:['zh','en'],zh:1,en:0});
  }
  for (const verdict of [inspect,confirm,exhausted]) {
    answer(verdict); await expect(planner.review!(input)).resolves.toEqual(verdict);
  }
  const complete={...input,imageSearch:{...input.imageSearch!,languages:{requested:['zh','en'] as ('zh'|'en')[],zh:1,en:1}}};
  answer(specific); await expect(planner.review!(complete)).resolves.toEqual(specific);
  const before=run.mock.calls.length;
  for (const languages of [undefined,{requested:['zh'] as const,zh:1,en:0},{requested:['zh','zh'] as const,zh:1,en:0},
    {requested:['zh','en'] as const,zh:2,en:0}]) {
    await expect(planner.review!({...input,imageSearch:{...counts,languages:languages&&{...languages,requested:[...languages.requested]}}})).rejects.toThrow('输入格式无效');
  }
  expect(run).toHaveBeenCalledTimes(before);
});

it('allows further review of unresolved ink and localized documents without assigning either a language',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection}),usage=vi.fn();
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  const image:NonNullable<FileSearchReviewInput['imageSearch']>={person:'夏青',phase:'person',filenamePerson:0,directoryPerson:0,signatureHint:0,paired:0,
    aliasInk:1,languages:{requested:['zh','en'],zh:0,en:0},embeddedAvailable:true};
  const input:FileSearchReviewInput={query:'找夏青的中英文电子签名',round:1,tried:['夏青'],imageSearch:image,
    evidence:{total:1,uniqueNames:1,clues:[]},coverage:genericSignatureRound.coverage};
  const confirm={action:'stop',reason:'candidate_confirmation',terms:[]},specific={...confirm,reason:'specific_match'};
  const retry={action:'retry',reason:'weak_matches',terms:['中文签名','英文签名']},inspect={action:'inspect_documents',reason:'ambiguous',terms:[]};
  const answer=(d:object)=>run.mockResolvedValueOnce(completed(JSON.stringify(d)));
  answer({...retry,terms:['English signature']});answer(retry);
  await expect(planner.review!(input,undefined,usage)).resolves.toEqual(retry);
  expect(usage.mock.calls.at(-2)![0].image_verdict_issue).toBe('action_not_allowed');
  const widened={...input,round:2,imageSearch:{...image,phase:'widen' as const}};
  answer(inspect); await expect(planner.review!(widened)).resolves.toEqual(inspect);
  answer(inspect); await expect(planner.review!({...widened,query:input.query+'，不要查 Word'})).rejects.toThrow('评估动作无效');
  answer(inspect); await expect(planner.review!({...widened,query:input.query+'，只要中英文签名图片'})).rejects.toThrow('评估动作无效');
  const final={...widened,round:3,imageSearch:{...widened.imageSearch,aliasInk:0},
    embeddedSearch:{checked:2,candidateCount:1,localized:1,limited:0,privateText:'private synthetic document'}};
  answer(specific);answer(confirm); await expect(planner.review!(final,undefined,usage)).resolves.toEqual(confirm);
  const payload=String(run.mock.calls.at(-1)![0]);
  expect(JSON.parse(payload).imageSearch.languages).toEqual(image.languages);
  expect(payload).not.toContain('private synthetic document');
  const exhausted={...confirm,reason:'exhausted'};
  answer(confirm);answer(exhausted);
  await expect(planner.review!({...final,embeddedSearch:{...final.embeddedSearch,localized:0}})).resolves.toEqual(exhausted);
});

it('hands standalone alias-and-ink images to the user on the first round without sharing aliases or pixels',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection}),usage=vi.fn();
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  const choice={action:'stop',reason:'candidate_confirmation',terms:[]};
  const counts={person:'周宁',phase:'person' as const,filenamePerson:0,directoryPerson:0,signatureHint:0,paired:0,aliasInk:1};
  const input={query:'找一张周宁的电子签名',round:1,tried:['周宁'],coverage:genericSignatureRound.coverage,
    imageSearch:{...counts,embeddedAvailable:true,aliases:['private-test-label'],pixels:'fixture-private-data'},
    evidence:{total:2,uniqueNames:2,clues:[]}};
  run.mockResolvedValue(completed(JSON.stringify(choice)));
  await expect(planner.review!(input,undefined,usage)).resolves.toEqual(choice);
  expect(JSON.parse(String(run.mock.calls.at(-1)![0]))).toEqual({query:input.query,type:'image',imageSearch:{...counts,embeddedAvailable:false},total:2,spotlight:'partial'});
  expect(usage.mock.calls[0][0].model_verdict).toEqual({action:'stop',reason:'candidate_confirmation'});
  for (const wrong of [{...choice,reason:'specific_match'},{...choice,reason:'exhausted'},
    {action:'retry',reason:'weak_matches',terms:['签名']},{action:'inspect_documents',reason:'weak_matches',terms:[]}]) {
    run.mockResolvedValueOnce(completed(JSON.stringify(wrong)));
    await expect(planner.review!(input,undefined,usage)).resolves.toEqual(choice);
    const [initial,corrected]=usage.mock.calls.slice(-2).map(([receipt])=>receipt);
    expect(initial).toMatchObject({model_verdict:{action:wrong.action,reason:wrong.reason},image_verdict_issue:'action_not_allowed'});
    expect(corrected.model_verdict).toEqual({action:'stop',reason:choice.reason});
  }
  expect(run).toHaveBeenCalledTimes(9);
  for (const aliasInk of [-1,1.5,3])
    await expect(planner.review!({...input,imageSearch:{...counts,aliasInk}})).rejects.toThrow('输入格式无效');
  expect(run).toHaveBeenCalledTimes(9);
});

it('requires an actual alias-and-ink count for confirmation and gives fully paired images precedence',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection}),usage=vi.fn();
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  const confirm={action:'stop',reason:'candidate_confirmation',terms:[]};
  const exhausted={...confirm,reason:'exhausted'},specific={...confirm,reason:'specific_match'};
  const image=genericSignatureRound.imageSearch!;
  const check=async(input:FileSearchReviewInput,expected:typeof confirm)=>{
    run.mockResolvedValueOnce(completed(JSON.stringify(confirm))).mockResolvedValueOnce(completed(JSON.stringify(expected)));
    await expect(planner.review!(input,undefined,usage)).resolves.toEqual(expected);
    expect(usage.mock.calls.at(-1)![0].model_verdict).toEqual({action:'stop',reason:expected.reason});
  };
  await check({...genericSignatureRound,imageSearch:{...image,aliasInk:0}},exhausted);
  await check({...genericSignatureRound,evidence:{total:2,uniqueNames:2,clues:[]},imageSearch:{...image,filenamePerson:1,paired:1,aliasInk:1}},specific);
  await check({...genericSignatureRound,round:3,imageSearch:{...image,aliasInk:1},
    embeddedSearch:{checked:1,candidateCount:1,localized:0,limited:0}},exhausted);
  run.mockResolvedValue(completed(JSON.stringify(specific)));
  await expect(planner.review!({...genericSignatureRound,imageSearch:{...image,aliasInk:1}},undefined,usage)).rejects.toThrow('评估动作无效');
  expect(usage.mock.calls.slice(-2).every(([r])=>r.image_verdict_issue==='action_not_allowed')).toBe(true);
  expect(run).toHaveBeenCalledTimes(8);
  run.mockResolvedValueOnce(completed(JSON.stringify(confirm)));
  await expect(planner.review!(weakReview)).rejects.toThrow('评估动作无效');
  expect(run).toHaveBeenCalledTimes(9);
});

it('requires user confirmation for exact-name ink evidence alone or with a separate alias candidate',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection}),usage=vi.fn();
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  const confirm={action:'stop',reason:'candidate_confirmation',terms:[]};
  const counts={person:'夏青',phase:'person' as const,filenamePerson:1,directoryPerson:0,signatureHint:0,paired:0,exactInk:1};
  const round={...genericSignatureRound,round:1,tried:['夏青'],evidence:{total:2,uniqueNames:2,clues:[]}};
  for (const imageSearch of [counts,{...counts,aliasInk:1},{...counts,filenamePerson:0,directoryPerson:1}]) {
    run.mockResolvedValueOnce(completed(JSON.stringify({...confirm,reason:'specific_match'}))).mockResolvedValueOnce(completed(JSON.stringify(confirm)));
    await expect(planner.review!({...round,imageSearch},undefined,usage)).resolves.toEqual(confirm);
    const first=JSON.parse(String(run.mock.calls.at(-2)![0]));
    expect(first.imageSearch).toEqual(imageSearch);
    expect(usage.mock.calls.at(-1)![0].model_verdict).toEqual({action:'stop',reason:'candidate_confirmation'});
  }
  for (const impossible of [{...counts,filenamePerson:0},{...counts,aliasInk:2},{...counts,exactInk:3}])
    await expect(planner.review!({...round,imageSearch:impossible})).rejects.toThrow('输入格式无效');
  expect(run).toHaveBeenCalledTimes(6);
});

it('accepts an explicit scoped document choice with omitted fixed fields and preserves the actual verdict',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection}),usage=vi.fn();
  const run=vi.spyOn(DeepSeekHarness.prototype,'run'),inspect={action:'inspect_documents',reason:'weak_matches',terms:[]};
  for (const raw of [{action:'inspect_documents'},{action:'inspect_documents',reason:'weak_matches'},{action:'inspect_documents',terms:[]}]) {
    run.mockResolvedValueOnce(completed('```json\n'+JSON.stringify(raw)+'\n```'));
    await expect(planner.review!(genericSignatureRound,undefined,usage)).resolves.toEqual(inspect);
    const receipt=usage.mock.calls.at(-1)![0];
    if (raw.reason) expect(receipt.model_verdict).toEqual({action:raw.action,reason:raw.reason});
    else {expect(receipt.model_action).toBe(raw.action);expect(receipt.model_verdict).toBeUndefined();}
    expect(receipt.review_issue).toBeUndefined();
  }
  expect(run).toHaveBeenCalledTimes(3);
});

it('repairs a malformed second-round review once, using only the current anonymous scope',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection}),usage=vi.fn();
  const run=vi.spyOn(DeepSeekHarness.prototype,'run');
  const stop={action:'stop',reason:'exhausted',terms:[]},inspect={action:'inspect_documents',reason:'weak_matches',terms:[]};
  const raw={action:'inspect_documents',reason:'exhausted',terms:[]};
  for (const [initial,choice,issue] of [['malformed private fixture: local-drawing.png',stop,'invalid_json'],[JSON.stringify(raw),inspect,'invalid_shape']] as const){
    run.mockResolvedValueOnce(completed(initial)).mockResolvedValueOnce(completed(JSON.stringify(choice)));
    await expect(planner.review!(genericSignatureRound,undefined,usage)).resolves.toEqual(choice);
    const [first,second]=usage.mock.calls.slice(-2).map(([value])=>value);
    expect(first).toMatchObject({review_issue:'invalid_image_verdict',image_verdict_issue:issue});
    if (issue==='invalid_json') expect(first.model_verdict).toBeUndefined();
    else expect(first.model_verdict).toEqual({action:'inspect_documents',reason:'exhausted'});
    expect(second.model_verdict).toEqual({action:choice.action,reason:choice.reason});
    const payload=JSON.parse(String(run.mock.calls.at(-1)![0]));
    expect(payload).toEqual({...JSON.parse(String(run.mock.calls.at(-2)![0])),review_issue:issue});
    expect(JSON.stringify(payload)).not.toContain('local-drawing.png');
  }
  run.mockResolvedValueOnce(completed('not JSON')).mockResolvedValueOnce(completed('{"action":"try_documents"}'));
  await expect(planner.review!(genericSignatureRound,undefined,usage)).rejects.toThrow('评估动作无效');
  for (const invalid of [{...inspect,terms:['private-only-label']},{...inspect,explanation:'private-only-label'},
    {action:'retry',reason:'weak_matches',terms:['private-only-label']}]) {
    run.mockResolvedValueOnce(completed(JSON.stringify(invalid))).mockResolvedValueOnce(completed(JSON.stringify(stop)));
    await expect(planner.review!(genericSignatureRound,undefined,usage)).resolves.toEqual(stop);
    expect(usage.mock.calls.at(-2)![0].image_verdict_issue).toBe('action_not_allowed');
    expect(String(run.mock.calls.at(-1)![0])).not.toContain('private-only-label');
  }
  const restricted={...genericSignatureRound,query:genericSignatureRound.query+'，不要查 Word'};
  run.mockResolvedValueOnce(completed('{}')).mockResolvedValueOnce(completed('{"action":"inspect_documents"}'));
  await expect(planner.review!(restricted,undefined,usage)).rejects.toThrow('评估动作无效');
  expect(usage.mock.calls.at(-1)![0]).toMatchObject({model_action:'inspect_documents',image_verdict_issue:'action_not_allowed'});
  expect(JSON.parse(String(run.mock.calls.at(-1)![0])).imageSearch.embeddedAvailable).toBe(false);
  expect(run).toHaveBeenCalledTimes(14);
  expect(usage).toHaveBeenCalledTimes(14);
});

it('limits the final embedded review to counts and requires signer-localized evidence for a specific match',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection});
  const run=vi.spyOn(DeepSeekHarness.prototype,'run'),usage=vi.fn();
  const query='帮我找一张夏青的签名图片',person='夏青';
  const imageSearch={person,phase:'widen' as const,filenamePerson:0,directoryPerson:0,signatureHint:5,paired:0,embeddedAvailable:true};
  const embeddedSearch={checked:3,candidateCount:1,localized:1,limited:1,rawText:'fixture-private-signature-note'};
  const input={query,imageSearch,embeddedSearch,round:3,tried:[person,'签名'],coverage:weakReview.coverage,evidence:{total:1,uniqueNames:1,clues:[]}};
  const specific={action:'stop',reason:'specific_match',terms:[]},exhausted={...specific,reason:'exhausted'};
  run.mockResolvedValue(completed(JSON.stringify(specific)));
  await expect(planner.review!(input)).resolves.toEqual(specific);
  expect(JSON.parse(String(run.mock.calls.at(-1)![0]))).toEqual({query,type:'image',embeddedSearch:{checked:3,candidateCount:1,localized:1,limited:1}});
  await expect(planner.review!({...input,embeddedSearch:{...embeddedSearch,localized:0}},undefined,usage)).resolves.toEqual(exhausted);
  expect(usage.mock.calls.at(-1)![0].model_verdict).toEqual({action:'stop',reason:'specific_match'});
  run.mockResolvedValueOnce(completed(JSON.stringify(exhausted)));
  await expect(planner.review!({...input,round:2,imageSearch:{...imageSearch,phase:'person'}})).resolves.toEqual(exhausted);
  run.mockResolvedValueOnce(completed(JSON.stringify(exhausted)));
  const skipped={checked:0,candidateCount:0,localized:0,limited:1};
  await expect(planner.review!({...input,embeddedSearch:skipped,evidence:{total:0,uniqueNames:0,clues:[]}})).resolves.toEqual(exhausted);
  for (const action of [{action:'inspect_documents',reason:'ambiguous',terms:[]},{action:'retry',reason:'weak_matches',terms:['签字']}]) {
    run.mockResolvedValueOnce(completed(JSON.stringify(action)));
    await expect(planner.review!(input,undefined,usage)).rejects.toThrow('评估动作无效');
    expect(usage.mock.calls.at(-1)![0].review_issue).toBe('invalid_image_verdict');
  }
  for (const invalid of [{...input,round:2},{...input,imageSearch:undefined},{...input,embeddedSearch:{...embeddedSearch,localized:2}},
    {...input,embeddedSearch:{...embeddedSearch,candidateCount:2}},{...input,embeddedSearch:{...embeddedSearch,checked:0}}]) {
    await expect(planner.review!(invalid)).rejects.toThrow('输入格式无效');
  }
  expect(run).toHaveBeenCalledTimes(6);
});

function reply(res: ServerResponse, model: string, output: unknown) {
  res.writeHead(200, {'Content-Type': 'text/event-stream'});
  function event(type: string, data: Record<string, unknown> = {}) {
    res.write('event: ' + type + '\ndata: ' + JSON.stringify({type, ...data}) + '\n\n');
  }
  event('message_start', {message: {id: 'msg_fixture', type: 'message', role: 'assistant', model,
    content: [], stop_reason: null, stop_sequence: null, usage: {input_tokens: 12, output_tokens: 0}}});
  event('content_block_start', {index: 0, content_block: {type: 'text', text: ''}});
  event('content_block_delta', {index: 0, delta: {type: 'text_delta', text: JSON.stringify(output)}});
  event('content_block_stop', {index: 0});
  event('message_delta', {delta: {stop_reason: 'end_turn', stop_sequence: null}, usage: {output_tokens: 12}});
  event('message_stop');
  res.end();
}

it('runs the installed DSH with just the query and zero model tools in either language', async () => {
  const dataDir = await temporaryData();
  await writeFile(join(dataDir, 'private-fixture-file.txt'), 'synthetic content that the provider must never see');
  const examples = [
    {query: '帮我找描述红树林复育 C++/v2 的资料', terms: ['红树林复育', 'mangrove restoration', 'C++/v2']},
    {query: '/find "Q7+[draft]" papers on noctilucent clouds', terms: ['Q7+[draft]', 'noctilucent clouds', '夜光云']},
    {query: '想找用遥感研究红树林复育的论文，好像是北岭大学的。', terms: ['mangrove restoration', 'remote sensing of mangrove restoration', '红树林复育'], structured: {
      readings: [{zh: ['红树林复育'], en: ['mangrove restoration', 'remote sensing of mangrove restoration']}], sources: ['北岭大学'],
    }},
    {query: '以前提过网格锁定，记不清是做薄壳还是绘图。', terms: ['thin shell locking', 'grid snapping',
      'mesh locking in thin shells', 'grid snapping in editors', 'mesh locking', '薄壳网格锁定', '网格吸附'], structured: {
      pivots: [{part: '锁定', meanings: ['mesh locking（薄壳力学）', 'grid snapping']},
        {part: '网格', meanings: ['mesh', 'grid']}, {part: '壳', meanings: ['shell', 'enclosure']}],
      readings: [{field: '力学', en: ['mesh locking in thin shells', 'thin shell locking'], zh: ['薄壳网格锁定']},
        {field: '绘图', en: ['grid snapping in editors', 'grid snapping'], zh: ['网格吸附']}],
    }},
    {query: 'alpha prime修正的弦宇宙学、', prioritized: ['α′修正的弦宇宙学', 'string cosmology'], terms: ['α′修正的弦宇宙学', 'string cosmology', 'α′ string cosmology',
      '弦理论中的α′修正', 'alpha prime corrections', 'alpha prime', 'string cosmology with α′ corrections',
      'α′ corrections in string theory', 'α′ corrections', 'α′修正弦宇宙学', 'α′修正'], structured: {
      readings: [
        {field: '宇宙学', en: ['string cosmology with α′ corrections', 'α′ string cosmology'], zh: ['α′修正的弦宇宙学', 'α′修正弦宇宙学']},
        {field: '理论', en: ['α′ corrections in string theory', 'alpha prime corrections'], zh: ['弦理论中的α′修正', 'α′修正']},
      ],
      pivots: [{part: '修正', meanings: ['α′ corrections', 'adjustment']}], literals: ['alpha prime'],
    }},
  ];
  type Wire = {model: string; tools?: unknown[]; system: unknown; messages: {role: string; content: {type: string; text: string}[]}[]};
  const requests: Wire[] = [];
  const provider = createServer(async (req, res) => {
    try {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw) as Wire;
      const example = examples[requests.length];
      requests.push(body);
      reply(res, body.model, example.structured ?? {terms: example.terms});
    } catch { res.writeHead(500).end(); }
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    const {port} = provider.address() as {port: number};
    const planner = createFileSearchPlanner({dataDir, connection: () => ({...connection, baseUrl: `http://127.0.0.1:${port}/anthropic`})});
    for (const example of examples) {
      const terms = await planner(example.query);
      if (example.prioritized) {
        expect(terms.slice(0, example.prioritized.length)).toEqual(example.prioritized);
        expect(new Set(terms)).toEqual(new Set(example.terms));
      } else expect(terms).toEqual(example.terms);
    }
    expect(requests).toHaveLength(examples.length);
    for (const [i, request] of requests.entries()) {
      expect(request.model).toBe(connection.model);
      expect(request.tools ?? []).toEqual([]);
      expect(Object.keys(request).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'system', 'thinking']);
      expect(Buffer.byteLength(JSON.stringify(request.system))).toBeLessThan(1600);
      expect(request.messages).toHaveLength(1);
      expect(request.messages[0].role).toBe('user');
      expect(request.messages[0].content.map(block => block.text)).toEqual([JSON.stringify({query: examples[i].query})]);
      const input = JSON.stringify(request);
      expect(input).not.toContain(dataDir);
      expect(input).not.toContain('private-fixture-file');
      expect(input).not.toContain('synthetic content');
      expect(input).not.toContain(connection.apiKey);
    }
    expect(await readdir(join(dataDir, 'file-search-harness'))).toEqual([]);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
}, 40_000);

it('sends only aggregate review evidence through a real tool-free SDK request', async () => {
  const dataDir = await temporaryData();
  const inputs: unknown[] = [];
  const proposed = {action: 'retry', reason: 'ambiguous', terms: ['GRID LOCKING', 'mesh locking', 'paper', 'grid snapping', 'Mesh locking']};
  const stop = {action: 'stop', reason: 'specific_match', terms: []};
  const provider = createServer(async (req, res) => {
    let raw = '';
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    inputs.push(body);
    reply(res, body.model, inputs.length === 1 ? proposed : inputs.length === 2 ? stop : {...stop, ranking: 'previous'});
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  try {
    const {port} = provider.address() as {port: number};
    const planner = createFileSearchPlanner({dataDir, connection: () => ({...connection, baseUrl: `http://127.0.0.1:${port}/anthropic`})});
    const privateMarker = 'private-fixture-secret';
    const withCandidates = {
      ...weakReview, names: [privateMarker], toJSON: () => privateMarker,
      coverage: {...weakReview.coverage, root: '/' + privateMarker},
      evidence: {...weakReview.evidence, path: '/' + privateMarker,
        clues: weakReview.evidence.clues.map(clue => ({...clue, excerpt: privateMarker}))},
    };
    await expect(planner.review!(withCandidates)).resolves.toEqual({action: 'retry', reason: 'ambiguous', terms: ['mesh locking', 'grid snapping']});
    const top = [{title: [1, 2], core: [1], whole: [1], snippet: [], index: [0], reference: false}];
    const second = {...weakReview, round: 2, tried: [...weakReview.tried, 'mesh locking'], primary: weakReview.tried,
      progress: {compared: 3, retained: 3, strongerTitle: false, coverageImproved: false},
      evidence: {...weakReview.evidence, clues: [weakReview.evidence.clues[0], {...weakReview.evidence.clues[1], titlePhrase: 1},
        {term: 'mesh locking', titlePhrase: 1, snippetPhrase: 0, indexOnly: 0}], top}};
    const withPrivateTop = {...withCandidates, ...second, progress: {...second.progress, samePaths: [privateMarker]},
      evidence: {...second.evidence, top: top.map(candidate => ({
      ...candidate, name: privateMarker, path: '/' + privateMarker, rawTitle: privateMarker, toJSON: () => privateMarker,
    }))}};
    await expect(planner.review!(withPrivateTop)).resolves.toEqual(stop);
    const previousTop = [{title: [0], core: [0], whole: [0], snippet: [], index: [], reference: false}];
    const comparison = {previousRound: 1, previousTop};
    const compared = {...second, comparison};
    const privatePrior = {...compared, comparison: {...comparison, previousPaths: [privateMarker], reason: privateMarker,
      previousTop: previousTop.map(row => ({...row, name: privateMarker, snippetText: privateMarker, toJSON: () => privateMarker}))}};
    await expect(planner.review!(privatePrior)).resolves.toEqual({...stop, ranking: 'previous'});
    const firstBody = {query: weakReview.query, round: 1, coverage: weakReview.coverage, total: 3, uniqueNames: 2,
      clues: [['网格锁定', 0, 0, 1], ['grid locking', 0, 0, 2]]};
    const secondBody = {...firstBody, round: 2, progress: second.progress, primary: [0, 1],
      clues: [firstBody.clues[0], ['grid locking', 1, 0, 2], ['mesh locking', 1]],
      top: [{title: [1, 2], core: [1], whole: [1], index: [0]}]};
    const expected = [firstBody, secondBody, {...secondBody, previousRound: 1, previousTop: [{title: [0], core: [0], whole: [0]}]}];
    expect(inputs).toHaveLength(expected.length);
    for (const [i, rawRequest] of inputs.entries()) {
      const request = rawRequest as Record<string, unknown>;
      expect(Object.keys(request).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'system', 'thinking']);
      expect(request.messages).toEqual([{role: 'user', content: [{type: 'text', text: expect.any(String)}]}]);
      const messages = request.messages as {content: {text: string}[]}[];
      expect(JSON.parse(messages[0].content[0].text)).toEqual(expected[i]);
      expect(JSON.stringify(request)).not.toContain(privateMarker);
      expect(JSON.stringify(request)).not.toContain(dataDir);
      expect(JSON.stringify(request)).not.toContain(connection.apiKey);
      // First-round review has no alternate ranking. Keep that instruction off its wire path.
      const persona = JSON.stringify(request.system);
      expect(persona.includes('previousTop')).toBe(i === 2);
      expect(persona.includes('Stable leaders')).toBe(i > 0);
      expect(persona.includes('Ranked rows')).toBe(i > 0);
      if (i === 0) expect(Buffer.byteLength(persona)).toBeLessThan(1200);
    }
    expect(await readdir(join(dataDir, 'file-search-harness'))).toEqual([]);
  } finally {
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
}, 25_000);

it('packs a mixed-language first round without promoting indexed qualifiers to visible evidence', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValue(completed(JSON.stringify(
    {action: 'retry', reason: 'weak_matches', terms: ['corrected wave transport']})));
  const probes = ['β′修正波输运', 'wave transport', 'beta-prime corrections to wave transport', '波输运', 'beta prime', 'β′', 'transport', 'wave'];
  const counts = [[0, 0, 0], [4, 0, 1], [0, 0, 0], [0, 0, 0], [0, 0, 2], [0, 1, 0], [4, 0, 3], [1, 0, 2]];
  const review: FileSearchReviewInput = {query: 'beta prime修正的波输运、', round: 1, coverage: {spotlight: 'partial', index: 'disabled'},
    tried: probes, primary: probes, evidence: {total: 10, uniqueNames: 9,
      clues: probes.map((term, i) => ({term, titlePhrase: counts[i][0], snippetPhrase: counts[i][1], indexOnly: counts[i][2]})),
      top: [
        {title: [1, 6], core: [1], snippet: [], index: [4], reference: false},
        {title: [1, 6], core: [], snippet: [5], index: [], reference: false},
        {title: [1, 6], snippet: [], index: [], reference: true},
        {title: [1, 6, 7], snippet: [], index: [], reference: false},
      ]}};
  await planner.review!(review);
  const text = String(run.mock.calls[0][0]);
  expect(Buffer.byteLength(text)).toBeLessThan(Buffer.byteLength(JSON.stringify(review)) / 2);
  const body = JSON.parse(text);
  expect(body.primary).toBe('all');
  expect(body.clues).toEqual([[probes[0]], [probes[1], 4, 0, 1], [probes[2]], [probes[3]], [probes[4], 0, 0, 2],
    [probes[5], 0, 1], [probes[6], 4, 0, 3], [probes[7], 1, 0, 2]]);
  expect(body.top).toEqual([{title: [1, 6], core: [1], index: [4]}, {title: [1, 6], core: [], snippet: [5]},
    {title: [1, 6], reference: true}, {title: [1, 6, 7]}]);
  // Older callers may track dispatched probes with no evidence row, including differently cased spellings.
  const extra = ['WAVE TRANSPORT', 'other probe'];
  await planner.review!({...review, tried: [...probes, ...extra], primary: [probes[1], extra[1]]});
  expect(JSON.parse(String(run.mock.calls[1][0]))).toMatchObject({otherTried: extra, primary: [1, probes.length + 1]});
  // Distinct neighbors with identical evidence still count as separate candidates.
  // A matching row below a different candidate must keep its rank.
  const [a, b] = review.evidence.top!;
  await planner.review!({...review, evidence: {...review.evidence, top: [b, a, a, b],
    clues: review.evidence.clues.map(c => ({...c, snippetPhrase: c.snippetPhrase * 2}))}});
  const repeated = JSON.parse(String(run.mock.calls[2][0])).top;
  expect(repeated).toEqual([body.top[1], body.top[0], 'same evidence', body.top[1]]);
});

it('serializes verified page evidence as a flag on one anonymous row',async()=>{
  const planner=createFileSearchPlanner({dataDir:await temporaryData(),connection:()=>connection});
  const run=vi.spyOn(DeepSeekHarness.prototype,'run').mockResolvedValue(completed(JSON.stringify(
    {action:'stop',reason:'specific_match',terms:[]})));
  const term='wave transport';
  const verified={title:[0],core:[0],snippet:[],index:[],reference:false,qualifier:true as const,snippetText:'private sentence'};
  await planner.review!({query:'beta prime修正的波输运',round:1,tried:[term],primary:[term],
    coverage:{spotlight:'complete',index:'disabled'},evidence:{total:2,uniqueNames:2,
      clues:[{term,titlePhrase:2,snippetPhrase:0,indexOnly:0}],top:[verified,{title:[0],snippet:[],index:[],reference:false}]}});
  const sent=String(run.mock.calls[0][0]);
  expect(sent).not.toContain('private sentence');
  expect(JSON.parse(sent).top).toEqual([{title:[0],core:[0],qualifier:true},{title:[0]}]);
});

it('restricts a leader-first decision to the independently grounded probe that DSH chose', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const query = 'beta prime修正的波输运', term = 'β′ 修正', subject = 'wave transport';
  const probes = fileLeaderQualifierProbes(query, term);
  const leaderCheck = {phase: 'ready' as const, term, probes, path: '/private/document.pdf', snippet: 'secret document sentence'};
  const input: FileSearchReviewInput = {query, round: 1, primary: [subject], tried: [subject], coverage: weakReview.coverage,
    evidence: {total: 1, uniqueNames: 1, clues: [{term: subject, titlePhrase: 1, snippetPhrase: 0, indexOnly: 0}],
      top: [{title: [0], core: [0], snippet: [], index: [], reference: false}]}, leaderCheck};
  const verify = {action: 'verify_leader', reason: 'weak_matches', terms: [probes[1]]};
  run.mockResolvedValueOnce(completed(JSON.stringify(verify)));
  await expect(planner.review!(input)).resolves.toEqual(verify);
  const body = JSON.parse(String(run.mock.calls[0][0]));
  expect(body).toEqual({query, subject: [subject], leaderCheck: {phase: 'ready', term, probes}});
  for (const bad of [{...verify, terms: [probes[0] + ' ' + subject]}, {...verify, action: 'retry'}]) {
    run.mockResolvedValueOnce(completed(JSON.stringify(bad)));
    await expect(planner.review!(input)).rejects.toThrow();
  }
  run.mockResolvedValueOnce(completed(JSON.stringify(verify)));
  await expect(planner.review!({...input, leaderCheck: undefined})).rejects.toThrow('DSH');
  const callCount = run.mock.calls.length;
  await expect(planner.review!({...input, leaderCheck: {...leaderCheck, probes: ['/private/document.pdf']}})).rejects.toThrow('输入');
  expect(run).toHaveBeenCalledTimes(callCount);
});

it('reviews bounded leader evidence before authorizing more pages, stopping, or explicitly widening', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const query = 'beta prime修正的波输运', subject = 'wave transport', term = 'β′ 修正';
  const probes = fileLeaderQualifierProbes(query, term).slice(0, 1);
  const row = {title: [0], core: [0], snippet: [], index: [], reference: false};
  const evidence = {total: 3, uniqueNames: 3, clues: [{term: subject, titlePhrase: 2, snippetPhrase: 0, indexOnly: 0}], top: [row, row]};
  const check = {phase: 'checked' as const, term, probes, checkedFrom: 1, checkedThrough: 3, hasMorePages: false, textCoverage: 'bounded_text' as const};
  const input: FileSearchReviewInput = {query, tried: [subject], primary: [subject], round: 1, coverage: weakReview.coverage, evidence, leaderCheck: {...check, otherCandidateRanks: [2]}};
  const stop = {action: 'stop', reason: 'specific_match', terms: []};
  const verify = {action: 'verify_leader', reason: 'weak_matches', terms: probes};
  const widen = {action: 'retry', reason: 'ambiguous', terms: ['wave propagation'], discovery: 'other_files'};
  const answer = (response: object) => run.mockResolvedValueOnce(completed(JSON.stringify(response)));
  answer(stop);
  await expect(planner.review!({...input, evidence: {...evidence, top: [row, {...row, qualifier: true as const}]}})).resolves.toEqual({...stop, reason: 'weak_matches'});
  answer(stop);
  await expect(planner.review!({...input, evidence: {...evidence, top: [{...row, qualifier: true as const}, row]}})).resolves.toEqual(stop);
  answer(verify);
  await expect(planner.review!(input)).rejects.toThrow('DSH');
  answer(verify);
  await expect(planner.review!({...input, leaderCheck: {...check, hasMorePages: true, canContinue: true}})).resolves.toEqual(verify);
  answer(widen);
  await expect(planner.review!(input)).resolves.toEqual(widen);
  expect(JSON.parse(String(run.mock.calls.at(-1)![0]))).toEqual({query, subject: [subject], leaderCheck: check, verified: false,
    tried: [subject], otherSubjects: [[subject]]});
  // Another path for the same title can have a core row even when unrelated titles
  // raise uniqueNames. Only ranks the host distinguished by name may justify discovery.
  answer(widen);
  await expect(planner.review!({...input, leaderCheck: check})).rejects.toThrow('DSH');
  expect(JSON.parse(String(run.mock.calls.at(-1)![0])).otherSubjects).toBeUndefined();
  const beforeInvalid = run.mock.calls.length;
  for (const ranks of [[1], [2, 2], [3]]) {
    await expect(planner.review!({...input, leaderCheck: {...check, otherCandidateRanks: ranks}})).rejects.toThrow('输入');
  }
  await expect(planner.review!({...input, evidence: {...evidence, top: [row, {...row, core: []}]}})).rejects.toThrow('输入');
  expect(run).toHaveBeenCalledTimes(beforeInvalid);
  answer({...widen, discovery: undefined});
  await expect(planner.review!(input)).rejects.toThrow('DSH');
  answer({...widen, discovery: 'unused_clue'});
  await expect(planner.review!(input)).resolves.toEqual({...widen, discovery: 'unused_clue'});
  answer({...stop, reason: 'exhausted'});
  await expect(planner.review!(input)).resolves.toEqual({...stop, reason: 'exhausted'});
});

it('records the actual DSH verdict and asks it once to reconcile a contradiction with same-file proof', async () => {
  const model = vi.fn(() => connection);
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: model});
  const term = 'β′ 修正', subject = 'wave transport', query = 'beta prime修正的波输运、';
  const input: FileSearchReviewInput = {query, round: 1, coverage: weakReview.coverage, tried: [subject, 'unused internal clue'], primary: [subject],
    evidence: {total: 1, uniqueNames: 1, clues: [{term: subject, titlePhrase: 1, snippetPhrase: 0, indexOnly: 0}],
      top: [{core: [0], title: [0], snippet: [], index: [], qualifier: true, reference: false}]},
    leaderCheck: {phase: 'checked', term, probes: ['β′ corrections'], checkedFrom: 1, checkedThrough: 1, hasMorePages: false, textCoverage: 'bounded_text'}};
  const stop = {action:'stop', reason:'specific_match', terms:[]};
  const exhausted = {...stop, reason:'exhausted'};
  const response = (decision: object) => completed(JSON.stringify(decision));
  const receipt = vi.fn(), run = vi.spyOn(DeepSeekHarness.prototype,'run')
    .mockResolvedValueOnce(response(exhausted)).mockResolvedValueOnce(response(stop));
  await expect(planner.review!(input, undefined, receipt)).resolves.toEqual(stop);
  expect(model).toHaveBeenCalledOnce();
  const body = {query, subject:[subject], verified:true, condition:term};
  expect(run.mock.calls.map(([request]) => JSON.parse(String(request)))).toEqual([body, {...body, review_issue:'conflicting_match_verdict'}]);
  expect(receipt.mock.calls.map(([r]) => [r.model_verdict, r.review_issue, r.model_ms])).toEqual([
    [{action:'stop', reason:'exhausted'}, 'conflicting_match_verdict', expect.any(Number)],
    [{action:'stop', reason:'specific_match'}, undefined, expect.any(Number)],
  ]);
  // The evidence does not let the host manufacture a success if both model
  // calls disagree or if the user cancels before reconsideration.
  run.mockResolvedValueOnce(response(exhausted)).mockResolvedValueOnce(response({...exhausted,unresolved:'波输运'}));
  await expect(planner.review!(input)).rejects.toThrow('正文核验');
  expect(run).toHaveBeenCalledTimes(4);
  const cancel = new AbortController();
  run.mockResolvedValueOnce(response(exhausted));
  await expect(planner.review!(input,cancel.signal,()=>cancel.abort())).rejects.toMatchObject({name:'AbortError'});
  expect(run).toHaveBeenCalledTimes(5);
  await expect(planner.review!({...input,leaderCheck:{...input.leaderCheck!,textCoverage:'no_text'}})).rejects.toThrow('输入');
  await expect(planner.review!({...input,leaderCheck:{phase:'checked',term,probes:['β′ corrections']}})).rejects.toThrow('输入');
});

it('allows an independent mandatory user requirement without turning a tentative origin or a repeated topic into one', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const base = 'beta prime修正的波输运', subject = 'wave transport', term = 'β′ 修正';
  const input: FileSearchReviewInput = {query: base, round: 1, tried: [subject], primary: [subject], coverage: weakReview.coverage,
    evidence: {total: 1, uniqueNames: 1, clues: [{term: subject, titlePhrase: 1, snippetPhrase: 0, indexOnly: 0}],
      top: [{title: [0], core:[0], snippet:[], index:[], qualifier:true, reference:false}]},
    leaderCheck: {phase:'checked', term, probes:['β′ corrections'], checkedFrom:1, checkedThrough:1}};
  const run = vi.spyOn(DeepSeekHarness.prototype,'run');
  const exhausted = {action:'stop',reason:'exhausted',terms:[]};
  for(const [clause,unresolved] of [['，须发表于 2020 年','2020'],['，必须来自 MIT','MIT'],['，题名必须是《波输运》','题名必须是《波输运》']]){
    run.mockResolvedValueOnce(completed(JSON.stringify({...exhausted,unresolved})));
    await expect(planner.review!({...input, query:base+clause})).resolves.toEqual(exhausted);
  }
  const stop = {action:'stop',reason:'specific_match',terms:[]};
  for(const unresolved of ['MIT','private guess','波输运']){
    run.mockResolvedValueOnce(completed(JSON.stringify({...exhausted,unresolved}))).mockResolvedValueOnce(completed(JSON.stringify(stop)));
    await expect(planner.review!({...input,query:base+'，似乎是 MIT 的。'})).resolves.toEqual(stop);
  }
});

it('lets DSH revise rejected predicates on the same anonymous evidence, including different word orders', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const query = 'beta prime修正的波输运', tried = ['wave transport', 'beta prime corrections'];
  const probes = fileQualifierRetryProbes(query, tried, 'β′ 修正');
  expect(probes.length).toBeGreaterThan(0);
  const gap = {term: 'β′ 修正', rank: 1, checkedFrom: 1, checkedThrough: 3, hasMorePages: false, probes};
  const privateData = '/Users/example/private.pdf';
  const input: FileSearchReviewInput = {query, round: 1, tried, primary: tried, coverage: weakReview.coverage,
    evidence: {total: 1, uniqueNames: 1, clues: tried.map((term, i) => ({term, titlePhrase: Number(i === 0), snippetPhrase: 0, indexOnly: 0})),
      top: [{title: [0], core: [0], snippet: [], index: [], reference: false}]}, qualifierGap: gap};
  const retry = {action: 'retry', reason: 'weak_matches'};
  const rejected = ['beta prime corrections', 'corrections in beta prime'];
  const offered = {...retry, terms: [...rejected, 'paper', privateData]};
  run.mockResolvedValueOnce(completed(JSON.stringify(offered)));
  const privateGap = {...gap, path: privateData, excerpt: 'private sentence'};
  await expect(planner.review!({...input, qualifierGap: privateGap})).resolves.toEqual({...retry, terms: rejected});
  const first = String(run.mock.calls[0][0]);
  expect(JSON.parse(first).qualifierGap).toEqual(gap);
  expect(first).not.toMatch(/private/u);

  for (const invalid of [{...gap, term: privateData}, {...gap, probes: [privateData]}, {...gap, rank: 2},
    {...gap, checkedFrom: 4}, {...gap, checkedThrough: undefined}]) {
    await expect(planner.review!({...input, qualifierGap: invalid})).rejects.toThrow('输入');
  }
  await expect(planner.review!({...input, retryFeedback: {rejected: [privateData]}})).rejects.toThrow('反馈');
  await expect(planner.review!({...input, evidence: {...input.evidence}, retryFeedback: {rejected}})).rejects.toThrow('反馈');
  expect(run).toHaveBeenCalledTimes(1);
  const revised = {...retry, terms: [probes[0]]};
  const retryFeedback = {rejected, filenames: [privateData]};
  run.mockResolvedValueOnce(completed(JSON.stringify(revised)));
  await expect(planner.review!({...input, retryFeedback})).resolves.toEqual(revised);
  const repaired = String(run.mock.calls[1][0]);
  expect(JSON.parse(repaired)).toMatchObject({round: 1, qualifierGap: gap, retryFeedback: {rejected}});
  expect(repaired).not.toMatch(/private/u);
  await expect(planner.review!({...input, retryFeedback})).rejects.toThrow('反馈');

  run.mockResolvedValueOnce(completed(JSON.stringify({...retry, terms: ['paper']})));
  await expect(planner.review!(input)).resolves.toEqual({...retry, terms: []});
  const stop = {action: 'stop', reason: 'exhausted', terms: []};
  run.mockResolvedValueOnce(completed(JSON.stringify(stop)));
  await expect(planner.review!({...input, retryFeedback: {rejected: []}})).resolves.toEqual(stop);
});

it('requires same-row qualifier evidence in the chosen ranking when either ordering was checked', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const stop = {action: 'stop', reason: 'specific_match', terms: []};
  const row = {title: [0], snippet: [], index: [], reference: false};
  const term = 'wave transport';
  const input: FileSearchReviewInput = {query: 'beta prime修正的波输运', round: 2, tried: [term], coverage: weakReview.coverage,
    qualifierGap: {term: 'β′ 修正', rank: 1},
    evidence: {total: 1, uniqueNames: 1, clues: [{term, titlePhrase: 1, snippetPhrase: 0, indexOnly: 0}], top: [row]},
    comparison: {previousRound: 1, previousTop: [{...row, qualifier: true}]}};
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  run.mockResolvedValueOnce(completed(JSON.stringify({...stop, ranking: 'current'})));
  await expect(planner.review!(input)).resolves.toEqual({...stop, reason: 'weak_matches', ranking: 'current'});
  run.mockResolvedValueOnce(completed(JSON.stringify({...stop, ranking: 'previous'})));
  await expect(planner.review!(input)).resolves.toEqual({...stop, ranking: 'previous'});

  const {qualifierGap, ...base} = input;
  const onlyCurrent = {...base, evidence: {...base.evidence, top: [{...row, qualifier: true as const}]},
    comparison: {previousRound: 1, previousTop: [row]}};
  run.mockResolvedValueOnce(completed(JSON.stringify({...stop, ranking: 'previous'})));
  await expect(planner.review!(onlyCurrent)).resolves.toEqual({...stop, reason: 'weak_matches', ranking: 'previous'});
  run.mockResolvedValueOnce(completed(JSON.stringify({...stop, ranking: 'current'})));
  await expect(planner.review!(onlyCurrent)).resolves.toEqual({...stop, ranking: 'current'});

  const checked = {...base, qualifierChecked: true as const, comparison: onlyCurrent.comparison};
  for (const ranking of ['previous', 'current']) {
    run.mockResolvedValueOnce(completed(JSON.stringify({...stop, ranking})));
    await expect(planner.review!(checked)).resolves.toEqual({...stop, reason: 'weak_matches', ranking});
    expect(JSON.parse(String(run.mock.calls.at(-1)![0])).qualifierChecked).toBe(true);
  }
  await expect(planner.review!({...checked, comparison: undefined})).rejects.toThrow('输入');
  await expect(planner.review!({...checked, query: 'wave transport'})).rejects.toThrow('输入');
});

it('rejects invalid review inputs and decisions, and stops when all proposed terms are exhausted', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const clue = weakReview.evidence.clues[0];
  const progress = {compared: 3, retained: 2, strongerTitle: false, coverageImproved: false};
  for (const [round, compared, retained] of [[1, 3, 2], [2, 2, 3], [2, 5, 3], [2, 4, 4]]) {
    await expect(planner.review!({...weakReview, round, progress: {...progress, compared, retained}})).rejects.toThrow('输入');
  }
  for (const invalid of [{...clue, term: 'untried private candidate title'}, {...clue, indexOnly: -1}]) {
    await expect(planner.review!({...weakReview, evidence: {...weakReview.evidence, clues: [invalid]}})).rejects.toThrow();
  }
  for (const indices of [[-1], [weakReview.evidence.clues.length], [0.5], [0, 0]]) {
    const top = [{title: indices, snippet: [], index: [], reference: false}];
    await expect(planner.review!({...weakReview, evidence: {...weakReview.evidence, top}})).rejects.toThrow();
  }
  const stronger = weakReview.evidence.clues.map(clue => ({...clue, titlePhrase: 1}));
  for (const core of [[-1], [2], [0.5], [0, 0], [1]]) {
    const top = [{title: [0], core, snippet: [], index: [], reference: false}];
    await expect(planner.review!({...weakReview, evidence: {...weakReview.evidence, clues: stronger, top}})).rejects.toThrow();
  }
  const top = [{title: [0, 1], core: [0], snippet: [], index: [], reference: false}];
  for (const whole of [[1], [2], [0, 0]]) {
    await expect(planner.review!({...weakReview, evidence: {...weakReview.evidence, clues: stronger, top: [{...top[0], whole}]}})).rejects.toThrow('输入');
  }
  for (const primary of [['untried private title'], [weakReview.tried[1]], [weakReview.tried[0], weakReview.tried[0]]]) {
    await expect(planner.review!({...weakReview, primary, evidence: {...weakReview.evidence, clues: stronger, top}})).rejects.toThrow();
  }
  await expect(planner.review!({...weakReview, evidence: {...weakReview.evidence, top}})).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  for (const output of [
    {action: 'stop', reason: 'specific_match', terms: []}, // only broad index evidence
    {action: 'stop', reason: 'exhausted', terms: ['invalid']},
    {action: 'retry', reason: 'no_matches', terms: []},
    {action: 'retry', reason: 'specific_match', terms: ['term']},
    {action: 'retry', reason: 'weak_matches', terms: ['term'], filenames: ['example']},
  ]) {
    run.mockResolvedValueOnce(completed(JSON.stringify(output)));
    await expect(planner.review!(weakReview)).rejects.toThrow('DSH');
  }
  run.mockResolvedValueOnce(completed(JSON.stringify({
    action: 'retry', reason: 'weak_matches', terms: ['GRID  LOCKING', 'locking of the grid', '网格的锁定', '研究院'],
  })));
  await expect(planner.review!(weakReview)).resolves.toEqual({action: 'stop', reason: 'exhausted', terms: []});
  const found = {action: 'stop', reason: 'specific_match', terms: []};
  run.mockResolvedValueOnce(completed(JSON.stringify(found)));
  await expect(planner.review!({...weakReview, evidence: {...weakReview.evidence, clues: [{...clue, titlePhrase: 1}]}})).resolves.toEqual(found);
});

it('accepts a reviewed title core for a dispatched shortening of one original topic only', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const found = {action: 'stop', reason: 'specific_match', terms: []};
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValue(completed(JSON.stringify(found)));
  const primary = ['coastal sediment transport rate'];
  const review = (later: string) => planner.review!({...weakReview, round: 2, primary, tried: [...primary, later],
    evidence: {total: 1, uniqueNames: 1, clues: [...primary, later].map(term => ({term, titlePhrase: Number(term === later), snippetPhrase: 0, indexOnly: 0})),
      top: [{title: [1], core: [1], snippet: [], index: [], reference: false}]}});
  for (const later of ['glacial sediment transport', 'coastal sediment', 'coastal transport sediment']) {
    await expect(review(later)).rejects.toThrow('题名');
  }
  expect(run).not.toHaveBeenCalled();
  await expect(review('coastal sediment transport')).resolves.toEqual(found);
});

it('checks a specific match against the selected ranking and preserves an independent choice when retries are exhausted', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const terms = ['estuarine larval settlement', 'acoustic tagging'];
  const current = {title: [], snippet: [], index: [1], reference: true};
  const previous = {title: [0], core: [0], whole: [0], snippet: [1], index: [], reference: false};
  const input: FileSearchReviewInput = {
    query: '找用声学标记研究河口幼体定居的论文。', round: 3, tried: terms, primary: terms, coverage: weakReview.coverage,
    evidence: {total: 1, uniqueNames: 1, clues: terms.map((term, i) => ({term, titlePhrase: 0, snippetPhrase: 0, indexOnly: i})), top: [current]},
    comparison: {previousRound: 1, previousTop: [previous]},
  };
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const stop = {action: 'stop', reason: 'specific_match', terms: []};
  for (const invalid of [stop, {...stop, ranking: 'latest'}, {...stop, ranking: 'current'}, {...stop, ranking: 'previous', reasonText: 'details'}]) {
    run.mockResolvedValueOnce(completed(JSON.stringify(invalid)));
    await expect(planner.review!(input)).rejects.toThrow('DSH');
  }
  const choosePrevious = {...stop, ranking: 'previous'};
  run.mockResolvedValueOnce(completed(JSON.stringify(choosePrevious)));
  await expect(planner.review!(input)).resolves.toEqual(choosePrevious);
  const newTerms = ['tidal recruitment'];
  run.mockResolvedValueOnce(completed(JSON.stringify({action: 'retry', reason: 'weak_matches', terms: newTerms, ranking: 'previous'})));
  await expect(planner.review!(input)).resolves.toMatchObject({action: 'retry', terms: newTerms, ranking: 'previous'});
  run.mockResolvedValueOnce(completed(JSON.stringify({action: 'retry', reason: 'ambiguous', terms: ['Acoustic Tagging'], ranking: 'current'})));
  await expect(planner.review!(input)).resolves.toEqual({action: 'stop', reason: 'exhausted', terms: [], ranking: 'current'});

  const improved = {...input, comparison: {previousRound: 1, previousTop: [current]}, evidence: {...input.evidence,
    clues: terms.map((term, i) => ({term, titlePhrase: Number(i === 0), snippetPhrase: Number(i === 1), indexOnly: 0})), top: [previous]}};
  run.mockResolvedValueOnce(completed(JSON.stringify(choosePrevious)));
  await expect(planner.review!(improved)).rejects.toThrow('DSH');
  run.mockResolvedValueOnce(completed(JSON.stringify({...stop, ranking: 'current'})));
  await expect(planner.review!(improved)).resolves.toEqual({...stop, ranking: 'current'});
  const {comparison, ...legacy} = improved;
  run.mockResolvedValueOnce(completed(JSON.stringify(stop)));
  await expect(planner.review!({...legacy, evidence: {...legacy.evidence, top: []}})).resolves.toEqual(stop);
  for (const unsolicited of ['previous', 'current']) {
    run.mockResolvedValueOnce(completed(JSON.stringify({...stop, ranking: unsolicited})));
    if (unsolicited === 'previous') await expect(planner.review!(legacy)).rejects.toThrow('DSH');
    else await expect(planner.review!(legacy)).resolves.toEqual(stop);
  }
});

it('validates historical evidence against shared clue positions without requiring old candidates to survive', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const terms = ['coastal sediment transport rate', 'coastal sediment transport', 'plankton survey'];
  const row = {title: [1], core: [1], whole: [1], snippet: [], index: [0], reference: false};
  const review: FileSearchReviewInput = {...weakReview, round: 3, tried: terms, primary: [terms[0]],
    evidence: {total: 0, uniqueNames: 0, clues: terms.map(term => ({term, titlePhrase: 0, snippetPhrase: 0, indexOnly: 0})), top: []}};
  const prior = {previousRound: 1, previousTop: [row]};
  for (const invalid of [
    {...prior, previousRound: 0}, {...prior, previousRound: 3}, {...prior, previousRound: 4},
    {...prior, previousTop: Array(5).fill(row)}, {...prior, previousTop: [{...row, index: [3]}]},
    {...prior, previousTop: [{...row, title: [1, 1]}]}, {...prior, previousTop: [{...row, whole: [0]}]},
    {...prior, previousTop: [{...row, title: []}]}, {...prior, previousTop: [{...row, index: [1]}]},
    {...prior, previousTop: [{...row, title: [2], core: [2], whole: [2]}]},
  ]) await expect(planner.review!({...review, comparison: invalid})).rejects.toThrow();
  await expect(planner.review!({...review, evidence: {...review.evidence, top: undefined}, comparison: prior})).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  const found = {action: 'stop', reason: 'specific_match', terms: [], ranking: 'previous'};
  run.mockResolvedValueOnce(completed(JSON.stringify(found)));
  await expect(planner.review!({...review, comparison: prior})).resolves.toEqual(found);
});

it('accepts an untried intact subject embedded in a longer probe, then exhausts repetitions', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const subject = 'coastal sediment transport';
  const proposed = {action: 'retry', reason: 'weak_matches', terms: [subject]};
  vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValue(completed(JSON.stringify(proposed)));
  const tried = ['潮汐影响的沿岸泥沙输运', 'tidal effects on coastal sediment transport', 'sediment', 'transport'];
  const review: FileSearchReviewInput = {query: tried[0], round: 1, tried, primary: tried, coverage: weakReview.coverage,
    evidence: {total: 2, uniqueNames: 2, clues: tried.map((term, i) => ({term, titlePhrase: Number(i >= 2), snippetPhrase: 0, indexOnly: 0})),
      top: [{title: [2], snippet: [], index: [], reference: false}, {title: [3], snippet: [], index: [], reference: false}]}};
  await expect(planner.review!(review)).resolves.toEqual(proposed);
  await expect(planner.review!({...review, round: 2, tried: [...tried, subject],
    evidence: {...review.evidence, clues: [...review.evidence.clues, {term: subject, titlePhrase: 0, snippetPhrase: 0, indexOnly: 0}]},
    progress: {compared: 2, retained: 2, strongerTitle: false, coverageImproved: false}}))
    .resolves.toEqual({action: 'stop', reason: 'exhausted', terms: []});
});

it('preserves mixed-language terms, identifiers and punctuation in retry suggestions', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const terms = ['C++网格', 'OpenMesh锁定', 'Q2+[x]'];
  vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValueOnce(completed(JSON.stringify({action: 'retry', reason: 'ambiguous', terms})));
  await expect(planner.review!(weakReview)).resolves.toEqual({action: 'retry', reason: 'ambiguous', terms});
});

it('removes an explicitly uncertain source from retries without discarding new topic clues', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const review = async (query: string, terms: string[]) => {
    run.mockResolvedValueOnce(completed(JSON.stringify({action: 'retry', reason: 'weak_matches', terms})));
    return planner.review!({...weakReview, query});
  };
  expect(await review('找一篇网格锁定的报告，似乎是 NVI 的。', [
    'NVI mesh instability', 'mesh instability', 'NVI grid locking', 'NVI', 'NVI++', 'Q2+[x]',
  ])).toMatchObject({action: 'retry', terms: ['mesh instability', 'NVI++', 'Q2+[x]']});
  expect(await review('A report about grid locking, perhaps from Northvale Institute.', [
    'mesh folding at Northvale Institute', 'lattice relaxation',
  ])).toMatchObject({terms: ['mesh folding', 'lattice relaxation']});
  expect(await review('找水文分层的报告，可能出自松谷研究院。', [
    '松谷研究院的水位变动', '水层流动', '松谷研究院',
  ])).toMatchObject({terms: ['水位变动', '水层流动']});
  expect(await review('网格锁定的报告，好像是 NVI 的', ['NVI', 'grid locking by NVI']))
    .toEqual({action: 'stop', reason: 'exhausted', terms: []});
});

it('keeps required origins, quoted titles, topics, codes and unanchored source-only requests', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const terms = ['NVI grid control', 'NVI++'];
  run.mockResolvedValue(completed(JSON.stringify({action: 'retry', reason: 'ambiguous', terms})));
  for (const query of [
    'Only papers from NVI on grid locking.',
    'The title contains “NVI grid control”, perhaps from NVI.',
    'A note about NVI++, maybe from NVI.',
    '找一篇有关反馈控制的论文，主题可能是NVI的。',
    '找《水网建模，似乎是NVI的。》这篇文章。',
    'A paper about NVI grid control.',
    'A paper, possibly from NVI.',
  ]) expect(await planner.review!({...weakReview, query})).toMatchObject({terms});
});

it('disconnects an actual pending provider request when the search is cancelled', async () => {
  const dataDir = await temporaryData();
  let dispatch!: () => void, disconnect!: () => void;
  const dispatched = new Promise<void>(resolve => { dispatch = resolve; });
  const disconnected = new Promise<void>(resolve => { disconnect = resolve; });
  const provider = createServer((req, res) => {
    res.on('close', disconnect);
    req.resume();
    dispatch();
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const controller = new AbortController();
  try {
    const {port} = provider.address() as {port: number};
    const planner = createFileSearchPlanner({dataDir, connection: () => ({...connection, baseUrl: `http://127.0.0.1:${port}/anthropic`})});
    const pending = planner('synthetic cancelled query', controller.signal);
    await Promise.race([dispatched, pending]);
    controller.abort();
    await expect(pending).rejects.toMatchObject({name: 'AbortError'});
    await disconnected;
    expect(await readdir(join(dataDir, 'file-search-harness'))).toEqual([]);
  } finally {
    controller.abort();
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
  }
}, 25_000);

it('rejects incomplete and unstructured model output, bounds terms, and preserves literal punctuation', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const invalid = [completed('not JSON'), completed('{"terms":["valid"],"action":"open"}'),
    completed(JSON.stringify({terms: Array(13).fill('text')})), completed(JSON.stringify({terms: ['x'.repeat(121)]})),
    completed(JSON.stringify({terms: ['a\nb']}))];
  for (const result of invalid) {
    run.mockResolvedValueOnce(result).mockResolvedValueOnce(result);
    await expect(planner('synthetic fixture')).rejects.toThrow('DSH');
  }
  run.mockResolvedValueOnce(completed(JSON.stringify({terms: [' C++[µ]-v2 ', 'c++[µ]-v2', '.env.example']})));
  await expect(planner('synthetic fixture')).resolves.toEqual(['C++[µ]-v2', '.env.example']);
  expect(run).toHaveBeenCalledTimes(invalid.length * 2 + 1);
});

it.each([
  ['invalid_json', 'additional prose before {"terms":["private output marker"]}'],
  ['invalid_schema', '{"terms":["private output marker"],"extra":true}'],
  ['empty_terms', '{"readings":[],"sources":["private output marker"]}'],
])('regenerates an unusable completed expansion once without echoing model output (%s)', async (issue, invalid) => {
  const modelSource = vi.fn(() => connection);
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: modelSource});
  const counted = (response: string, tokens: number) => ({...completed(response),
    events: [{type: 'assistant/message', data: {usage: {inputTokens: 8, outputTokens: tokens - 8, totalTokens: tokens}}}]} as RunResult);
  const terms = ['β′修正的波输运', 'β′-corrected wave transport', '波输运', 'wave transport'];
  const query = 'beta prime修正的波输运', onUsage = vi.fn();
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run')
    .mockResolvedValueOnce(counted(invalid, 12)).mockResolvedValueOnce(counted(JSON.stringify({terms}), 21));
  await expect(planner(query, undefined, onUsage)).resolves.toEqual(expect.arrayContaining(terms));
  expect(run.mock.calls.map(([body]) => JSON.parse(String(body)))).toEqual([{query}, {query, issue}]);
  expect(modelSource).toHaveBeenCalledOnce();
  expect(onUsage.mock.calls.map(([receipt]) => [receipt.expansion_issue, receipt.complete, receipt.messages[0].totalTokens])).toEqual([
    [issue, true, 12], [undefined, true, 21],
  ]);
});

it('validates a single surrounding JSON fence and never repairs transport, tool, or incomplete responses', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run')
    .mockResolvedValueOnce(completed('```json\n{"terms":["[x]"]}\n```'))
    .mockRejectedValueOnce(Error('network private detail'))
    .mockResolvedValueOnce({...completed('not JSON'), finishReason: 'aborted'} as RunResult)
    .mockResolvedValueOnce({...completed('not JSON'), events: [{type: 'tool/call'}]} as RunResult)
    .mockResolvedValueOnce(completed('x'.repeat(8193)));
  await expect(planner('find [x]')).resolves.toEqual(['[x]']);
  for (let index = 0; index < 4; index++) {
    const receipt = vi.fn();
    await expect(planner('synthetic fixture', undefined, receipt)).rejects.toThrow('DSH');
    expect(receipt).toHaveBeenCalledOnce();
    expect(receipt.mock.calls[0][0].expansion_issue).toBeUndefined();
  }
  expect(run).toHaveBeenCalledTimes(5);
});

it('honors cancellation between an unusable response and its repair', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const controller = new AbortController();
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValueOnce(completed('not JSON'));
  await expect(planner('synthetic fixture', controller.signal, () => controller.abort())).rejects.toMatchObject({name: 'AbortError'});
  expect(run).toHaveBeenCalledOnce();
});

it('keeps a distinctive translated phrase from each plausible field ahead of synonyms and uncertain sources', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const branches = {
    pivots: [{part: '锁定', meanings: ['locking', 'entrainment']}],
    readings: [
      {field: '电子电路', zh: ['振荡器锁相', '锁相'], en: ['oscillator phase locking', 'phase locking']},
      {field: '生物节律', zh: ['节律同步', '生物钟同步'], en: ['circadian entrainment', 'rhythm entrainment']},
    ],
    literals: ['Q2+[x]', '松谷研究院', '论文'],
    sources: ['松谷研究院', 'Invented University'],
  };
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValue(completed(JSON.stringify(branches)));
  const terms = await planner('想找写着 Q2+[x]、节律锁定的论文，好像是松谷研究院的。');
  expect(terms.slice(0, 3)).toEqual(['oscillator phase locking', 'circadian entrainment', 'Q2+[x]']);
  expect(terms).toContain('节律同步');
  expect(terms).not.toContain('论文');
  expect(terms).not.toContain('松谷研究院');
  expect(terms).not.toContain('Invented University');
  expect(run).toHaveBeenCalledOnce();
});

it('keeps the complete local notation phrase and its stable translated subject in a crowded structured plan', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const readings = [
    {field: '声学', en: ['underwater acoustic wave propagation', 'acoustic wave propagation'], zh: ['水下声波传播', '声波传播']},
    {field: '测量', en: ['pressure sensor response correction', 'sensor response'], zh: ['压力传感器响应校准', '传感器响应']},
    {field: '海洋', en: ['tidal resonance with a delta prime correction', 'tidal resonance'], zh: ['潮汐共振校正', 'δ′校正的潮汐共振']},
  ];
  const pivots = [{part: '校正', meanings: ['acoustic wave', 'pressure sensor', 'sensor response correction', 'response correction']}];
  const literals = ['delta prime', '水压', '声波', '波形'];
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValue(completed(JSON.stringify({readings, pivots, literals})));
  const terms = await planner('delta prime 校正的潮汐共振，也记得水压、声波和波形。');
  expect(terms).toHaveLength(12);
  expect(terms.slice(0, 6)).toEqual(expect.arrayContaining(['δ′校正的潮汐共振', 'tidal resonance']));
  expect(terms).toContain('delta prime');
  expect(terms).toContain('acoustic wave propagation');
  expect(run).toHaveBeenCalledOnce();

  // The shorter object is sometimes supplied as an independent gloss while
  // both English readings still carry different experimental qualifiers.
  const expanded = readings.map((reading, i) => i < 2 ? reading : {...reading, en: [
    'tidal resonance with a delta prime correction', 'corrected tidal resonance',
  ]});
  run.mockResolvedValueOnce(completed(JSON.stringify({readings: expanded, pivots: [
    ...pivots, {part: '共振', meanings: ['tidal resonance', 'wave amplification']},
  ], literals})));
  const withGloss = await planner('delta prime 校正的潮汐共振，也记得水压、声波和波形。');
  expect(withGloss.slice(0, 6)).toEqual(expect.arrayContaining(['δ′校正的潮汐共振', 'tidal resonance']));
});

it('keeps an English notation-bearing subject and its shorter Chinese reading', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValueOnce(completed(JSON.stringify({
    readings: [{field: 'optics', zh: ['考虑贝塔导数的光栅色散', '光栅色散'], en: ['grating dispersion with a β′ term', 'grating dispersion']}],
  })));
  const terms = await planner('A note about beta prime and grating dispersion.');
  expect(terms.slice(0, 2)).toEqual(expect.arrayContaining(['grating dispersion with a β′ term', '光栅色散']));
});

it('reserves the complete marked object from flat plans and keeps other qualifiers intact', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  const optics = ['β′修正的非线性光栅模式', 'beta prime corrections', 'β′ nonlinear grating modes',
    'nonlinear grating modes under β′ corrections', ...Array.from({length: 8}, (_, i) => 'grating measurement ' + i)];
  run.mockResolvedValueOnce(completed(JSON.stringify({terms: optics})));
  const terms = await planner('beta prime 修正的非线性光栅模式');
  expect(terms.slice(0, 3)).toContain('nonlinear grating modes');
  expect(terms).not.toContain('grating modes');
  expect(terms).toHaveLength(12);

  const waves = ['γ′调制的开尔文波', 'γ′ Kelvin waves'];
  run.mockResolvedValueOnce(completed(JSON.stringify({terms: waves})));
  expect(await planner('gamma prime 调制的开尔文波')).toContain('Kelvin waves');
  const method = ['γ′修正的波动', 'gamma prime corrections', 'γ′ phase corrections', 'phase corrections under γ′ calibration'];
  run.mockResolvedValueOnce(completed(JSON.stringify({terms: method})));
  expect(await planner('gamma prime 修正的波动')).toEqual(method);

  run.mockResolvedValue(completed(JSON.stringify({terms: waves})));
  for (const query of ['文件名是“gamma prime 开尔文波”', '查代码标识 gamma prime 开尔文波', 'beta prime 调制的开尔文波',
    'beta prime 调制的开尔文波，另有文件叫“gamma prime”']) {
    expect(await planner(query)).toEqual(waves);
  }
  expect(run).toHaveBeenCalledTimes(7);
});

it('preserves literal names and code without treating apostrophes or quoted spellings as notation', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const literals = ["O'Brien", 'alpha_prime()', 'beta prime'];
  vi.spyOn(DeepSeekHarness.prototype, 'run').mockResolvedValueOnce(completed(JSON.stringify({
    readings: [{field: '光栅', zh: ['β′修正的光栅色散', '光栅色散'], en: ['optical grating dispersion', 'grating dispersion']}], literals,
  })));
  const terms = await planner('光栅色散的文件名里有“O\'Brien”、`alpha_prime()` 和“beta prime”。');
  expect(terms.slice(0, 4)).toEqual(['optical grating dispersion', ...literals]);
});

it('recalls distinct Chinese readings of an English clue and preserves an institution-only search', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  run.mockResolvedValueOnce(completed(JSON.stringify({
    readings: [
      {field: '工艺', zh: ['金属回火'], en: ['metal tempering']},
      {field: '统计', zh: ['平行回火'], en: ['parallel tempering']},
    ], literals: ['paper'], sources: ['Northvale Institute'],
  })));
  const terms = await planner('Notes on tempering, possibly from Northvale Institute.');
  expect(terms).toEqual(['金属回火', '平行回火', 'metal tempering', 'parallel tempering']);
  run.mockResolvedValueOnce(completed(JSON.stringify({readings: [], sources: ['Northvale Institute', 'Unknown Lab']})));
  await expect(planner('I only remember Northvale Institute.')).resolves.toEqual(['Northvale Institute']);
});

it('keeps literal receipts, code and emoji without requiring a domain or translation', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  const literals = ['票据-2026-05', 'C++', '🏮'];
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run')
    .mockResolvedValueOnce(completed(JSON.stringify({readings: [], literals: [...literals, 'invented filename']})));
  await expect(planner('文件名有 票据-2026-05、C++ 和 🏮')).resolves.toEqual(literals);
  run.mockResolvedValueOnce(completed(JSON.stringify({readings: [], literals: ['Paper', '🏮']})));
  await expect(planner('文件名有“Paper”和 🏮')).resolves.toEqual(['Paper', '🏮']);
});

it('honors the model source guard and a previously cancelled request before starting a child', async () => {
  const denied = vi.fn(() => { throw Error('Source unavailable'); });
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: denied});
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run');
  await expect(planner('fixture', AbortSignal.abort())).rejects.toMatchObject({name: 'AbortError'});
  await expect(planner.review!(weakReview, AbortSignal.abort())).rejects.toMatchObject({name: 'AbortError'});
  expect(denied).not.toHaveBeenCalled();
  await expect(planner('fixture')).rejects.toThrow('Source unavailable');
  await expect(planner.review!(weakReview)).rejects.toThrow('Source unavailable');
  expect(run).not.toHaveBeenCalled();
});

it('shares concurrency slots and cancellation between planning and review', async () => {
  const planner = createFileSearchPlanner({dataDir: await temporaryData(), connection: () => connection});
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  let calls = 0;
  const run = vi.spyOn(DeepSeekHarness.prototype, 'run').mockImplementation(() => {
    if (++calls === 2) ready();
    return new Promise(() => {});
  });
  const controller = new AbortController();
  const pending = Promise.allSettled([planner('fixture', controller.signal), planner.review!(weakReview, controller.signal)]);
  try {
    await started;
    await expect(planner.review!(weakReview)).rejects.toThrow('两个文件搜索');
    expect(run).toHaveBeenCalledTimes(2);
  } finally { controller.abort(); }
  expect(await pending).toMatchObject([{status: 'rejected', reason: {name: 'AbortError'}}, {status: 'rejected', reason: {name: 'AbortError'}}]);
  run.mockResolvedValueOnce(completed('{"action":"stop","reason":"exhausted","terms":[]}'));
  await expect(planner.review!(weakReview)).resolves.toMatchObject({action: 'stop'});
});

it.each(['abort', 'timeout'])('closes the harness and clears private query state on %s', async mode => {
  const dataDir = await temporaryData();
  let notifyStarted!: () => void;
  const started = new Promise<void>(resolve => { notifyStarted = resolve; });
  vi.spyOn(DeepSeekHarness.prototype, 'run').mockImplementation(() => {
    notifyStarted();
    return new Promise(() => {});
  });
  const closed = vi.spyOn(DeepSeekHarness.prototype, 'close');
  const controller = new AbortController();
  const planner = createFileSearchPlanner({dataDir, connection: () => connection, timeoutMs: mode === 'timeout' ? 200 : 5000});
  const assertion = expect(planner('synthetic query', controller.signal)).rejects.toMatchObject({
    name: mode === 'timeout' ? 'TimeoutError' : 'AbortError',
  });
  await started;
  if (mode === 'abort') controller.abort();
  await assertion;
  expect(closed).toHaveBeenCalledOnce();
  expect(await readdir(join(dataDir, 'file-search-harness'))).toEqual([]);
});
