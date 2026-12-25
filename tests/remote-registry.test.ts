import {expect,it} from 'vitest';
import {matchRemoteCall,validateRemoteCall,REMOTE_CONTRACTS,classifyRemoteRoute,assertRemoteRouteCoverage} from '../src/shared/remote/registry.js';

it('matches only registered business destinations and rejects ambiguous paths and queries',()=>{
 expect(matchRemoteCall('POST','/api/public/admin/invite',{})).toBeNull();
 expect(matchRemoteCall('GET','/api/bootstrap')).toEqual({operation:'core.bootstrap',params:{},query:{}});
 for(const path of ['https://example.test/api/bootstrap','//example.test/api/bootstrap','/api/apps/codex/sessions/a%2fb','/api/apps/codex/sessions/a%5cb','/api/apps/codex/sessions/%252f','/api/../api/bootstrap','/api/bootstrap#x','/api/apps/codex/sessions?limit=2&limit=3'])expect(matchRemoteCall('GET',path),path).toBeNull();
 expect(matchRemoteCall('GET','/api/bootstrap?headers=x')).toBeNull();
});
it('rejects wire authority, unknown operations, invalid parameters and oversized JSON bodies',()=>{
 const call={operation:'core.bootstrap',params:{},query:{}};
 for(const extra of [{headers:{host:'localhost'}},{accessMode:'local'},{principal:{}},{url:'/api/public/admin/invite'},{token:'secret'}])expect(()=>validateRemoteCall({...call,...extra})).toThrow();
 for(const operation of ['toString','__proto__','local.open','unknown'])expect(()=>validateRemoteCall({...call,operation})).toThrow();
 expect(()=>validateRemoteCall({...call,params:{id:'extra'}})).toThrow();
 expect(()=>validateRemoteCall({operation:'core.chat',params:{},query:{},body:{requestId:'fixture-request',model:'deepseek-v4-flash',text:'x'.repeat(50001)}})).toThrow();
});
it('classifies domain and transport routes without advertising unimplemented business handlers',()=>{
 expect(classifyRemoteRoute('GET','/api/bootstrap')).toBe('business');
 expect(classifyRemoteRoute('GET','/api/developer/status')).toBe('business');
 expect(classifyRemoteRoute('GET','/api/cloud/state')).toBe('cloud-only');
 expect(classifyRemoteRoute('POST','/api/cloud/messages')).toBe('cloud-only');
 expect(classifyRemoteRoute('GET','/api/paint/library')).toBe('business');
 expect(classifyRemoteRoute('POST','/api/direct/peers')).toBe('control');
 expect(classifyRemoteRoute('POST','/api/upload-transfers')).toBe('cloud-only');
 expect(classifyRemoteRoute('POST','/api/public/admin/invite')).toBe('local-only');
 expect(classifyRemoteRoute('GET','/assets/app.js')).toBe('static');
 expect(matchRemoteCall('GET','/api/paint/library')).not.toBeNull();
 expect(()=>assertRemoteRouteCoverage([{method:'GET',path:'/api/new-unclassified-route'}])).toThrow(/unclassified/i);
 expect(new Set(REMOTE_CONTRACTS.map(c=>c.operation)).size).toBe(REMOTE_CONTRACTS.length);
});

it('keeps local and paired LAN Agent controls outside public and direct business routes',()=>{
 for(const path of ['/api/agents/capabilities','/api/agents/feature','/api/agents/devices','/api/agents/devices/11111111-1111-4111-8111-111111111111/permissions','/api/harness/sessions','/api/harness/sessions/11111111-1111-4111-8111-111111111111/messages','/api/handoffs','/api/handoffs/11111111-1111-4111-8111-111111111111/approve']){
  for(const method of ['GET','POST']){
   expect(isPublicPolicyRoute(method,path)).toBe(false);
   expect(matchRemoteCall(method,path,method==='POST'?{}:undefined)).toBeNull();
   expect(classifyRemoteRoute(method,path)).toBeNull();
  }
 }
});

import {readFileSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {isPublicPolicyRoute} from '../src/server/public-policy.js';
/** Inventory real mount points rather than maintaining a second test route list.
 * A new public route in a mounted module must have an explicit classification. */
function publicRouteInventory(){
 const appPath=resolve('src/server/app.ts'),appSource=readFileSync(appPath,'utf8'),imports=new Map<string,string>();
 for(const match of appSource.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)){
  for(const name of match[1].split(',').map(value=>value.trim()).filter(value=>!value.startsWith('type ')))imports.set(name,resolve(dirname(appPath),match[2].replace(/\.js$/,'.ts')));
 }
 const mounted=[{file:appPath,prefix:'',factory:''}];
 for(const match of appSource.matchAll(/app\.use\(['"]([^'"]+)['"],\s*(\w+)\(/g)){
  const file=imports.get(match[2]);if(file)mounted.push({file,prefix:match[1],factory:match[2]});
 }
 const routes:Array<{method:string;path:string}>=REMOTE_CONTRACTS.map(({method,path})=>({method,path}));
 for(const {file,prefix,factory} of mounted){
  let source=readFileSync(file,'utf8');
  if(factory){const start=source.indexOf('export function '+factory+'(');if(start<0)continue;source=source.slice(start);const end=source.indexOf('\nexport function ',1);if(end>=0)source=source.slice(0,end);}
  const constants=new Map([...source.matchAll(/(?:const\s+|,)\s*(\w+)\s*=\s*['"]([^'"]+)['"]/g)].map(match=>[match[1],match[2]]));
  for(const match of source.matchAll(/(?:app|router)\.(get|post|put|delete|patch)\(\s*((?:['"][^'"]*['"]|\w+)(?:\s*\+\s*['"][^'"]*['"])?)/g)){
   const pieces=match[2].split(/\s*\+\s*/).map(value=>/^["']/.test(value)?value.slice(1,-1):constants.get(value));
   if(pieces.some(value=>value===undefined))throw Error('Route inventory cannot resolve '+match[2]);
   const path=pieces.join('');routes.push({method:match[1].toUpperCase(),path:prefix+(path==='/'?'':path)});
  }
 }
 return routes.map(route=>({...route,path:route.path.replace(/:app\b/g,'codex').replace(/:page\b/g,'1').replace(/:index\b/g,'0').replace(/:[A-Za-z]+/g,'11111111-1111-4111-8111-111111111111')})).filter(route=>isPublicPolicyRoute(route.method,route.path));
}
it('requires an explicit classification for every mounted public API route',()=>{
 const routes=publicRouteInventory();expect(routes.length).toBeGreaterThan(80);
 expect(()=>assertRemoteRouteCoverage(routes)).not.toThrow();
 expect(()=>assertRemoteRouteCoverage([...routes,{method:'POST',path:'/api/apps/codex/new-public-operation'}])).toThrow(/unclassified/i);
});

it('registers strict public Agent settings reads and added-ledger writes',()=>{
 const path='/api/workspace/codex/sessions/11111111-1111-4111-8111-111111111111/settings';
 const read=matchRemoteCall('GET',path),write=matchRemoteCall('POST',path,{revision:0,collaboration:'execute_reply'});
 expect(read?.operation).toBe('codex.agentSettings');expect(write?.operation).toBe('codex.updateAgentSettings');
 expect(classifyRemoteRoute('GET',path)).toBe('business');expect(classifyRemoteRoute('POST',path)).toBe('business');
 expect(isPublicPolicyRoute('GET',path)).toBe(true);expect(isPublicPolicyRoute('POST',path)).toBe(true);
 expect(REMOTE_CONTRACTS.find(c=>c.operation===write?.operation)).toMatchObject({receiptOwner:'ledger',mutation:'receipt'});
 expect(matchRemoteCall('POST',path,{revision:0,agent:'codex',approvalPolicy:'never'})).toBeNull();
 expect(matchRemoteCall('POST',path,{revision:-1,collaboration:'execute_reply'})).toBeNull();
 expect(matchRemoteCall('GET',path+'?authority=local')).toBeNull();
});

it('exposes room pickers as project-scoped reads and keeps model choices exclusive to fresh ZCode sessions',()=>{
 const projectId='11111111-1111-4111-8111-111111111111';
 const sourceSessionId='22222222-2222-4222-8222-222222222222';
 const requestId='33333333-3333-4333-8333-333333333333';
 for(const [suffix,operation] of [['codex/sessions','workspace.codexOptions'],['zcode/models','workspace.zcodeModels']]){
  const path='/api/workspace/projects/'+projectId+'/'+suffix;
  expect(matchRemoteCall('GET',path)).toMatchObject({operation,params:{id:projectId}});
  expect(isPublicPolicyRoute('GET',path)).toBe(true);
  expect(matchRemoteCall('POST',path,{})).toBeNull();
  expect(matchRemoteCall('GET',path+'?path=/')).toBeNull();
 }
 const create=(fields:object)=>matchRemoteCall('POST','/api/workspace/sessions',{requestId,projectId,title:'Test',...fields});
 expect(create({agent:'codex',sourceSessionId})).toBeTruthy();
 const antigravityWorkspace='1'.repeat(64);
 expect(create({agent:'antigravity',antigravityWorkspace,model:'flash'})).toBeTruthy();
 for(const input of [{agent:'codex',antigravityWorkspace},{agent:'zcode',antigravityWorkspace},
  {agent:'antigravity',antigravityWorkspace,sourceSessionId},{agent:'antigravity',antigravityWorkspace:'/tmp/test'},
  {agent:'antigravity',antigravityWorkspace,access:'full'}])expect(create(input)).toBeNull();
 const model='host/second',reasoningLevel='high';
 expect(create({agent:'zcode',model,reasoningLevel})).toBeTruthy();
 for(const input of [
  {agent:'codex',model},{agent:'codex',sourceSessionId,mode:'native'},{agent:'codex',sourceSessionId,settings:{}},
  {agent:'zcode',model,sourceSessionId:'sess_'+sourceSessionId},{agent:'zcode',reasoningLevel},
  {agent:'zcode',model,reasoningLevel:'high\nbad'},{agent:'zcode',model:'name\nbad'}
 ])expect(create(input)).toBeNull();
});
