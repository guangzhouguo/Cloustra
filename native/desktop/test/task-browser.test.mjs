import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {TaskBrowserController} from '../task-browser.mjs';
function fixture(){let calls=0,closed=false;const pageId=randomUUID(),taskId=randomUUID();const info=()=>({pageId,epoch:pageId,origin:'https://example.com',pages:[{id:pageId,origin:'https://example.com'}]});const c=new TaskBrowserController({adapter:{open:async()=>{},info,execute:async()=>{calls++;return {text:'same page'};},close:async()=>{closed=true;}},label:'Test'});return {c,taskId,pageId,info,calls:()=>calls,closed:()=>closed};}
const job=(taskId,body)=>({id:randomUUID(),taskId,...body});
test('executes a retried action once, fences payload changes, keeps the original page',async()=>{const f=fixture();await f.c.execute(job(f.taskId,{kind:'open',url:'https://example.com'}));const command=job(f.taskId,{kind:'command',command:{kind:'click',selector:'button'}});const a=await f.c.execute(command),b=await f.c.execute(command);assert.deepEqual(a,b);assert.equal(f.calls(),1);assert.equal(a.info.pageId,f.pageId);assert.equal((await f.c.execute({...command,command:{kind:'key',key:'Enter'}})).ok,false);assert.equal(f.calls(),1);});
test('does not open unsupported schemes or expose arbitrary script execution',async()=>{const f=fixture();assert.equal((await f.c.execute(job(f.taskId,{kind:'open',url:'file:///tmp/test'}))).ok,false);assert.equal((await f.c.execute(job(f.taskId,{kind:'eval',script:'process.env'}))).ok,false);assert.equal(f.calls(),0);});
test('checks a native admission guard again after waiting for a preceding operation',async()=>{const f=fixture();await f.c.execute(job(f.taskId,{kind:'open',url:'https://example.com'}));let valid=true,release=()=>{},entered=()=>{};const held=new Promise(r=>release=r),started=new Promise(r=>entered=r);f.c.adapter.execute=async()=>{entered();await held;};const first=f.c.execute(job(f.taskId,{kind:'command',command:{kind:'read'}}));await started;const second=f.c.execute(job(f.taskId,{kind:'command',command:{kind:'click',selector:'button'}}),()=>{if(!valid)throw Error('connection ended');});valid=false;release();await first;assert.equal((await second).ok,false);});

test('reports only task IDs when the last original tab closes',async()=>{const f=fixture();await f.c.execute(job(f.taskId,{kind:'open',url:'https://example.com'}));f.c.adapter.info=()=>{throw Object.assign(Error('closed'),{lost:true});};assert.deepEqual(f.c.state().lostTasks,[f.taskId]);});

test('the website command accepts only a canonical origin and session, never relays private results or exception text',async()=>{
 const {c,taskId}=fixture();
 await c.execute(job(taskId,{kind:'open',url:'https://example.com'}));
 const command={kind:'websiteLogin',sessionId:randomUUID(),origin:'https://example.com'};
 const run=input=>c.execute(job(taskId,{kind:'command',command:input}));
 for(const input of [{...command,origin:'http://example.com'},{...command,origin:'https://example.com/path'},
  {...command,selector:'input'},{...command,sessionId:'arbitrary'}])assert.equal((await run(input)).ok,false);
 c.adapter.execute=async()=>({sensitive:'fixture-private'});
 const ok=await run(command);assert.equal(ok.ok,true);assert.equal('value' in ok,false);
 c.adapter.execute=async()=>{throw Error('fixture-private');};
 const rejected=await run(command);assert.equal(rejected.ok,false);assert.doesNotMatch(JSON.stringify(rejected),/fixture-private/);
});
