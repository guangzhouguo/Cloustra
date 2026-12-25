import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {PhoneApps,localAppPlan,appCatalog,deskChange,calendarDraft,departure,type AppRequest} from './phone-apps.js';

export const phoneActions=['status','vibrate','backup_status','backup_now'] as const;
export type PhoneAction=typeof phoneActions[number];
export const plannedApps=['app_open','app_info','app_summary'] as const;
export const phonePlan=z.object({action:z.enum([...phoneActions,...plannedApps,'reply']),reply:z.string().max(1600)}).strict();
export type PlanPhoneTurn=(message:string,history:string)=>Promise<z.infer<typeof phonePlan>>;
export interface PhonePrincipal {accountId:string;sessionId:string}
export interface PhoneEnrollment {id:string;proof:string;name:string}
interface Device {alias:string|null;account:string;id:string;name:string;session:string;proof:string;seen:number;paused:number}
const fail=(message:string,status=400)=>Object.assign(Error(message),{status});
const hash=(secret:string)=>createHash('sha256').update(secret).digest('hex');
const lifetime=60*60*1000;

export class PhoneDevices {
 private db:DatabaseSync;
 private closed=false;
 private apps:PhoneApps;
 constructor(path:string,private plan:PlanPhoneTurn,private now:()=>number=Date.now){
  this.db=new DatabaseSync(path);
  this.db.exec(`PRAGMA journal_mode=WAL;
   CREATE TABLE IF NOT EXISTS phones(account TEXT NOT NULL,id TEXT NOT NULL,name TEXT NOT NULL,session TEXT NOT NULL,proof TEXT NOT NULL,seen INTEGER NOT NULL,paused INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account,id));
   CREATE TABLE IF NOT EXISTS turns(account TEXT NOT NULL,phone TEXT NOT NULL,id TEXT NOT NULL,message TEXT NOT NULL,state TEXT NOT NULL,action TEXT,reply TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,PRIMARY KEY(account,phone,id));
   CREATE INDEX IF NOT EXISTS phone_turns_order ON turns(account,phone,created);
   UPDATE turns SET state='failed',reply='电脑已重启，请重新发送这条消息。' WHERE state='planning';`);
  this.apps=new PhoneApps(this.db,now);
  // Older installations only stored the model reported at enrollment.
  if(!this.db.prepare('PRAGMA table_info(phones)').all().some(column=>column.name==='alias')){
   this.db.exec('ALTER TABLE phones ADD COLUMN alias TEXT');
  }
 }
 private device(account:string,id:string){
  const row=this.db.prepare('SELECT * FROM phones WHERE account=? AND id=?').get(account,id) as unknown as Device|undefined;
  if(!row)throw fail('这个账号没有这部手机。',404);
  return row;
 }
 private authenticate(auth:PhonePrincipal,id:string,proof:string){
  const row=this.device(auth.accountId,id);
  if(row.proof!==hash(proof)||row.session!==auth.sessionId||row.paused)throw fail('手机登记已暂停或登录已改变。',403);
  return row;
 }
 private cancel(account:string,id:string){
  this.db.prepare("UPDATE turns SET state='failed',reply=CASE WHEN state='delivered' THEN '手机连接已改变，无法确认执行结果。' ELSE '手机已断开授权，本次任务已取消。' END WHERE account=? AND phone=? AND state IN ('planning','waiting','delivered')").run(account,id);
 }
 enroll(auth:PhonePrincipal,input:PhoneEnrollment){
  const {accountId,sessionId}=auth,prior=this.db.prepare('SELECT * FROM phones WHERE account=? AND id=?').get(accountId,input.id) as unknown as Device|undefined;
  if(prior&&prior.proof!==hash(input.proof))throw fail('这部设备的登记凭证不匹配。',403);
  if(!prior&&Number(this.db.prepare('SELECT COUNT(*) AS n FROM phones WHERE account=?').get(accountId)?.n)>=64)throw fail('此账号的手机数量已达上限。',409);
  if(prior&&prior.session!==sessionId){this.cancel(accountId,input.id);this.apps.sync(accountId,input.id,null);}
  this.db.prepare(`INSERT INTO phones(account,id,name,session,proof,seen) VALUES(?,?,?,?,?,?)
   ON CONFLICT(account,id) DO UPDATE SET name=excluded.name,session=excluded.session,seen=excluded.seen,paused=0`).run(accountId,input.id,input.name,sessionId,hash(input.proof),this.now());
 }
 private summary(d:Device){
  // Older clients sent this placeholder when Android supplied no model. Aliases are user text.
  const defaultName=d.name==='Android 手机'?'Android':d.name;
  return {id:d.id,name:d.alias??defaultName,defaultName,online:!d.paused&&d.seen>this.now()-45000,paused:!!d.paused,lastSeen:d.seen};
 }
 list(account:string){return (this.db.prepare('SELECT * FROM phones WHERE account=? ORDER BY COALESCE(alias,name),id').all(account) as unknown as Device[]).map(d=>this.summary(d));}
 rename(account:string,id:string,name:string|null){
  const row=this.device(account,id);
  this.db.prepare('UPDATE phones SET alias=? WHERE account=? AND id=?').run(name,account,id);
  return this.summary({...row,alias:name});
 }
 pause(auth:PhonePrincipal,id:string,proof:string){
  this.authenticate(auth,id,proof);this.cancel(auth.accountId,id);this.apps.sync(auth.accountId,id,null);
  this.db.prepare('UPDATE phones SET paused=1,seen=0 WHERE account=? AND id=?').run(auth.accountId,id);
 }
 private expire(account:string,id:string){
  this.db.prepare("UPDATE turns SET state='failed',reply=CASE WHEN state='delivered' THEN '已发给手机，未收到回执，结果待核对。' ELSE '等待手机超时，请重新发送。' END WHERE account=? AND phone=? AND expires<=? AND state IN ('planning','waiting','delivered')").run(account,id,this.now());
 }
 catalog(auth:PhonePrincipal,id:string,proof:string,catalog:z.infer<typeof appCatalog>){
  this.authenticate(auth,id,proof);this.apps.sync(auth.accountId,id,catalog);
 }
 configure(account:string,id:string,change:z.infer<typeof deskChange>){
  this.device(account,id);this.apps.change(account,id,change);
 }
 view(account:string,id:string,known?:string){
  const phone=this.summary(this.device(account,id));this.expire(account,id);
  const messages=(this.db.prepare('SELECT id,message,state,reply,created,action FROM turns WHERE account=? AND phone=? ORDER BY created DESC,rowid DESC LIMIT 60').all(account,id)).reverse();
  return {phone,desk:this.apps.status(account,id,known),messages:messages.map(({action,...row})=>{
   const job=typeof action==='string'&&action.startsWith('{')?JSON.parse(action) as AppRequest:null;
   const event=job?.action==='app_train'&&row.state==='done'?departure.parse(JSON.parse(String(row.reply))):undefined;
   return {event,originTask:job?.source,id:row.id,message:row.message,state:row.state,reply:event?'已从铁路 12306 当前可见通知中提取车次，请核对。':row.reply,created:row.created,action:job?.action??action,source:job?.targets.map(a=>a.name).join('、')};
  })};
 }
 submit(account:string,id:string,requestId:string,message:string,selected?:string,draft?:z.infer<typeof calendarDraft>){
  const phone=this.device(account,id);
  const prior=this.db.prepare('SELECT message,action FROM turns WHERE account=? AND phone=? AND id=?').get(account,id,requestId);
  if(prior){
   const job=typeof prior.action==='string'&&prior.action.startsWith('{')?JSON.parse(prior.action) as AppRequest:null;
   if(prior.message!==message||(selected&&job?.targets[0]?.id!==selected)||job?.source!==draft?.source||job?.lead!==draft?.lead)throw fail('这条消息的内容已改变。',409);
   return;
  }
  this.expire(account,id);
  if(this.apps.hint(account,id).held)throw fail('已暂停，请先恢复接收任务。',409);
  if(phone.paused)throw fail('请先在手机上恢复接收任务。',409);
  const busy=this.db.prepare("SELECT id FROM turns WHERE account=? AND phone=? AND state IN ('planning','waiting','delivered')").get(account,id);
  if(busy)throw fail('请等待上一条手机任务完成。',409);
  if(draft){
   if(!selected)throw fail('请选择手机日历。');
   const record=this.db.prepare("SELECT action,reply,created FROM turns WHERE account=? AND phone=? AND id=? AND state='done'").get(account,id,draft.source);
   const original=record&&String(record.action).startsWith('{')?JSON.parse(String(record.action)) as AppRequest:null;
   if(!record||original?.action!=='app_train'||Number(record.created)<this.now()-600000)throw fail('请先重新查询车次，再确认日程。',409);
   const event=departure.parse(JSON.parse(String(record.reply)));
   if(event.departure-draft.lead*60000<=this.now())throw fail('所选时间已过，请调短提前时间。',409);
   const source=this.apps.resolve(account,id,{action:'app_train',query:'com.MobileTicket'});
   if(typeof source==='string'||source.targets[0].stamp!==original.targets[0].stamp)throw fail('车次来源已变化。');
   const calendar=this.apps.resolve(account,id,{action:'app_calendar',query:''},selected);
   if(typeof calendar==='string')throw fail('请检查手机日历。');
   if(this.db.prepare("SELECT 1 FROM turns WHERE account=? AND phone=? AND state='done' AND action LIKE '{%' AND json_extract(CASE WHEN json_valid(action) THEN action END,'$.source')=?").get(account,id,draft.source))throw fail('此车次已提交过日历草稿，请先在手机上核对。',409);
   const task={...calendar,...draft,event,tomorrow:original.tomorrow};
   this.db.prepare("INSERT INTO turns VALUES(?,?,?,?,'waiting',?,'',?,?)").run(account,id,requestId,message,JSON.stringify(task),this.now(),this.now()+180000);
   return;
  }
  const app=localAppPlan(message,selected);
  if(app){
   // Keep the existing queue and its idempotency key. Store only validated, bound commands.
   const op=this.apps.resolve(account,id,app,selected);
   const answer=typeof op==='string';
   this.db.prepare('INSERT INTO turns(account,phone,id,message,state,action,reply,created,expires) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(account,id,requestId,message,answer?'done':'waiting',answer?'app_list':JSON.stringify(op),answer?op:'',this.now(),this.now()+180000);
   return;
  }
  if(selected)throw fail('指定应用后可发送“打开”“查版本”“查通知”或“点击 搜索”。');
  const direct:Record<string,PhoneAction>={'查手机电量':'status','让手机振动':'vibrate','查看备份状态':'backup_status','立即检查备份':'backup_now'};
  if(Object.hasOwn(direct,message)){
   this.db.prepare("INSERT INTO turns VALUES(?,?,?,?,'waiting',?,'',?,?)").run(account,id,requestId,message,direct[message],this.now(),this.now()+lifetime);
   return;
  }
  if(Number(this.db.prepare("SELECT COUNT(*) AS count FROM turns WHERE state='planning' AND expires>?").get(this.now())?.count)>=3)throw fail('电脑正在处理其他手机指令，请稍后重试。',429);
  const history=this.view(account,id).messages.filter(t=>!String(t.action).startsWith('app_')).slice(-8).map(t=>String(t.message)+' → '+String(t.reply)).join('\n').slice(-5000);
  this.db.prepare("INSERT INTO turns VALUES(?,?,?,?,'planning',NULL,'',?,?)").run(account,id,requestId,message,this.now(),this.now()+lifetime);
  void this.translate(account,id,requestId,message,history);
 }
 private async translate(account:string,id:string,requestId:string,message:string,history:string){
  let action:string|null=null,state='failed',reply='';
  try{
   const result=phonePlan.parse(await this.plan(message,history));
   if(result.action==='reply'){state='done';reply=result.reply||'请告诉我希望这部手机做什么。';}
   else if(result.action==='app_open'||result.action==='app_info'||result.action==='app_summary'){
    // The planner never receives the catalog. Only accept a target named in this turn.
    if(this.closed)return;
    const query=result.reply.trim();
    if(!query||!message.includes(query)||query.length>100){
     reply='请在本条指令中写明一个应用名称。';
    }else{
     try{
      const op=this.apps.resolve(account,id,{action:result.action,query});
      if(typeof op!=='string'&&op.targets.length===1){
       action=JSON.stringify(op);state='waiting';
      }else reply='请明确指定一个应用。';
     }catch(err){reply=err instanceof Error?err.message:'请核对应用授权。';}
    }
   }else{state='waiting';action=result.action;}
  }catch{reply='电脑上的 Codex 暂时无法处理这条指令，请核对登录和网络后重试。';}
  if(!this.closed)this.db.prepare("UPDATE turns SET action=?,state=?,reply=?,expires=min(expires,?) WHERE account=? AND phone=? AND id=? AND state='planning'").run(action,state,reply,this.now()+(action?.startsWith('{')?180000:lifetime),account,id,requestId);
 }
 poll(auth:PhonePrincipal,id:string,proof:string){
  this.authenticate(auth,id,proof);const account=auth.accountId;
  this.db.prepare('UPDATE phones SET seen=? WHERE account=? AND id=?').run(this.now(),account,id);this.expire(account,id);
  const task=this.db.prepare("SELECT id,action,expires FROM turns WHERE account=? AND phone=? AND state IN ('waiting','delivered') ORDER BY created,rowid LIMIT 1").get(account,id);
  if(task)this.db.prepare("UPDATE turns SET state='delivered' WHERE account=? AND phone=? AND id=? AND state='waiting'").run(account,id,String(task.id));
  if(typeof task?.action==='string'&&task.action.startsWith('{')){
   const op=JSON.parse(task.action) as AppRequest;
   return {...task,...op};
  }
  return task??null;
 }
 deskHint(account:string,id:string){
  return this.apps.hint(account,id);
 }
 receipt(auth:PhonePrincipal,id:string,proof:string,requestId:string,ok:boolean,text:string){
  this.authenticate(auth,id,proof);
  const row=this.db.prepare('SELECT state,reply,expires,action FROM turns WHERE account=? AND phone=? AND id=?').get(auth.accountId,id,requestId);
  if(ok&&typeof row?.action==='string'&&row.action.startsWith('{')&&JSON.parse(row.action).action==='app_train'){
   const request=JSON.parse(row.action) as AppRequest;
   try{
    const event=departure.parse(JSON.parse(text));
    const beijingDay=(n:number)=>Math.floor((n+28800000)/86400000);
    if(event.departure<=this.now()||(request.tomorrow&&beijingDay(event.departure)!==beijingDay(this.now())+1)
       ||(request.destination&&!event.destination.startsWith(request.destination.replace(/站$/,'')))){
     ok=false;text='通知中的车次与指定的时间或目的地不符，请在铁路 12306 核对。';
    }else text=JSON.stringify(event);
   }catch{throw fail('手机未返回完整的车次信息。');}
  }
  const state=ok?'done':'failed';
  if(row?.state===state&&row.reply===text)return;
  if(row?.state!=='delivered'||Number(row.expires)<=this.now())throw fail('此任务不能提交回执。',409);
  this.db.prepare('UPDATE turns SET state=?,reply=? WHERE account=? AND phone=? AND id=?').run(state,text,auth.accountId,id,requestId);
 }
 close(){this.closed=true;this.db.close();}
}
