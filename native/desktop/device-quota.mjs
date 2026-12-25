import {requestLocalJSON} from './local-request.mjs';

// Only the selected computer can supply quota. A phone conversation uses its owning host.
export function deviceQuotaSource(workspaces,catalog,accounts){
 if(!workspaces?.devicesOpen||workspaces.status==='switching')return null;
 const phone=workspaces.activePhone;
 const phoneTarget=phone&&workspaces.tabs.current()?.context?.target;
 const device=phone?catalog.get(phoneTarget?.id):workspaces.selected;
 if(!device?.available)return null;
 const local=!phone&&workspaces.localWorkspace;
 const target=local?null:phoneTarget??(workspaces.developmentMode?device.developmentTarget:device.target);
 const owner=accounts.data?.account.id??null;
 if(!local&&!target||target?.accountId&&target.accountId!==owner)return null;
 return {key:JSON.stringify([accounts.origin,owner,device.id,local,target?.url]),name:device.name,local,target,generation:accounts.generation};
}

const validCardId=id=>typeof id==='string'&&id.length>0&&id.length<=512&&!/[\u0000-\u001f\u007f]/u.test(id);

// Match consumeSchema in shared/remote/codex.ts at the sandbox boundary.
function validConfirmation(body){
 return !!body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===4&&
  body.confirmed===true&&validCardId(body.creditId)&&typeof body.accountKey==='string'&&/^[a-f0-9]{64}$/.test(body.accountKey)&&
  typeof body.requestId==='string'&&(/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.requestId)||
   body.requestId==='00000000-0000-0000-0000-000000000000'||body.requestId==='ffffffff-ffff-ffff-ffff-ffffffffffff');
}

// Keep the shell's account projection small. In particular it needs neither the
// account email nor any provider-specific fields returned alongside the cards.
function cardSummary(summary){
 if(!Number.isSafeInteger(summary?.availableCount)||summary.availableCount<0)return null;
 const text=value=>typeof value==='string'?value:null;
 const credits=Array.isArray(summary.credits)?summary.credits.filter(card=>validCardId(card?.id)).map(card=>({
  id:card.id,title:text(card.title),description:text(card.description),resetType:text(card.resetType)??'unknown',
  status:card.expiresAt!==null&&!Number.isFinite(Date.parse(text(card.expiresAt)))?'unknown':text(card.status)??'unknown',
  grantedAt:text(card.grantedAt),expiresAt:text(card.expiresAt)
 })):null;
 return {availableCount:summary.availableCount,credits};
}

export function createDeviceQuotaReader({source,connection}){
 let pending,writing,verified,closed=false;
 const matches=(a,b)=>!!a&&!!b&&a.key===b.key&&a.generation===b.generation;
 const current=()=>{
  const host=closed?null:source();
  if(verified&&!matches(host,verified.host))verified=null;
  for(const operation of [pending,writing])if(operation&&!matches(host,operation.host))operation.controller.abort();
  return host;
 };
 const guard=({host,controller})=>()=>{
  if(controller.signal.aborted||!matches(current(),host))throw Object.assign(Error('所选主机已改变'),{status:403});
 };
 return {
  state(){const host=current();return host&&{key:host.key,name:host.name};},
  close(){closed=true;current();},
  async read(key){
   const host=current();if(!host||typeof key!=='string'||key!==host.key)return {status:403};
   pending?.controller.abort();const controller=new AbortController();pending={host,controller};
   const assertCurrent=guard(pending);
   try{
    const {session,entry}=await connection(host);
    const view=await requestLocalJSON(session,entry,'api/apps/codex/account',undefined,{assertCurrent,signal:controller.signal,cache:'no-store'});
    assertCurrent();
    verified=view.account?.type==='chatgpt'&&!view.usageError&&view.accountKey?{host,accountKey:view.accountKey}:null;
    return {view:{account:view.account?{type:view.account.type}:null,accountKey:view.accountKey,limits:view.limits,observedAt:view.observedAt,usageError:view.usageError,
     resetCredits:cardSummary(view.resetCredits),canUseResetCredits:!!verified&&view.canUseResetCredits===true}};
   }catch(error){
    if(pending?.controller===controller)verified=null;
    return {status:error?.status??503};
   }finally{if(pending?.controller===controller)pending=undefined;}
  },
  async consume(key,body){
   if(!validConfirmation(body))return {status:400,notSent:true};
   const host=current();
   if(!host||host.key!==key||verified?.accountKey!==body.accountKey)return {status:403,notSent:true};
   if(writing)return {status:409,notSent:true};
   let dispatched=false;
   const controller=new AbortController();writing={host,controller};
   const checkHost=guard(writing);
   const assertCurrent=()=>{
    checkHost();
    if(verified?.accountKey!==body.accountKey)throw Object.assign(Error('Codex 账户已切换'),{status:403});
   };
   try{
    const {session,entry}=await connection(host);
    // The host checks eligibility and its durable receipt. An uncertain result
    // can still be checked by the same ID after the card leaves the list.
    const result=await requestLocalJSON(session,entry,'api/apps/codex/account/reset-credits/consume',body,{
     assertCurrent,signal:controller.signal,onDispatch:()=>{dispatched=true;}
    });
    assertCurrent();
    const valid=result?.status==='unknown'?result.outcome===null:
     result?.status==='completed'&&['reset','alreadyRedeemed','nothingToReset','noCredit'].includes(result.outcome);
    if(!valid||typeof result.message!=='string')return {status:502};
    if(result.status==='completed')verified=null;
    return {result:{status:result.status,outcome:result.outcome,message:result.message}};
   }catch(error){
    const status=error?.status??503;
    // This only describes this invocation. A retry may already have a receipt.
    if(!dispatched)return {status,notSent:true};
    if(error?.responseCode==='CODEX_RESET_NOT_SUBMITTED')return {status,code:error.responseCode};
    return {status};
   }finally{writing=undefined;}
  }
 };
}
