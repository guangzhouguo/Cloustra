import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {sessionDownloadFetch} from '../extensions/session-download.mjs';
import {CRX_LIMIT} from '../extensions/archive.mjs';
const url='https://clients2.google.com/service/update2/crx';
function fixture(){const req=new EventEmitter();let aborted=0,followed=0,options;Object.assign(req,{end(){},abort(){aborted++;req.emit('abort');},followRedirect(){followed++;}});return {req,request:value=>{options=value;return req;},get options(){return options;},get aborted(){return aborted;},get followed(){return followed;}};}
test('native package download uses the original session without cookies and validates every redirect',async()=>{
 const f=fixture(),ses={},fetcher=sessionDownloadFetch(ses,f.request),pending=fetcher(url);
 assert.equal(f.options.session,ses);assert.equal(f.options.credentials,'omit');assert.equal(f.options.useSessionCookies,false);assert.equal(f.options.redirect,'manual');
 f.req.emit('redirect',302,'GET','https://clients2.googleusercontent.com/package.crx');assert.equal(f.followed,1);
 const response=new EventEmitter();Object.assign(response,{statusCode:200,headers:{'content-type':['application/x-chrome-extension'],'set-cookie':['private=do-not-store']}});f.req.emit('response',response);response.emit('data',Buffer.from('signed fixture bytes'));response.emit('end');const result=await pending;assert.equal(await result.text(),'signed fixture bytes');assert.equal(result.headers.has('set-cookie'),false);
});
test('an unsafe redirect, excessive redirect chain, oversized response or abort stops the native request',async()=>{
 for(const scenario of ['unsafe','redirects','length','body','abort']){
  const f=fixture(),controller=new AbortController(),pending=sessionDownloadFetch({},f.request)(url,{signal:controller.signal});
  if(scenario==='unsafe')f.req.emit('redirect',302,'GET','http://127.0.0.1/private');
  if(scenario==='redirects')for(let n=0;n<6;n++)f.req.emit('redirect',302,'GET','https://clients2.googleusercontent.com/package.crx');
  if(scenario==='length'||scenario==='body'){const response=new EventEmitter();Object.assign(response,{statusCode:200,headers:scenario==='length'?{'content-length':String(CRX_LIMIT+1)}:{}});f.req.emit('response',response);if(scenario==='body')response.emit('data',{length:CRX_LIMIT+1});}
  if(scenario==='abort')controller.abort();
  await assert.rejects(pending);assert.equal(f.aborted,1);
 }
});
