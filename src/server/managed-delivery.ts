import {antigravityImageTurn} from './antigravity-image-turn.js';
import type {SessionItem} from '../shared/types.js';
import {chmodSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {isManagedSessionAgent,type ManagedSessionAgent} from '../shared/agent-workspace.js';
import {canRetryCodexDelivery,type CodexDelivery,type CodexSendRequest} from '../shared/codex-sync.js';
import {steerTargetSchema,zcodeTurnSettingsSchema} from '../shared/agent-connection.js';
import {zcodeRefusal} from './zcode-desktop.js';
import {CodexDeliveryStore} from './codex-delivery.js';

type Turn={turnId?:string;finished:Promise<boolean>;failure?:()=>string};
const uncertain='未确认发送结果，请刷新会话后核对。';

/** Reuse the Codex host journal, but never let a native queue consume workspace
 * turns. The driver owns final confirmation. On restart unresolved rows become
 * unknown and can be looked up by the same client request id. */
export class ManagedDeliveryService {
  private readonly db:DatabaseSync;
  private readonly store:CodexDeliveryStore;
  private readonly pending=new Map<string,Promise<CodexDelivery>>();
  private closed=false;

  constructor(filename:string,private readonly changed:(threadId:string)=>void){
    this.db=new DatabaseSync(filename);
    try{
      const table=(name:string)=>this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
      // Refuse a misconfigured path before opening the journal in event-only mode.
      if(table('codex_deliveries')&&!table('managed_routes'))throw Error('Expected a separate managed delivery database');
      if(filename!==':memory:')chmodSync(filename,0o600);
      this.db.exec('CREATE TABLE IF NOT EXISTS managed_routes(requestId TEXT PRIMARY KEY,route TEXT NOT NULL)');
      this.store=new CodexDeliveryStore(this.db,true,16);
    }catch(error){this.db.close();throw error;}
  }

  /** Native command IDs are only candidates. Never expose IDs from another
   * thread or application, even when an imported message contains a UUID. */
  historyRequests(provider:ManagedSessionAgent,threadId:string,ids:string[]):Set<string>{
    const rows=this.db.prepare(`SELECT d.requestId FROM codex_deliveries d
      JOIN managed_routes r ON r.requestId=d.requestId
      WHERE d.threadId=? AND json_extract(r.route,'$[0]')=?
        AND d.requestId IN (SELECT value FROM json_each(?))`).all(threadId,provider,JSON.stringify(ids));
    return new Set(rows.map(row=>String(row.requestId)));
  }

  // A transcript alone cannot supply attachment IDs. Match the exact native
  // step confirmed by this host in this room, including its original text.
  antigravityImages(threadId:string,items:SessionItem[]){
    const turns=new Map(items.filter(item=>item.role==='user'&&!item.readWarning&&item.text.includes('./.cloustra-images-'))
      .map(item=>[antigravityImageTurn(item),item.id]));
    const found=new Map<string,SessionItem>();
    if(!turns.size)return found;
    const rows=this.db.prepare(`SELECT d.requestId,d.turnId FROM codex_deliveries d
      JOIN managed_routes r ON r.requestId=d.requestId
      WHERE d.threadId=? AND json_extract(r.route,'$[0]')='antigravity'
      AND d.turnId IN (SELECT value FROM json_each(?))`).all(threadId,JSON.stringify([...turns.keys()]));
    if(!rows.length)return found;
    const receipts=new Map(this.store.list(threadId,rows.map(row=>String(row.requestId))).map(row=>[row.requestId,row]));
    for(const row of rows){
      const receipt=receipts.get(String(row.requestId)),id=turns.get(String(row.turnId));
      const item=items.find(i=>i.id===id);
      if(!receipt?.attachmentIds?.length||!item)continue;
      found.set(item.id,{...item,text:receipt.text,clientRequestId:receipt.requestId,
        images:receipt.attachmentIds.map((image,index)=>({id:image,name:'Image '+(index+1),url:'/api/attachments/'+image}))});
    }
    return found;
  }

  hasPendingForArchive(threadId:string){
    // On restart the journal converts abandoned submissions to delivery_unknown.
    // Preserve those receipts without treating them as live dispatches forever.
    return !!this.db.prepare("SELECT 1 FROM codex_deliveries WHERE threadId=? AND status IN ('submitting','queued','running','accepted') LIMIT 1").get(threadId);
  }

  list(threadId:string,requestIds:string[]=[]){
    const rows=this.store.list(threadId,requestIds);
    if(!rows.length)return rows;
    const routes=this.db.prepare(`SELECT requestId,json_extract(route,'$[1]') AS model,
      json_extract(route,'$[3]') AS settings,json_extract(route,'$[4]') AS steerTarget FROM managed_routes
      WHERE requestId IN (SELECT value FROM json_each(?))`).all(JSON.stringify(rows.map(row=>row.requestId)));
    const choices=new Map(routes.map(r=>[r.requestId,{
      ...(typeof r.steerTarget==='string'?{steerTarget:steerTargetSchema.parse(r.steerTarget)}:{}),
      ...(typeof r.model==='string'?{model:r.model}:{}),
      ...(typeof r.settings==='string'?{zcodeSettings:zcodeTurnSettingsSchema.parse(JSON.parse(r.settings))}:{})
    }]));
    return rows.map(row=>({...row,...choices.get(row.requestId)}));
  }

  close(){
    if(this.closed)return;
    this.closed=true;
    this.store.close();
  }

  private reserve(provider:ManagedSessionAgent,threadId:string,input:CodexSendRequest){
    const doc=input.documentSource;
    // Existing requests keep their original three-element route. The parsed
    // settings have stable key order, independent of the caller's JSON order.
    const route=JSON.stringify([provider,input.model??null,doc&&[doc.threadId,doc.documentId,doc.kind],
      ...(input.steerTarget?[null,input.steerTarget]:input.zcodeSettings?[input.zcodeSettings]:[])]);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const prior=this.store.prior(threadId,input);
      if(prior&&!this.db.prepare('SELECT 1 FROM managed_routes WHERE requestId=? AND route=?').get(input.requestId,route)){
        throw Object.assign(Error('消息内容与原请求不一致。'),{status:409});
      }
      const start=!prior||canRetryCodexDelivery(prior);
      // Store the binding and payload atomically, before calling any driver.
      const record=!prior?this.store.create(threadId,input,undefined,true):
        start?this.store.retry(input.requestId,[],true):prior;
      if(!prior)this.db.prepare('INSERT INTO managed_routes(requestId,route) VALUES(?,?)').run(input.requestId,route);
      this.db.exec('COMMIT');
      return {record,start};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }

  async submit(provider:ManagedSessionAgent,threadId:string,input:CodexSendRequest,send:()=>Promise<Turn|void>):Promise<CodexDelivery>{
    if(this.closed)throw Object.assign(Error('会话连接已关闭。'),{status:503});
    if(!isManagedSessionAgent(provider))throw Object.assign(Error('会话与所选 Agent 不匹配。'),{status:409});
    const {model,steerTarget}=input;
    if(steerTarget!==undefined&&(provider!=='antigravity'||model!==undefined||!steerTargetSchema.safeParse(steerTarget).success))
      throw Object.assign(Error('会话与所选 Agent 不匹配。'),{status:409});
    const zcodeSettings=zcodeTurnSettingsSchema.optional().parse(input.zcodeSettings);
    if(zcodeSettings&&(provider!=='zcode'||model!==undefined))throw Object.assign(Error('会话与所选 Agent 不匹配。'),{status:409});
    const {record,start}=this.reserve(provider,threadId,{...input,zcodeSettings});
    const {requestId}=record;
    const withChoices=(row:CodexDelivery)=>steerTarget?{...row,steerTarget}:zcodeSettings?{...row,zcodeSettings}:model?{...row,model}:row;
    if(!start)return this.pending.get(requestId)??withChoices(record);
    const task=Promise.resolve().then(()=>this.dispatch(provider,record,send)).then(withChoices);
    this.pending.set(requestId,task);
    try{this.notify(threadId);return await task;}
    finally{if(this.pending.get(requestId)===task)this.pending.delete(requestId);}
  }

  private notify(threadId:string){
    try{this.changed(threadId);}catch{/* A disconnected observer cannot change a durable receipt. */}
  }

  private async dispatch(provider:ManagedSessionAgent,record:CodexDelivery,send:()=>Promise<Turn|void>):Promise<CodexDelivery>{
    const {requestId,threadId}=record;
    const save=(changes:Parameters<CodexDeliveryStore['update']>[1])=>{
      if(this.closed)return {...record,status:'delivery_unknown' as const,error:uncertain};
      const updated=this.store.update(requestId,changes);
      this.notify(threadId);
      return updated;
    };
    if(this.closed)return save({status:'delivery_unknown'});
    let turn:Turn|void;
    try{turn=await send();}
    catch(error){
      const e=error as {status?:number;delivery?:string;deliveryUnknown?:boolean}|undefined;
      const refused=e?.delivery==='not-sent'||(e?.status!==undefined&&e.status>=400&&e.status<500&&e.status!==408);
      if(!refused||e?.deliveryUnknown||e?.delivery==='unknown')return save({status:'delivery_unknown',error:uncertain});
      const reason=provider==='zcode'?zcodeRefusal(error):undefined;
      save({status:'failed',error:reason??'未发送，草稿已保留。'});
      throw error;
    }
    // Binding a turn prevents explicit retry of an already accepted failure.
    const turnId=turn?.turnId||requestId;
    if(!turn)return save({status:'completed',turnId});
    void turn.finished.then(ok=>{
      if(ok)return save({status:'completed'});
      const reason=turn.failure?.();
      if(reason==='interrupted'||reason==='cancelled')return save({status:'interrupted'});
      if(reason==='delivery_unknown')return save({status:'delivery_unknown',error:uncertain});
      const error=reason==='model-required'?'此模型需要在 ZCode 桌面版中验证。':
        reason==='permission-required'?'此操作需要在 ZCode 桌面版中确认。':'任务未完成，请查看会话。';
      return save({status:'failed',error});
    }).catch(()=>save({status:'delivery_unknown',error:uncertain}))
      .catch(()=>{console.warn('Failed to persist a managed session receipt.');});
    return save({status:'accepted',turnId});
  }
}
