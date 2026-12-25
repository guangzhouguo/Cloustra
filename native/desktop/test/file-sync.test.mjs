import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeFileSync} from '../file-sync.mjs';
const id='01234567-1234-4123-8123-012345678901';
function fixture(cancelled=false){
 const calls=[],target={id:'host',name:'大脑',available:true,target:{url:'https://sync.example.test/computers/'+id+'/',accountId:id}};
 const catalog={brainId:'host',entries:new Map([['host',target]]),get:value=>value==='host'?target:undefined};
 const session={fetch:async()=>({ok:true,json:async()=>({protocol:1,csrfToken:'fixture-csrf'})}),cookies:{get:async()=>[{name:'__Host-cloustra-account',value:'x'.repeat(43),httpOnly:true,secure:true},{name:'website',value:'never-forward',httpOnly:true,secure:true}]}};
 const api=createNativeFileSync({catalog,getContext:async()=>({controlSession:session}),home:new URL('http://127.0.0.1:4327/'),homeSession:session,dialog:{showOpenDialog:async()=>({canceled:cancelled,filePaths:cancelled?[]:['/synthetic/selected-folder']})},window:{},localJSON:async(path,body)=>{calls.push({path,body});return {id,sourcePath:body?.sourcePath};}});return {api,calls};
}
test('native sync uses the selected host and directory without returning account credentials to the renderer',async()=>{
 const {api,calls}=fixture();assert.deepEqual(api.targets(),[{id:'host',name:'大脑',brain:true}]);
 const result=await api.configure({requestId:id,targetId:'host',name:'工作资料',mode:'two-way',source:'folder'});assert.equal(result.sourcePath,'/synthetic/selected-folder');assert.equal(JSON.stringify(result).includes('xxxx'),false);
 assert.equal(calls[0].body.remoteUrl,'https://sync.example.test/computers/'+id+'/');assert.equal(calls[0].body.credentials.cookie,'__Host-cloustra-account='+'x'.repeat(43));assert.equal(calls[0].body.credentials.cookie.includes('never-forward'),false);
 await api.lockAccounts();assert.deepEqual(calls.at(-1),{path:'api/files/sync/lock-account',body:{all:true}});
});
test('cancelling the system directory chooser creates no task',async()=>{const {api,calls}=fixture(true);assert.deepEqual(await api.configure({requestId:id,targetId:'host',name:'工作资料',mode:'backup'}),{cancelled:true});assert.deepEqual(calls,[]);});

test('signing out while the directory chooser is open cannot create an account sync task',async()=>{
 const {promise,resolve}=Promise.withResolvers();
 const calls=[],target={id:'host',name:'目标主机',target:{url:'https://sync.example.test/',accountId:id}};
 const session={fetch:async()=>({ok:true,json:async()=>({protocol:1,csrfToken:'fixture-csrf'})}),cookies:{get:async()=>[{name:'__Host-cloustra-account',value:'x'.repeat(43),httpOnly:true,secure:true}]}};
 const api=createNativeFileSync({catalog:{get:()=>target},getContext:async()=>({controlSession:session}),
  dialog:{showOpenDialog:()=>promise},localJSON:async path=>{calls.push(path);}});
 const creation=api.configure({requestId:id,targetId:'host',name:'资料',mode:'backup'});
 await api.lockAccounts();
 resolve({canceled:false,filePaths:['/synthetic/selected-folder']});
 await assert.rejects(creation,/授权|登录|帐号/);
 assert.deepEqual(calls,['api/files/sync/lock-account']);
});

test('reusing a request id with changed settings cannot replay an earlier selection',async()=>{
 const {api,calls}=fixture();
 const input={requestId:id,targetId:'host',name:'资料',mode:'backup'};
 await api.configure(input);
 await assert.rejects(api.configure({...input,mode:'two-way'}),/编号|设置/);
 assert.equal(calls.length,1);
});
