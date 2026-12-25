import {it,expect,vi} from 'vitest';
import {serverConversationItems} from '../src/shared/agent-workbench';
import {createServerUwPorts} from '../src/server/agent-workbench/uw-ports';
it('projects messages into the same conversation UI without losing generated images or tool groups',()=>{
 const image={id:'pic',name:'cat.png',url:'/api/session-images/pic'};
 const items=serverConversationItems({state:'running',turnId:'t',messages:[{id:'u',role:'user',text:'draw',turnId:'t'},{id:'x',role:'tool',text:'run',turnId:'t',kind:'commandExecution',activityStatus:'completed'},{id:'a',role:'assistant',text:'',turnId:'t',images:[image]}]});
 expect(items[0].kind).toBe('userMessage');expect(items[1]).toMatchObject({kind:'commandExecution',turnStatus:'inProgress',activityStatus:'completed'});expect(items[2]).toMatchObject({kind:'agentMessage',images:[image]});
});
it('routes UW history, status, submissions and receipts by owner without touching the desktop bridge',async()=>{
 const detail={items:[{turnId:'t',text:'server'}],session:{id:'server'}};
 const server={hasSession:(id:string)=>id==='server',fileDetail:vi.fn(()=>detail),catalog:()=>({connected:true,account:'chatgpt'}),session:()=>({state:'completed',turnId:'t',updatedAt:'now'}),deliveries:vi.fn(()=>[{requestId:'r'}]),sendDocument:vi.fn(async()=>({requestId:'r'}))};
 const adapter={read:vi.fn(async()=>({session:{id:'old'}})),readTurn:vi.fn()};const legacy={status:vi.fn(),list:vi.fn(),send:vi.fn(),submit:vi.fn(),receipt:vi.fn(),reconcile:vi.fn()};
 const ports=createServerUwPorts(server as never,adapter as never,legacy as never);
 expect(await ports.adapter.read('server')).toBe(detail);expect((await ports.adapter.readTurn('server','t')).items).toHaveLength(1);
 expect((await ports.codexSync.status('server')).canSend).toBe(true);
 await ports.codexSync.submit!('server',{requestId:'r',text:'hello'});expect(server.sendDocument).toHaveBeenCalledTimes(1);
 expect(await ports.codexSync.receipt!('server','r')).toEqual({requestId:'r'});expect(legacy.submit).not.toHaveBeenCalled();expect(legacy.status).not.toHaveBeenCalled();
 await ports.adapter.read('old');expect(adapter.read).toHaveBeenCalledWith('old',undefined);
 await ports.codexSync.submit!('old',{requestId:'r',text:'old'});expect(legacy.submit).toHaveBeenCalledOnce();
});
it('permits an image-only message but rejects an empty submission',async()=>{
 const {serverSendSchema}=await import('../src/shared/agent-workbench');const body={requestId:'11111111-1111-4111-8111-111111111111',text:'',model:'test',effort:'low'};
 expect(serverSendSchema.parse({...body,text:'  preserve this\n'}).text).toBe('  preserve this\n');expect(serverSendSchema.safeParse({...body,text:' \n '}).success).toBe(false);
 expect(serverSendSchema.safeParse({...body,attachmentIds:['22222222-2222-4222-8222-222222222222']}).success).toBe(true);expect(serverSendSchema.safeParse(body).success).toBe(false);
});
it('reads the Server account and rates without returning authentication fields or offering reset writes',async()=>{
 const {readServerAccount}=await import('../src/server/agent-workbench/account');
 const request=vi.fn(async(method:string)=>method==='account/read'?{account:{type:'chatgpt',email:'server@example.test',planType:'pro',id:'one',accessToken:'private'}}:{accountId:'one',rateLimitsByLimitId:{codex:{primary:{usedPercent:35,windowDurationMins:300,resetsAt:1793271600}}}});
 const view=await readServerAccount({request} as never);expect(view.account?.email).toBe('server@example.test');expect(view.limits[0].windows[0].remainingPercent).toBe(65);expect(view.canUseResetCredits).toBe(false);expect(JSON.stringify(view)).not.toContain('private');expect(request.mock.calls.map(c=>c[0])).toEqual(['account/read','account/rateLimits/read']);
});
