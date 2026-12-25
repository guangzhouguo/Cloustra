import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,expect,it} from 'vitest';
import {CodexAccountService} from '../src/server/codex-account';
import {SentRequestError} from '../src/server/codex-bridge';

const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
function fixture(){
  const root=mkdtempSync(join(tmpdir(),'butler-account-'));
  const state={accountId:'account-a',usageAccountId:'account-a',type:'chatgpt',available:true,online:true,
    usageError:false,consumeError:false,outcome:'reset',events:[] as string[],consumeCalls:[] as unknown[],
    credits:[{id:'card-a',resetType:'codexRateLimits',status:'available',grantedAt:1781654400,expiresAt:4102444800,title:'Full reset',description:'One reset'}]};
  const bridge={status:async()=>({state:'ready' as const,canSend:state.online,reason:'offline'}),onEvent:(listener:any)=>()=>{},request:async<T>(method:string,params?:unknown):Promise<T>=>{
    state.events.push(method);
    if(method==='account/read')return {account:{type:state.type,email:'example@test.invalid',planType:'pro',accessToken:'must-not-leak'},workspaceRouting:{chatgptAccountId:state.accountId,backendOrigin:'private'},requiresOpenaiAuth:true} as T;
    if(method==='account/rateLimits/read'){
      if(state.usageError)throw new Error('upstream unavailable');
      return {accountId:state.usageAccountId,ordinaryUsageAllowed:true,
        rateLimits:{primary:{usedPercent:99}},
        rateLimitsByLimitId:{codex:{limitId:'codex',limitName:null,primary:{usedPercent:12,windowDurationMins:10080,resetsAt:1792472328},secondary:null,credits:{hasCredits:true,unlimited:false,balance:'62168.0233500000'}}},
        rateLimitResetCredits:{availableCount:state.available?2:0,credits:state.credits}} as T;
    }
    if(method==='account/rateLimitResetCredit/consume'){
      state.consumeCalls.push(params);
      if(state.consumeError)throw new SentRequestError('lost acknowledgement','unknown');
      return {outcome:state.outcome} as T;
    }
    throw Error('Unexpected method: '+method);
  }};
  let service=new CodexAccountService({dataDir:root,bridge});
  cleanup.push(()=>{service.close();rmSync(root,{recursive:true,force:true});});
  return {state,get service(){return service;},restart:()=>{service.close();service=new CodexAccountService({dataDir:root,bridge});}};
}
async function input(f:ReturnType<typeof fixture>,requestId='11111111-1111-4111-8111-111111111111'){
  return {requestId,accountKey:(await f.service.read()).accountKey!,creditId:'card-a',confirmed:true as const};
}

it('projects authoritative quota windows, credits and reset cards without leaking native account metadata',async()=>{
  const f=fixture(),view=await f.service.read();
  expect(view.account).toEqual({type:'chatgpt',email:'example@test.invalid',planType:'pro'});
  expect(view.limits).toHaveLength(1);
  expect(view.limits[0]).toMatchObject({id:'codex',windows:[{usedPercent:12,remainingPercent:88,durationMins:10080,resetsAt:'2026-10-20T04:58:48.000Z'}],credits:{balance:'62168.0233500000'}});
  expect(view.resetCredits).toMatchObject({availableCount:2,credits:[{id:'card-a',title:'Full reset',expiresAt:'2100-01-01T00:00:00.000Z'}]});
  expect(view.canUseResetCredits).toBe(true);
  expect(JSON.stringify(view)).not.toMatch(/accessToken|must-not-leak|backendOrigin|account-a/);
  expect(f.state.consumeCalls).toEqual([]);
});
it('does not turn missing or failed usage into zero balance or an available reset',async()=>{
  const f=fixture();f.state.usageError=true;
  const view=await f.service.read();
  expect(view.account?.planType).toBe('pro');expect(view.limits).toEqual([]);expect(view.resetCredits).toBeNull();
  expect(view.usageError).toBeTruthy();expect(view.canUseResetCredits).toBe(false);
});
it('does not fetch ChatGPT allowance for an API key account',async()=>{
  const f=fixture();f.state.type='apiKey';const view=await f.service.read();
  expect(view.limits).toEqual([]);expect(view.canUseResetCredits).toBe(false);
  expect(f.state.events).not.toContain('account/rateLimits/read');
});
it('rejects another accounts usage snapshot and refuses a stale account confirmation',async()=>{
  const f=fixture(),body=await input(f);f.state.usageAccountId='different';
  const view=await f.service.read();expect(view.limits).toEqual([]);expect(view.canUseResetCredits).toBe(false);
  await expect(f.service.consume(body)).rejects.toThrow();
  f.state.accountId='different';
  await expect(f.service.consume(body)).rejects.toThrow();expect(f.state.consumeCalls).toEqual([]);
});
it('consumes only the explicitly confirmed card with a stable idempotency key, persisting the result across restart',async()=>{
  const f=fixture(),body=await input(f);
  const result=await f.service.consume(body);
  expect(result).toMatchObject({status:'completed',outcome:'reset'});
  expect(f.state.consumeCalls).toEqual([{creditId:'card-a',idempotencyKey:body.requestId}]);
  f.restart();expect(await f.service.consume(body)).toEqual(result);expect(f.state.consumeCalls).toHaveLength(1);
  await expect(f.service.consume({...body,creditId:'other-card'})).rejects.toThrow();expect(f.state.consumeCalls).toHaveLength(1);
});
it('does not redeem expired, unknown, already used or absent reset cards',async()=>{
  const f=fixture(),body=await input(f);
  for(const changes of [{expiresAt:1},{resetType:'unknown'},{status:'redeemed'}]){
    const previous={...f.state.credits[0]};Object.assign(f.state.credits[0],changes);
    await expect(f.service.consume(body)).rejects.toThrow();f.state.credits[0]=previous;
  }
  f.state.credits=[];await expect(f.service.consume(body)).rejects.toThrow();expect(f.state.consumeCalls).toEqual([]);
});
it('does not consume on an unconfirmed or disconnected request',async()=>{
  const f=fixture(),body=await input(f);
  await expect(f.service.consume({...body,confirmed:false} as any)).rejects.toThrow();
  f.state.online=false;await expect(f.service.consume(body)).rejects.toThrow();expect(f.state.consumeCalls).toEqual([]);
});
it('does not use a stale available card row when the authoritative available count is zero',async()=>{
  const f=fixture(),body=await input(f);f.state.available=false;
  await expect(f.service.consume(body)).rejects.toThrow();expect(f.state.consumeCalls).toEqual([]);
});
it('reports uncertain redemption and reuses its native identity on explicit retry, including after restart',async()=>{
  const f=fixture(),body=await input(f);f.state.consumeError=true;
  expect(await f.service.consume(body)).toMatchObject({status:'unknown',outcome:null});
  f.restart();f.state.consumeError=false;f.state.outcome='alreadyRedeemed';
  expect(await f.service.consume(body)).toMatchObject({status:'completed',outcome:'alreadyRedeemed'});
  expect(f.state.consumeCalls).toEqual([{creditId:'card-a',idempotencyKey:body.requestId},{creditId:'card-a',idempotencyKey:body.requestId}]);
});
it('keeps a second browser receipt bound to the original result after a lost response and restart',async()=>{
  const f=fixture(),first=await input(f),second={...first,requestId:'22222222-2222-4222-8222-222222222222'};
  f.state.consumeError=true;expect((await f.service.consume(first)).status).toBe('unknown');
  f.state.consumeError=false;f.state.outcome='alreadyRedeemed';f.state.available=false;f.state.credits=[];
  const completed=await f.service.consume(second);expect(completed.outcome).toBe('alreadyRedeemed');
  f.restart();expect(await f.service.consume(second)).toEqual(completed);
  expect(f.state.consumeCalls).toEqual([{creditId:'card-a',idempotencyKey:first.requestId},{creditId:'card-a',idempotencyKey:first.requestId}]);
});
it('marks only proven unsent failures so the client can release an unsubmitted confirmation',async()=>{
  const f=fixture(),body=await input(f);f.state.credits[0].expiresAt=1;
  await expect(f.service.consume(body)).rejects.toMatchObject({code:'CODEX_RESET_NOT_SUBMITTED',status:409});
  expect(f.state.consumeCalls).toEqual([]);
  f.state.credits[0].expiresAt=4102444800;f.state.consumeError=true;
  expect((await f.service.consume(body)).status).toBe('unknown');f.state.online=false;
  const failure=await f.service.consume(body).catch(error=>error);
  expect(failure.status).toBe(503);expect(failure.code).not.toBe('CODEX_RESET_NOT_SUBMITTED');
});
it.each(['nothingToReset','noCredit','alreadyRedeemed'])('preserves the actual native redemption outcome %s',async outcome=>{
  const f=fixture(),body=await input(f);f.state.outcome=outcome;
  expect(await f.service.consume(body)).toMatchObject({status:'completed',outcome});
});
