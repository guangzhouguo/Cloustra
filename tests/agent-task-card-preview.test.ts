import {afterEach,expect,it,vi} from 'vitest';
import express from 'express';
import {randomUUID} from 'node:crypto';
import {TaskFacade} from '../src/server/orchestration/task-facade';
import {CodeProductService} from '../src/server/orchestration/code-product';
import {SmartTaskService} from '../src/server/orchestration/smart-task-service';
import {agentTaskRoutes} from '../src/server/orchestration/agent-task-routes';
import {boundedCardContent,savedCardFiles} from '../src/server/orchestration/task-card-content';
import {isAllowedPublicRequest} from '../src/server/public-policy';
const closes:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of closes.splice(0))await close();});
const write=(key:string,path:string,before:string|null,after:string|null,state='applied')=>({key:'effect:main:'+key,value:{kind:'write',state,files:[{path,before,after}]}});
it('recovers the unique saved document endpoint independently of key ordering and omits deletes, cycles, branches and pending effects',()=>{
 const records=[write('z','report.md',null,'# First'),write('a','report.md','# First','# Latest'),write('x','removed.md','old',null),write('b','cycle.md','A','B'),write('c','cycle.md','B','A'),write('d','fork.md','A','B'),write('e','fork.md','A','C'),write('f','pending.md',null,'pending','prepared'),write('g','outside.md',null,'outside')];
 expect(savedCardFiles(records,['report.md','removed.md','cycle.md','fork.md','pending.md'])).toEqual([{path:'report.md',before:null,after:'# Latest'}]);
});
it('bounds transported excerpts and never includes original bytes or arbitrary code',()=>{
 const result=boundedCardContent('x'.repeat(20000),'x'.repeat(900000),[{path:'report.md',before:null,after:'A'.repeat(30000)},{path:'secret.ts',before:null,after:'token'}]);
 expect(result.objective).toHaveLength(12000);expect(result.result).toHaveLength(800000);expect(result.files).toEqual([{path:'report.md',before:null,after:'A'.repeat(24000)}]);
});
it('reads a completed code cover from saved receipts without detail, tree validation or executor refresh',()=>{
 const detail=vi.fn(()=>{throw Error('Full detail is forbidden for cards');}),session={snapshot:()=>({run:{status:'completed',finalReport:'Saved report'}}),receipts:()=>[{key:'final',value:{ownFiles:['report.md']}},write('write','report.md',null,'# Saved document\nBody')]};
 const service={db:{prepare:()=>({get:()=>({previewId:'p',state:'ready'})})},previewRow:()=>({value:JSON.stringify({objective:'Saved objective'})}),session:()=>session,detail} as unknown as CodeProductService;
 expect(CodeProductService.prototype.cardContent.call(service,randomUUID())).toEqual({objective:'Saved objective',result:'Saved report',files:[{path:'report.md',before:null,after:'# Saved document\nBody'}]});expect(detail).not.toHaveBeenCalled();
});
it('projects a saved parent through its actual child without refreshing or resolving the full task',()=>{
 const id='a'.repeat(32),child=randomUUID(),read=vi.fn(()=>({objective:'Child',result:null,files:[{path:'report.md',before:null,after:'# Report'}]}));
 const detail=vi.fn((_id,refresh)=>{expect(refresh).toBe(false);return {title:'Parent',executions:[{kind:'code',nativeId:child,result:'Saved',collaboration:{participants:[{kind:'code',nativeId:child}]}}]};});
 const facade=new TaskFacade({superagent:{detail} as any,code:{cardContent:read,detail:()=>{throw Error('heavy read');}} as any});
 expect(facade.cardContent('super:'+id)).toMatchObject({objective:'Parent',files:[{path:'report.md',after:'# Report'}]});expect(read).toHaveBeenCalledWith(child);expect(detail).toHaveBeenCalledTimes(1);
});
it('reads a saved text result without opening its Codex detail or listing other tasks',()=>{
 const forbidden=vi.fn(()=>{throw Error('Native detail should not be opened');});
 const service={raw:()=>({objective:'Text task',answer:null,mainAgent:'dsh-deepseek',codexRunId:'existing'}),leader:{get:()=>({answer:'Saved answer'})},options:{host:{detail:forbidden}},list:forbidden} as unknown as SmartTaskService;
 expect(SmartTaskService.prototype.cardContent.call(service,randomUUID())).toEqual({objective:'Text task',result:'Saved answer',files:[]});expect(forbidden).not.toHaveBeenCalled();
});
it('keeps preview reads behind paired access, rejects query paths, and never adds a write operation',async()=>{
 const id=randomUUID(),facade=new TaskFacade({orchestration:{smart:{cardContent:()=>({objective:'Existing task',result:'Saved result',files:[]})}} as any}),app=express();
 app.use((req,res,next)=>{res.locals.accessMode='public';if(req.headers['test-paired']==='yes')res.locals.publicSession={id:'paired'};next();});app.use('/api/agent-tasks',agentTaskRoutes(facade));
 const server=app.listen(0,'127.0.0.1');closes.push(()=>new Promise<void>(resolve=>{server.closeAllConnections();server.close(()=>resolve());}));await new Promise<void>(resolve=>server.once('listening',resolve));
 const path='/api/agent-tasks/text:'+id+'/preview',url='http://127.0.0.1:'+(server.address() as any).port+path,headers={'test-paired':'yes'};
 expect((await fetch(url)).status).toBe(403);expect(await(await fetch(url,{headers})).json()).toEqual({objective:'Existing task',result:'Saved result',files:[]});
 expect((await fetch(url+'?path=/etc/passwd',{headers})).status).toBe(400);expect((await fetch(url,{method:'POST',headers})).status).toBe(404);
 expect(isAllowedPublicRequest('GET',path)).toBe(true);expect(isAllowedPublicRequest('POST',path)).toBe(false);
});
