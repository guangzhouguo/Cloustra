import {z} from 'zod';
import type {ServerAnswer,ServerPrompt} from '../../shared/agent-workbench.js';
import {parseNativeForm} from './forms.js';
const special=z.union([z.object({kind:z.enum(['root','minimal','tmpdir','slash_tmp'])}).strict(),z.object({kind:z.literal('project_roots'),subpath:z.string().nullable()}).strict(),z.object({kind:z.literal('unknown'),path:z.string(),subpath:z.string().nullable()}).strict()]);
const path=z.union([z.object({type:z.literal('path'),path:z.string()}).strict(),z.object({type:z.literal('glob_pattern'),pattern:z.string()}).strict(),z.object({type:z.literal('special'),value:special}).strict()]);
const permissions=z.object({network:z.object({enabled:z.boolean().nullable()}).strict().nullish(),fileSystem:z.object({read:z.array(z.string()).nullable(),write:z.array(z.string()).nullable(),globScanMaxDepth:z.number().int().nonnegative().optional(),entries:z.array(z.object({path,access:z.enum(['read','write','deny'])}).strict()).optional()}).strict().nullish()}).strict();
export interface NativePrompt {prompt:ServerPrompt;answer:(input:ServerAnswer)=>unknown}
const detail=(...values:unknown[])=>values.filter(v=>typeof v==='string').join('\n');
const decision=(input:ServerAnswer,allowed:NonNullable<ServerPrompt['decisions']>)=>{if(!input.decision||!allowed.includes(input.decision))throw Error('原生请求不支持这个决定。');return input.decision;};
const choices:NonNullable<ServerPrompt['decisions']>=['accept','decline','cancel'];
export function parseNativePrompt(id:string,method:string,p:Record<string,unknown>):NativePrompt{
 if(method==='item/commandExecution/requestApproval'||method==='item/fileChange/requestApproval'){
  const offered=p.availableDecisions,allowed=Array.isArray(offered)?choices.filter(d=>offered.includes(d)):choices;
  const title=method.includes('fileChange')?'允许修改这些文件？':p.kind==='writeStdin'?'允许向终端输入？':p.kind==='humanCommand'?'请确认这次人工审批命令':'允许执行此命令？';
  return {prompt:{id,kind:'approval',title,detail:detail(p.reason,p.command,p.cwd),decisions:allowed},answer:input=>({decision:decision(input,allowed)})};
 }
 if(method==='item/permissions/requestApproval'){
  const profile=permissions.parse(p.permissions),granted={...profile.network?{network:profile.network}:{},...profile.fileSystem?{fileSystem:profile.fileSystem}:{}};
  return {prompt:{id,kind:'approval',title:'允许本轮任务申请的权限？',detail:detail(p.reason,JSON.stringify(granted,null,2)),decisions:['accept','decline']},answer:input=>({permissions:decision(input,['accept','decline'])==='accept'?granted:{},scope:'turn'})};
 }
 if(method==='item/tool/requestUserInput'){
  const questions=z.array(z.object({id:z.string().min(1),question:z.string(),isSecret:z.boolean().optional(),options:z.array(z.object({label:z.string()})).nullish()})).min(1).parse(p.questions);
  if(new Set(questions.map(q=>q.id)).size!==questions.length)throw Error('原生问题编号重复。');
  return {prompt:{id,kind:'question',title:'Codex 需要你的回答',detail:'',questions:questions.map(q=>({id:q.id,question:q.question,secret:q.isSecret,required:true,options:q.options?.map(o=>o.label)??[]}))},answer:input=>{
   const answers:Record<string,{answers:string[]}>=Object.create(null);for(const q of questions){const value=input.answers?.[q.id];if(!value?.trim())throw Error('请回答每个问题。');answers[q.id]={answers:[value]};}return {answers};
  }};
 }
 if(method==='mcpServer/elicitation/request'){
  if(p.mode==='url'){
   const url=new URL(String(p.url));if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('原生授权地址不受支持。');
   return {prompt:{id,kind:'url',title:'工具需要在网页中确认',detail:detail(p.message),url:url.href,decisions:choices},answer:input=>({action:decision(input,choices),content:null,_meta:null})};
  }
  if(p.mode!=='form')throw Error('此原生表单模式尚未支持。');
  const form=parseNativeForm(p.requestedSchema);
  return {prompt:{id,kind:'question',title:'工具需要补充信息',detail:detail(p.message),questions:form.fields,decisions:choices},answer:input=>{
   const action=input.decision??'accept';if(!choices.includes(action))throw Error('原生表单决定无效。');return {action,content:action==='accept'?form.read(input.answers):null,_meta:null};
  }};
 }
 throw Error('此客户端尚未支持这类原生请求。');
}
