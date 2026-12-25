import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {RoomCoordinatorService} from '../src/server/room-coordinator/service';
import {RoomMatcher} from '../src/server/room-coordinator/matcher';
import type {RoomExecutor} from '../src/server/room-coordinator/native-executor';
import {DeepSeekRoomRouter} from '../src/server/room-coordinator/router';
import type {RoomDecision} from '../src/shared/room-coordinator';
import type {CodexDelivery} from '../src/shared/codex-sync';

it('routes 100 different messages across 10 rooms, preserves originals and replies through retries and restarts',async()=>{
 const path=mkdtempSync(join(tmpdir(),'room-hybrid-100-'));
 const workspace=new WorkspaceStore(join(path,'workspace.sqlite'));
 const receipts=new Map<string,CodexDelivery>(),sent:string[]=[];
 const routerCalls:string[]=[];
 let next:RoomDecision|undefined;
 const router=new DeepSeekRoomRouter(()=>({model:'deepseek-flash',baseUrl:'https://api.deepseek.com',apiKey:'test-only',revision:'1'}),
  async(_url,options)=>{
   const request=JSON.parse(String(options?.body));routerCalls.push(JSON.parse(request.messages.at(-1).content).text);
   if(!next)throw Error('unexpected paid route');
   return Response.json({content:[{type:'text',text:JSON.stringify(next)}]});
  });
 const executor:RoomExecutor={
  async create(project,id,title,guard){guard();const worker=workspace.createSessionDraft(id,project,title,path);workspace.bindSession(worker.id,'worker-'+worker.id);workspace.publishSession(worker.id);return workspace.getSession(worker.id)!;},
  async send(task,guard){guard();expect(receipts.has(task.requestId)).toBe(false);sent.push(task.input);
   const receipt:CodexDelivery={id:task.requestId,requestId:task.requestId,threadId:task.nativeThreadId!,text:task.input,status:'running',turnId:randomUUID(),createdAt:'now',updatedAt:'now',error:null};receipts.set(task.requestId,receipt);return receipt;},
  async observe(task){const r=receipts.get(task.requestId);return {receipt:r?{...r,status:'completed'}:null,turn:r?{id:r.turnId!,status:'completed'}:null,text:r?'原回复\n'+r.text:'',pending:0,manual:false};},
  async read(){throw Error('unexpected worker history scan');},async stop(){}
 };
 // The transport is synthetic; routing, storage, model protocol, ownership and delivery lifecycle are real.
 const matcher=new RoomMatcher(async docs=>docs.map(()=>null));
 const options={workspace,dataDir:join(path,'rooms'),executor,router,matcher,autoStart:false};
 let service=new RoomCoordinatorService(options);
 try{
  for(let index=0;index<10;index++){
   const project=workspace.importProject('hybrid:'+index,'路线 '+index,[path]),main=service.ensure(project.id);
   const mainId=main.id;
   const a=await executor.create(project.id,randomUUID(),'气象档案',()=>{});
   const b=await executor.create(project.id,randomUUID(),'行程安排',()=>{});
   const prefix='第'+index+'组';
   const rule='气象档案：'+prefix+'，以后遇到下雨，把外滩换成上博。';
   const input=[rule,'行程安排：'+prefix+'，预订周六的行程。','根据气象档案，把行程安排改成参观上博。','继续','给我分析两个方案 '+index,'新建会话：校对发票 '+index,'继续吧','交给哪一个比较好 '+index,'气象档案：'+prefix+'，查降水概率。','请保持原格式\n  '+index+'  '];
   let newWorker='',lastTask='';
   for(const [i,text] of input.entries()){
    const id=randomUUID(),calls=routerCalls.length;
    next=i===4?{action:'delegate',sessionId:a.id}:i===7?{action:'delegate',sessionId:b.id}:undefined;
    const body={requestId:id,text,...(i===9?{taskId:lastTask}:{})};
    await service.send(mainId,body,()=>{});await service.send(mainId,body,()=>{});
    for(let k=0;k<4;k++)await service.tick();
    if(i===7){
     const view=service.view(mainId);expect(view.choices).toEqual([]);
     await service.close();service=new RoomCoordinatorService(options);service.authorize(mainId,()=>{});
     await service.send(mainId,body,()=>{});
     for(let k=0;k<4;k++)await service.tick();
    }
    expect(service.view(mainId).room.error).toBe('');
    const receipt=[...receipts.values()].at(-1)!;expect(receipt.text).toBe(text);
    if(i===5)newWorker=receipt.threadId;
    expect(receipt.threadId).toBe(i===5||i===6?newWorker:[1,2,3,7].includes(i)?'worker-'+b.id:'worker-'+a.id);
    if(i===5)expect([a.nativeThreadId,b.nativeThreadId]).not.toContain(newWorker);
    if(i===2)expect(service.references(b.id)).toContainEqual(expect.objectContaining({sessionId:a.id,text:rule}));
    if(i===8)lastTask=service.view(mainId).tasks.find(t=>t.sourceMessageId===id)!.id;
    expect(routerCalls.length-calls).toBe(i===4||i===7?1:0);
    expect(service.view(mainId).detail.items.slice(-2).map(m=>m.text)).toEqual([text,'原回复\n'+text]);
   }
   expect(service.view(mainId).detail.items).toHaveLength(20);
  }
  expect(sent).toHaveLength(100);expect(receipts.size).toBe(100);expect(routerCalls).toHaveLength(20);
 }finally{await service.close();workspace.close();rmSync(path,{recursive:true,force:true});}
});
