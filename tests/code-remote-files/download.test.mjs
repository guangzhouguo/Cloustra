import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Replace transport only. The real downloader, redirect checks, filename parser,
// limits and shared URL validator run unmodified, with no socket or external I/O.
const networkUrl='data:text/javascript,'+encodeURIComponent(`
import {Readable} from 'node:stream';
export const state={responses:[],requests:[],closed:0};
export class BrowserNetworkPolicy{close(){state.closed++;}}
export async function getPinnedResponse(policy,url,headers,signal){
  signal.throwIfAborted();state.requests.push({url,headers});
  const spec=state.responses.shift();if(!spec)throw Error('Unexpected request');
  const response=Readable.from(spec.chunks??[Buffer.from('exact file bytes')]);
  response.statusCode=spec.status??200;response.headers=spec.headers??{};return response;
}
`);
const upstreamUrl='data:text/javascript,export const browserUpstreamFromEnv=()=>undefined;';
const target=new URL('../../src/server/uw/remote-files.ts',import.meta.url).href;
const hook=registerHooks({resolve(specifier,context,nextResolve){
  if(context.parentURL===target){
    if(specifier==='../browser/network.js')return {url:networkUrl,shortCircuit:true};
    if(specifier==='../browser/upstream.js')return {url:upstreamUrl,shortCircuit:true};
    if(specifier==='../../shared/remote-file-links.js')return {url:new URL('../../src/shared/remote-file-links.ts',import.meta.url).href,shortCircuit:true};
  }
  return nextResolve(specifier,context);
}});
let downloadRemoteFile,state;
try{({downloadRemoteFile}=await import(target));({state}=await import(networkUrl));}finally{hook.deregister();}

async function download(path,headers={},extra={}){
  state.responses=[{headers,...extra}];state.requests=[];
  return downloadRemoteFile('https://example.com'+path);
}
for(const [label,path,disposition,expected] of [
  ['query percent','/download?filename=100%25.pdf','','100%.pdf'],
  ['query literal escape','/download?filename=report%2520final.pdf','','report%20final.pdf'],
  ['query malformed literal','/download?filename=bad%ZZ.pdf','','bad%ZZ.pdf'],
  ['query plus','/download?filename=two+words.pdf','','two words.pdf'],
  ['query unicode','/download?filename=%E6%8A%A5%E5%91%8A.pdf','','报告.pdf'],
  ['path exactly once','/report%2520final.pdf','','report%20final.pdf'],
  ['path unicode','/%E6%8A%A5%E5%91%8A.pdf','','报告.pdf'],
  ['malformed path fallback','/bad%ZZ.pdf','','bad%ZZ.pdf'],
  ['plain quoted literal','/fallback.pdf','attachment; filename="report%20final.pdf"','report%20final.pdf'],
  ['plain unquoted literal','/fallback.pdf','attachment; filename=report%20final.pdf','report%20final.pdf'],
  ['header over query','/download?filename=query.pdf','attachment; filename="header%20name.pdf"','header%20name.pdf'],
  ['extended over plain','/fallback.pdf',"attachment; filename=plain.pdf; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf",'报告.pdf'],
  ['extended once','/fallback.pdf',"attachment; filename*=UTF-8'en'report%2520final.pdf",'report%20final.pdf'],
  ['malformed extended plain fallback','/fallback.pdf',"attachment; filename=plain%20name.pdf; filename*=UTF-8''bad%ZZ.pdf",'plain%20name.pdf'],
  ['malformed extended query fallback','/download?filename=query%2520name.pdf',"attachment; filename*=UTF-8''bad%ZZ.pdf",'query%20name.pdf'],
  ['malformed extended path fallback','/path%20name.pdf',"attachment; filename*=UTF-8''bad%ZZ.pdf",'path name.pdf'],
  ['plain directories','/fallback.pdf','attachment; filename="../../notes.txt"','notes.txt'],
  ['plain literal encoded slash','/fallback.pdf','attachment; filename="literal%2Fnotes.txt"','literal%2Fnotes.txt'],
  ['query directory sanitization','/download?filename=..%2Fnotes.txt','','notes.txt'],
  ['query controls','/download?filename=note%00%0A.txt','','note.txt'],
  ['empty basename fallback','/fallback.pdf','attachment; filename=".."','download'],
])test(`download filename: ${label}`,async()=>{
  const result=await download(path,disposition?{'content-disposition':disposition}:{});
  assert.equal(result.name,expected);assert.equal(result.bytes.toString(),'exact file bytes');
});

test('download policy, headers, redirects and cleanup remain intact',async()=>{
  state.responses=[{status:302,headers:{location:'/100%25.pdf'}},{headers:{}}];state.requests=[];const before=state.closed;
  const result=await downloadRemoteFile('https://example.com/start');
  assert.equal(result.name,'100%.pdf');assert.equal(state.requests.length,2);
  assert.equal(state.requests[1].url,'https://example.com/100%25.pdf');
  assert.deepEqual(state.requests[0].headers,{'Accept':'*/*','Accept-Encoding':'identity'});assert.equal(state.closed,before+1);
});
test('original HTTP, HTML, encoding, size, empty body and redirect failures remain errors',async()=>{
  for(const [headers,extra,status] of [
    [{},{status:401},401],[{},{status:403},403],[{},{status:206},502],
    [{'content-type':'text/html'}, {},415],[{'content-encoding':'gzip'}, {},415],
    [{'content-length':String(50*1024*1024+1)}, {},413],[{},{chunks:[]},415],
    [{location:'file:///tmp/private.pdf'},{status:302},400],[{},{status:302},502],
  ])await assert.rejects(download('/download',headers,extra),error=>error.status===status);
  const html=await download('/page.html',{'content-type':'text/html','content-disposition':'attachment; filename="page.html"'});
  assert.equal(html.name,'page.html');
});
test('abort and unsafe URLs fail before transport and caller policy remains owned by caller',async()=>{
  state.requests=[];state.responses=[];
  await assert.rejects(downloadRemoteFile('file:///tmp/secret'),error=>error.status===400);
  await assert.rejects(downloadRemoteFile('https://u:p@example.com/a.pdf'),error=>error.status===400);
  await assert.rejects(downloadRemoteFile('https://example.com/a.pdf',undefined,AbortSignal.abort()),error=>error.name==='AbortError');
  assert.equal(state.requests.length,0);
  let closed=false;state.responses=[{}];await downloadRemoteFile('https://example.com/a.pdf',{close(){closed=true;}});
  assert.equal(closed,false);
});
