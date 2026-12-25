import {createCodexAccountHandlers} from './remote/codex.js';
import {createRemoteDispatcher} from './remote/dispatcher.js';
import {bindRemoteHttp} from './remote/http.js';
import {CODEX_CONTRACTS,consumeSchema} from '../shared/remote/codex.js';
import {createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Router} from 'express';
import {z} from 'zod';
import type {CodexBridge} from './codex-platform.js';
import type {CodexAccountLimit,CodexAccountView,CodexConsumeResetInput,CodexConsumeResetResult,CodexResetCredit} from '../shared/codex-account.js';

const opaque=z.string().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/u);
const fail=(message:string,status=409)=>Object.assign(new Error(message),{status});
const object=(value:unknown):Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const text=(value:unknown,max=512)=>typeof value==='string'&&value.length<=max?value:null;
const percent=(value:number)=>Math.min(100,Math.max(0,value));
function timestamp(value:unknown):string|null {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)return null;
  const date=new Date(value*1000);return Number.isFinite(date.getTime())?date.toISOString():null;
}
export function codexAccountLimit(value:unknown,id:string):CodexAccountLimit {
  const item=object(value),credit=object(item.credits),individual=object(item.individualLimit);
  const decimal=(value:unknown)=>typeof value==='string'&&value.length<=128&&/^-?\d+(?:\.\d+)?$/.test(value)?value:null;
  return {id,name:text(item.limitName)??(id==='codex'?'Codex':id),
    windows:[item.primary,item.secondary].flatMap(value=>{
      const window=object(value);if(typeof window.usedPercent!=='number'||!Number.isFinite(window.usedPercent))return [];
      return [{usedPercent:window.usedPercent,remainingPercent:percent(100-window.usedPercent),
        durationMins:typeof window.windowDurationMins==='number'&&window.windowDurationMins>0?window.windowDurationMins:null,resetsAt:timestamp(window.resetsAt)}];
    }),
    credits:typeof credit.hasCredits==='boolean'&&typeof credit.unlimited==='boolean'?{hasCredits:credit.hasCredits,unlimited:credit.unlimited,balance:decimal(credit.balance)}:null,
    individualLimit:typeof individual.remainingPercent==='number'&&Number.isFinite(individual.remainingPercent)&&decimal(individual.limit)!==null&&decimal(individual.used)!==null
      ?{limit:decimal(individual.limit)!,used:decimal(individual.used)!,remainingPercent:percent(individual.remainingPercent),resetsAt:timestamp(individual.resetsAt)}:null,
    blocked:typeof item.spendControlReached==='boolean'?item.spendControlReached:typeof item.rateLimitReachedType==='string'?true:null};
}
function resetCredits(value:unknown):CodexAccountView['resetCredits'] {
  const summary=object(value);if(typeof summary.availableCount!=='number'||!Number.isSafeInteger(summary.availableCount)||summary.availableCount<0)return null;
  return {availableCount:summary.availableCount,credits:Array.isArray(summary.credits)?summary.credits.flatMap(value=>{
    const item=object(value);if(!opaque.safeParse(item.id).success)return [];
    // Malformed expiration data must not make a card look non-expiring/usable.
    const invalidExpiry=item.expiresAt!=null&&timestamp(item.expiresAt)===null;
    const credit:CodexResetCredit={id:item.id as string,title:text(item.title),description:text(item.description,4000),resetType:text(item.resetType)??'unknown',status:invalidExpiry?'unknown':text(item.status)??'unknown',grantedAt:timestamp(item.grantedAt),expiresAt:timestamp(item.expiresAt)};
    return [credit];
  }):null};
}
const outcomeMessages={reset:'额度已重置，已使用 1 张重置卡。',alreadyRedeemed:'这次重置之前已成功，未重复使用重置卡。',nothingToReset:'当前没有可重置的额度窗口，本次未使用重置卡。',noCredit:'账户当前没有可用的额度重置卡。'};
interface Attempt {id:string;account_key:string;credit_id:string;result:string|null;canonical_id:string|null}

/** Reads and changes the connected Codex account through its native service.
 * The local ledger stores only redemption identities/results, never credentials.
 */
export class CodexAccountService {
  private readonly db:DatabaseSync;
  private readonly unsubscribe:()=>void;
  private active:{id:string;body:string;task:Promise<CodexConsumeResetResult>}|null=null;
  constructor(private options:{dataDir:string;bridge:Pick<CodexBridge,'status'|'request'|'onEvent'>;onChange?:()=>void}){
    mkdirSync(options.dataDir,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(join(options.dataDir,'codex-account.sqlite'));
    this.db.exec('CREATE TABLE IF NOT EXISTS reset_attempts(id TEXT PRIMARY KEY,account_key TEXT NOT NULL,credit_id TEXT NOT NULL,result TEXT)');
    if(!this.db.prepare('PRAGMA table_info(reset_attempts)').all().some(column=>column.name==='canonical_id'))this.db.exec('ALTER TABLE reset_attempts ADD COLUMN canonical_id TEXT');
    this.unsubscribe=options.bridge.onEvent(event=>{if(event.method==='account/updated'||event.method==='account/rateLimits/updated')options.onChange?.();});
  }
  async drain(){if(this.active)await this.active.task.catch(()=>{});}
  close(){this.unsubscribe();this.db.close();}
  private async ready(){const state=await this.options.bridge.status();if(!state.canSend)throw fail(state.reason||'Codex 账户连接暂不可用。',503);}
  private async identity(){
    const result=object(await this.options.bridge.request('account/read',{refreshToken:false})),raw=object(result.account);
    const account=typeof raw.type==='string'?{type:raw.type,email:raw.type==='chatgpt'?text(raw.email):null,planType:raw.type==='chatgpt'?text(raw.planType):null}:null;
    const id=text(object(result.workspaceRouting).chatgptAccountId);
    const key=account?.type==='chatgpt'&&id?createHash('sha256').update(JSON.stringify([id,account.email])).digest('hex'):null;
    return {account,id,key};
  }
  async read():Promise<CodexAccountView>{
    await this.ready();const initial=await this.identity();
    const view:CodexAccountView={account:initial.account,accountKey:initial.key,subscriptionActiveUntil:null,limits:[],resetCredits:null,canUseResetCredits:false,ordinaryUsageAllowed:null,usageError:null,observedAt:new Date().toISOString()};
    if(initial.account?.type!=='chatgpt')return {...view,usageError:initial.account?'当前登录方式不提供 ChatGPT 套餐用量，请在对应服务的账单页面查看。':'本机 Codex 尚未登录。'};
    try{
      const response=await this.options.bridge.request('account/rateLimits/read',{excludeResetCreditDetails:false}).catch(()=>null);
      const current=await this.identity();
      if(current.key!==initial.key||JSON.stringify(current.account)!==JSON.stringify(initial.account))
        return {...view,account:current.account,accountKey:current.key,usageError:'Codex 账户已切换，请刷新账户用量。'};
      const usage=object(response);
      if(typeof usage.accountId==='string'&&initial.id&&usage.accountId!==initial.id)throw fail('Codex 账户已切换，请刷新账户用量。');
      if(!response)throw Error('Codex usage unavailable');
      const buckets=object(usage.rateLimitsByLimitId),entries=Object.entries(buckets);
      if(entries.length)view.limits=entries.map(([id,value])=>codexAccountLimit(value,id));
      else if(usage.rateLimits&&typeof usage.rateLimits==='object')view.limits=[codexAccountLimit(usage.rateLimits,text(object(usage.rateLimits).limitId)??'codex')];
      view.resetCredits=resetCredits(usage.rateLimitResetCredits);
      view.ordinaryUsageAllowed=typeof usage.ordinaryUsageAllowed==='boolean'?usage.ordinaryUsageAllowed:null;
      view.canUseResetCredits=!!initial.key&&usage.accountId===initial.id;
      return view;
    }catch{return {...view,limits:[],resetCredits:null,usageError:'暂时无法核对当前账户用量，请刷新后重试。'};}
  }
  async consume(raw:CodexConsumeResetInput):Promise<CodexConsumeResetResult>{
    const input=consumeSchema.parse(raw),body=JSON.stringify(input);
    if(this.active){
      if(this.active.id===input.requestId&&this.active.body===body)return this.active.task;
      throw this.submissionError(input,fail('另一项额度重置正在确认，请稍后刷新。'));
    }
    const task=this.performConsume(input).catch(error=>{throw this.submissionError(input,error);});this.active={id:input.requestId,body,task};
    try{return await task;}finally{if(this.active?.task===task)this.active=null;}
  }
  private submissionError(input:CodexConsumeResetInput,error:unknown):unknown{
    // Only an authoritative absence of a durable receipt proves this operation
    // was never sent. A retry failure must not erase an earlier uncertain send.
    const recorded=this.db.prepare('SELECT id FROM reset_attempts WHERE id=? OR (account_key=? AND credit_id=? AND result IS NULL) LIMIT 1').get(input.requestId,input.accountKey,input.creditId);
    return !recorded?Object.assign(error instanceof Error?error:new Error('重置请求未提交，请刷新后重试。'),{code:'CODEX_RESET_NOT_SUBMITTED'}):error;
  }
  private async performConsume(input:CodexConsumeResetInput):Promise<CodexConsumeResetResult>{
    const existing=this.db.prepare('SELECT * FROM reset_attempts WHERE id=?').get(input.requestId) as Attempt|undefined;
    if(existing&&(existing.account_key!==input.accountKey||existing.credit_id!==input.creditId))throw fail('此使用请求已绑定另一张卡，请刷新。');
    await this.ready();const identity=await this.identity();
    if(identity.key!==input.accountKey||identity.account?.type!=='chatgpt')throw fail('Codex 账户已改变，请重新查看并确认重置卡。');
    const canonical=existing?.canonical_id?this.db.prepare('SELECT * FROM reset_attempts WHERE id=?').get(existing.canonical_id) as Attempt|undefined:existing;
    if(existing?.canonical_id&&!canonical)throw fail('原重置记录暂时无法核对，请稍后重试。');
    if(canonical?.result)return JSON.parse(canonical.result) as CodexConsumeResetResult;
    // A new browser/request for an uncertain card must reuse its original native
    // idempotency key. Even a response lost over restart cannot spend two cards.
    const pending=canonical??this.db.prepare('SELECT * FROM reset_attempts WHERE account_key=? AND credit_id=? AND result IS NULL AND canonical_id IS NULL LIMIT 1').get(input.accountKey,input.creditId) as Attempt|undefined;
    if(!pending){
      const current=await this.read();
      if(current.accountKey!==input.accountKey||!current.canUseResetCredits||!current.resetCredits||current.resetCredits.availableCount<=0)throw fail('当前账户或重置卡尚未核实，请刷新。');
      const card=current.resetCredits?.credits?.find(card=>card.id===input.creditId);
      if(!card||card.status!=='available'||card.resetType!=='codexRateLimits'||(card.expiresAt!==null&&Date.parse(card.expiresAt)<=Date.now()))throw fail('这张重置卡已不可用或信息不完整，请刷新。');
    }
    const finalIdentity=await this.identity();if(finalIdentity.key!==input.accountKey)throw fail('Codex 账户已改变，请重新确认。');
    const requestId=pending?.id??input.requestId;
    if(!pending)this.db.prepare('INSERT INTO reset_attempts(id,account_key,credit_id) VALUES(?,?,?)').run(requestId,input.accountKey,input.creditId);
    else if(!existing&&requestId!==input.requestId)this.db.prepare('INSERT INTO reset_attempts(id,account_key,credit_id,canonical_id) VALUES(?,?,?,?)').run(input.requestId,input.accountKey,input.creditId,requestId);
    let result:CodexConsumeResetResult;
    try{
      const response=object(await this.options.bridge.request('account/rateLimitResetCredit/consume',{creditId:input.creditId,idempotencyKey:requestId}));
      if(typeof response.outcome!=='string'||!Object.hasOwn(outcomeMessages,response.outcome))throw Error('Unconfirmed reset outcome');
      const outcome=response.outcome as keyof typeof outcomeMessages;
      result={status:'completed',outcome,message:outcomeMessages[outcome]};
      this.db.prepare('UPDATE reset_attempts SET result=? WHERE id=?').run(JSON.stringify(result),requestId);
    }catch{
      result={status:'unknown',outcome:null,message:'尚未收到重置结果。请先刷新核对；再次确认时会沿用同一次请求，避免重复使用。'};
    }
    this.options.onChange?.();return result;
  }
}

export interface CodexAccountPort {read():Promise<CodexAccountView>;consume(input:CodexConsumeResetInput):Promise<CodexConsumeResetResult>}
export function codexAccountRoutes(service?:CodexAccountPort){
 const router=Router(),handlers=createCodexAccountHandlers(service);
 bindRemoteHttp(router,createRemoteDispatcher(handlers),(_req,res)=>({accessMode:res.locals.accessMode??'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}}),CODEX_CONTRACTS.filter(contract=>Object.hasOwn(handlers,contract.operation)),'/api/apps/codex');
 return router;
}
