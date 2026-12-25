import express from 'express';
import {z} from 'zod';
import {GptPlanService,planSubmitSchema,planReviseSchema} from './gpt-plan.js';
import type {GptPlanDetail} from '../../shared/gpt-plan.js';
function toolDetail(d:GptPlanDetail){const v=d.revisions.at(-1)!;return {id:d.id,revision:v.revision,cancelled:d.cancelled,plan:v.plan,result:d.result,error:v.error,nextPollMs:d.result?.active?15000:null,history:d.revisions.map(r=>({revision:r.revision,taskId:r.taskId,reason:r.reason})),note:'Only the latest execution is returned. Earlier tasks and evidence remain in Mac Butler. GPT usage is unknown; execution completion is not final user acceptance.'};}
const uuid=z.string().uuid();
const scope=z.object({planId:uuid}).strict();
const action=scope.extend({requestId:uuid,reason:z.string().trim().min(1).max(1000).optional()});
const specs=[
 ['get_execution_capabilities','Read permitted text operations and frozen code contract IDs/digests before proposing a plan. No arbitrary shell, browser, filesystem paths or final acceptance.',z.object({}).strict(),true],
 ['submit_plan','Execute a user-requested plan through the host-selected single lead. Text uses supplied material only; code runs only in an allowed frozen contract. Saves durable identity before execution. Reuse requestId with identical input after a lost acknowledgement. Steps are instructions to the lead, not independent shell commands.',planSubmitSchema,false],
 ['get_execution_status','Read one plan and its lead result, tests and bounded changes. Completion is not user acceptance. Poll no more often than every 15 seconds. Do not resubmit a plan because it is still running.',scope,true],
 ['revise_plan','Create a new revision after a completed or failed execution, preserving old results. Same target and contract only; max three revisions. Never use this to repeat an unknown or cancelled operation.',planReviseSchema,false],
 ['continue_execution','Explicitly continue an existing ready/paused task after checking its status. Unknown provider outcomes require reconciliation first.',action,false],
 ['reconcile_execution','Inspect durable receipts only; never resubmit model requests or replay side effects.',action,false],
 ['cancel_execution','Persist a stop request for this plan and its owned execution; preserves records and blocks new revisions. Remote billing termination can be unconfirmed.',action,false],
] as const;
export const planTools=specs.map(([name,description,schema,readOnlyHint])=>({name,description,inputSchema:z.toJSONSchema(schema,{io:'input'}),annotations:{readOnlyHint,destructiveHint:false,idempotentHint:true,openWorldHint:!readOnlyHint}}));
export function planMcpRoute(service?:GptPlanService,options?:{authorize:(req:express.Request)=>string;challenge?:string}){
 const r=express.Router();r.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');if(!service)return res.status(503).json({code:'PLAN_DISABLED'});next();});
 r.post('/',express.json({limit:'32kb',inflate:false}),async(req,res)=>{
  if(!req.is('application/json'))return res.sendStatus(415);
  let owner:string;try{if(options)owner=options.authorize(req);else{if(res.locals.accessMode!=='local')return res.status(403).json({code:'LOCAL_ONLY'});owner=service!.authorize(req.headers.authorization?.replace(/^Bearer /,'')??'');}}catch{if(options?.challenge)res.setHeader('WWW-Authenticate',options.challenge);return res.status(401).json({code:'PLAN_ACCESS_DENIED'});}
  const p=z.object({jsonrpc:z.literal('2.0'),id:z.union([z.string().max(100),z.number().int()]).optional(),method:z.string().max(100),params:z.unknown().optional()}).strict().safeParse(req.body);
  if(!p.success)return res.status(400).json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}});
  const {id,method,params}=p.data;if(id===undefined)return res.sendStatus(202);const reply=(result:unknown)=>res.json({jsonrpc:'2.0',id,result});
  if(method==='initialize')return reply({protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'mac-butler-dsh',version:'1.0.0'},instructions:'Use get_execution_capabilities before submitting. Only act on the user’s explicit task. Plan steps are execution guidance, not permission. Poll status with a 15-second or longer interval. Never repeat unknown work. User final acceptance remains in Mac Butler. No access to existing unrelated tasks, credentials or arbitrary shell. GPT token usage is unknown.'});
  if(method==='ping')return reply({});if(method==='tools/list')return reply({tools:planTools});
  if(method==='resources/list')return reply({resources:[]});if(method==='resources/templates/list')return reply({resourceTemplates:[]});if(method==='prompts/list')return reply({prompts:[]});
  if(method!=='tools/call')return res.json({jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}});
  // MCP arguments may be omitted for zero-argument tools. Transport metadata never grants authority.
  try{const call=z.object({name:z.string().min(1).max(100),arguments:z.record(z.string(),z.unknown()).default({}),_meta:z.record(z.string(),z.unknown()).optional()}).strict().parse(params);let result:unknown;
   switch(call.name){
    case 'get_execution_capabilities':z.object({}).strict().parse(call.arguments);result=service!.catalog(owner);break;
    case 'submit_plan':result=toolDetail(await service!.submit(call.arguments,owner));break;
    case 'get_execution_status':result=toolDetail(service!.detail(scope.parse(call.arguments).planId,owner));break;
    case 'revise_plan':result=toolDetail(await service!.revise(call.arguments,owner));break;
    case 'continue_execution':case 'reconcile_execution':case 'cancel_execution':{const {planId,...a}=action.parse(call.arguments);result=toolDetail(await service!.action(planId,{...a,action:call.name==='continue_execution'?'continue':call.name==='reconcile_execution'?'reconcile':'cancel'},owner));break;}
    default:throw Error('Unknown tool');
   }
   return reply({content:[{type:'text',text:JSON.stringify(result)}]});
  }catch(e){return reply({isError:true,content:[{type:'text',text:JSON.stringify({error:e instanceof z.ZodError?'INVALID_INPUT':/^[A-Z][A-Z0-9_]+$/.test(String((e as any)?.code))?(e as any).code:'PLAN_TOOL_FAILED'})}]});}
 });
 r.use((_req,res)=>res.sendStatus(405));r.use(((e,_q,res,_n)=>res.status(e?.type==='entity.too.large'?413:400).json({code:'INVALID_INPUT'})) as express.ErrorRequestHandler);return r;
}
