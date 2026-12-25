import {expect,it,vi} from 'vitest';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,rmSync} from 'node:fs';
import {privateTemp as mkdtempSync} from './helpers/private-temp';
import {gitExecutable} from '../src/server/orchestration/git-runtime';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {createTeamPorts} from '../src/server/codex-team/adapters';
import {CodexServerService} from '../src/server/agent-workbench/service';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import type {RpcEvent,ServerRpc} from '../src/server/agent-workbench/connection';
import {CodexTeamService} from '../src/server/codex-team/service';

it.each([false,true])('drives isolated Codex turns and original-thread synthesis (worker clarification: %s)',async(clarify)=>{
 const dir=mkdtempSync(join(tmpdir(),'codex-team-integration-')),repo=join(dir,'source');mkdirSync(repo);
 const git=(...args:string[])=>execFileSync(gitExecutable(),args,{windowsHide:true,cwd:repo,stdio:'ignore'});
 git('init','-q');writeFileSync(join(repo,'example.txt'),'baseline');git('add','example.txt');git('-c','user.name=test','-c','user.email=test@example.invalid','commit','-qm','baseline');
 writeFileSync(join(repo,'example.txt'),'uncommitted work');
 const threads=new Map<string,string>(),prompts:{thread:string;text:string}[]=[];
 let emit:(event:RpcEvent)=>void=()=>{};
 const rpc:ServerRpc={onEvent:f=>{emit=f;return()=>{};},respond(){},reject(){},close(){},async request<T>(method:string,params:Record<string,unknown>={}):Promise<T>{
   if(method==='account/read')return {account:{type:'chatgpt'}} as T;
   if(method==='model/list')return {data:[{model:'test',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}]} as T;
   if(method==='thread/start'){const id=randomUUID();threads.set(id,String(params.cwd));return {thread:{id}} as T;}
   if(method==='turn/start'){
     const thread=String(params.threadId),id=randomUUID(),text=(params.input as {text:string}[])[0].text;
     prompts.push({thread,text});
     let reply:string;
     if(prompts.length===1)reply=JSON.stringify({tasks:[{id:'t1',tier:'hard',goal:'检查基线',acceptance:'引用文件',dependsOn:[],files:['example.txt']}]});
     else if(clarify&&prompts.length===2)reply=JSON.stringify({status:'blocked',result:'需要范围',evidence:'等待回复'});
     else if(thread===prompts[1].thread){const cwd=threads.get(thread)!;expect(readFileSync(join(cwd,'example.txt'),'utf8')).toBe('baseline');writeFileSync(join(cwd,'example.txt'),'child fix');reply=JSON.stringify({status:'done',result:{summary:'已修复'},evidence:['example.txt']});}
     else {expect(text).toContain('已修复');expect(JSON.parse(text.split('\n子任务回执：')[1])[0].workspace).toBe(threads.get(prompts[1].thread));reply='最终证据';}
     setImmediate(()=>emit({method:'turn/completed',params:{threadId:thread,turn:{id,status:'completed',items:[{type:'agentMessage',id:randomUUID(),phase:'final',text:reply}]}}}));
     return {turn:{id,status:'inProgress'}} as T;
   }
   return {} as T;
 }};
 const projectId=randomUUID(),server=new CodexServerService({rpc,directory:join(dir,'codex'),store:new CodexServerStore(join(dir,'codex/state.sqlite')),projects:()=>[{id:projectId,name:'测试',roots:[repo]}]});
 const teams=new CodexTeamService(join(dir,'teams'),createTeamPorts(server,join(dir,'teams')));
 try{
  const r=teams.create({requestId:randomUUID(),goal:'检查样本',projectId});
  if(clarify){
   await vi.waitFor(()=>expect(teams.detail(r.id).phase).toBe('attention'),{timeout:6000});
   const call=teams.detail(r.id).workers[0].call,id=randomUUID();
   expect(server.completedFollowUp(call.sessionId!,call.id)).toBeUndefined();
   server.send(call.sessionId!,{requestId:id,text:'只检查 example.txt',model:'test',effort:'medium'});
   await vi.waitFor(()=>expect(server.completedFollowUp(call.sessionId!,call.id)?.id).toBe(id));
   expect(server.completedFollowUp(call.sessionId!,id)).toBeUndefined();
   await teams.action(r.id,{action:'continue',requestId:randomUUID()});
   await vi.waitFor(()=>expect(teams.detail(r.id).workers[0].call.id).toBe(id));
   expect(teams.detail(r.id).workers[0].previous?.id).toBe(call.id);
  }
  await vi.waitFor(()=>{const state=teams.detail(r.id);expect(state.phase,JSON.stringify({error:state.error,lead:state.lead.error,workers:state.workers.map(w=>w.call.error),final:state.final.error})).toBe('completed');},{timeout:10000,interval:50});
  expect(prompts[0].thread).toBe(prompts.at(-1)!.thread);expect(prompts[1].thread).not.toBe(prompts[0].thread);
  expect(prompts).toHaveLength(clarify?4:3);
  expect(threads.size).toBe(2);expect(readFileSync(join(repo,'example.txt'),'utf8')).toBe('uncommitted work');
 }finally{await teams.close();server.close();rmSync(dir,{recursive:true,force:true});}
},15000);
