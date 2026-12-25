import express from 'express';
import {z} from 'zod';
import {ChatGptCollaboration,chatGptResultSchema} from './chatgpt-collaboration.js';
const scope=z.object({taskId:z.string().uuid(),accessCode:z.string().regex(/^[A-Za-z0-9_-]{43}$/)});
const tools=[
 {name:'get_task',description:'Read one Mac Butler collaboration brief using its task-specific handoff code. Does not grant access to other tasks or local files.',inputSchema:{type:'object',properties:{taskId:{type:'string'},accessCode:{type:'string'}},required:['taskId','accessCode'],additionalProperties:false},annotations:{readOnlyHint:true,openWorldHint:false}},
 {name:'submit_result',description:'Return one immutable result for the specified collaboration task. This does not approve results, run Codex, or write files. Never include the access code in the result.',inputSchema:{type:'object',properties:{taskId:{type:'string'},accessCode:{type:'string'},submissionId:{type:'string',description:'UUID; reuse the same UUID and result if the acknowledgement is lost.'},text:{type:'string',maxLength:6000},sourceUrl:{type:'string'},artifacts:{type:'array',maxItems:5,items:{type:'object',properties:{label:{type:'string'},url:{type:'string'}},required:['label','url'],additionalProperties:false}}},required:['taskId','accessCode','submissionId','text'],additionalProperties:false},annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false}},
];
/** Only loopback clients may use this bridge. Public/mobile APIs retain pairing + CSRF.
 * Discovery is public to local MCP clients; every data-bearing tool requires a scoped code. */
export function chatGptMcpRoute(service?:ChatGptCollaboration){
 const router=express.Router();
 router.use((_req,res,next)=>{res.setHeader('Cache-Control','no-store');if(res.locals.accessMode!=='local')return res.status(403).json({code:'LOCAL_ONLY'});if(!service)return res.status(503).json({code:'CHATGPT_DISABLED'});next();});
 router.post('/',express.json({limit:'48kb',inflate:false,type:'application/json'}),(req,res)=>{
  if(!req.is('application/json'))return res.sendStatus(415);
  const parsed=z.object({jsonrpc:z.literal('2.0'),id:z.union([z.string().max(100),z.number().int()]).optional(),method:z.string().max(100),params:z.unknown().optional()}).strict().safeParse(req.body);
  if(!parsed.success)return res.status(400).json({jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}});
  const {id,method,params}=parsed.data;if(id===undefined)return res.sendStatus(202);
  const reply=(result:unknown)=>res.json({jsonrpc:'2.0',id,result});
  if(method==='initialize')return reply({protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'mac-butler-chatgpt',version:'1.0.0'}});
  if(method==='ping')return reply({});if(method==='tools/list')return reply({tools});
  if(method==='resources/list')return reply({resources:[]});if(method==='resources/templates/list')return reply({resourceTemplates:[]});if(method==='prompts/list')return reply({prompts:[]});
  if(method!=='tools/call')return res.json({jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}});
  try{
   const call=z.object({name:z.enum(['get_task','submit_result']),arguments:z.unknown()}).strict().parse(params);
   let result:unknown;
   if(call.name==='get_task'){const a=scope.strict().parse(call.arguments);service!.authorize(a.taskId,a.accessCode);const job=service!.get(a.taskId);result={taskId:job.id,status:job.status,objective:job.objective,instruction:job.instruction,mode:job.mode,result:job.result};}
   else{const a=scope.extend({submissionId:z.string().uuid(),...chatGptResultSchema.shape}).strict().parse(call.arguments);service!.authorize(a.taskId,a.accessCode);const job=service!.submit(a.taskId,a.submissionId,{text:a.text,sourceUrl:a.sourceUrl,artifacts:a.artifacts},'mcp');result={taskId:job.id,status:job.status,digest:job.result?.digest,next:'Result saved. The user can continue in Mac Butler for Codex verification and DSH integration.'};}
   return reply({content:[{type:'text',text:JSON.stringify(result)}]});
  }catch(error){return reply({isError:true,content:[{type:'text',text:JSON.stringify({error:error instanceof z.ZodError?'INVALID_INPUT':/^CHATGPT_[A-Z_]+$/.test(String((error as any)?.code))?(error as any).code:'CHATGPT_TOOL_FAILED'})}]});}
 });
 router.use((_req,res)=>res.sendStatus(405));
 const errors:express.ErrorRequestHandler=(_e,_q,res,_n)=>{res.status(400).json({code:'INVALID_INPUT'});};router.use(errors);return router;
}
