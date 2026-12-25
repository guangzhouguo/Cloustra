import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';

export const appId=z.string().max(200).regex(/^[a-zA-Z][\w]*(?:\.[\w]+)+$/);
const clean=(max:number)=>z.string().trim().min(1).max(max).regex(/^[^\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]+$/);
const entry=z.object({id:appId,name:clean(100),version:clean(80),calendar:z.boolean().optional(),stamp:z.string().regex(/^\d{1,17}$/)}).strict();
export const appCatalog=z.object({
 apps:z.array(entry).max(1500).refine(list=>new Set(list.map(app=>app.id)).size===list.length),
 summaries:z.boolean(),rail:z.boolean().optional()
}).strict().nullable();
const access=z.enum(['none','open','summary','both']);
export const deskChange=z.discriminatedUnion('type',[
 z.object({type:z.literal('hold'),held:z.boolean()}).strict(),
 z.object({type:z.literal('refresh')}).strict(),
 z.object({type:z.literal('access'),id:appId,access,revision:z.string().uuid()}).strict()
]);
type App=z.infer<typeof entry>;
type Catalog=z.infer<typeof appCatalog>;
interface Desk {revision:string;catalog:string|null;permissions:string;refresh:number;held:number;updated:number}
export const departure=z.object({
 train:z.string().regex(/^[GDCZTK]\d{1,5}$/),origin:z.string().regex(/^[\u4e00-\u9fa5]{2,8}$/),
 destination:z.string().regex(/^[\u4e00-\u9fa5]{2,8}$/),departure:z.number().int().positive().max(8640000000000000)
}).strict();
export const calendarDraft=z.object({source:z.string().uuid(),lead:z.union([z.literal(15),z.literal(30),z.literal(60),z.literal(120)])}).strict();
export const appActions=['app_info','app_open','app_summary','app_tap','app_train','app_calendar'] as const;
export type AppAction=typeof appActions[number];
export interface AppRequest {action:AppAction; targets:App[]; label?:string; tomorrow?:boolean; destination?:string; event?:z.infer<typeof departure>;lead?:number;source?:string}
type AppPlan={action:AppAction;query:string;label?:string;shippingOnly?:boolean;tomorrow?:boolean;destination?:string}|{action:'app_list'};
const fail=(message:string)=>Object.assign(Error(message),{status:409});
const normalize=(s:string)=>s.normalize('NFKC').replace(/\s/g,'').toLowerCase();
const shipping=/淘宝|京东|菜鸟|顺丰|拼多多|中通|圆通|邮政|韵达|快递/;
export function localAppPlan(message:string,selected?:string):AppPlan|undefined {
 const m=message.trim().replace(/^(?:请|麻烦)?(?:帮我|给我|替我)?(?:在手机上)?/,'').replace(/[。！!？?]$/,'');
 if(/^(?:查看|查询|列出|看看|查一下)?(?:这部)?(?:手机)?(?:上)?(?:已安装的?|有)?(?:哪些|全部|所有)?(?:应用|软件|app)(?:列表)?$/i.test(m))return {action:'app_list'};
 const tap=/^(?:(?:在|打开)(.+?)(?:中|里|，|,|并|\s))?(?:点击|点一下|点)(?:按钮)?[「“"]?([^」”"]{1,60})[」”"]?$/.exec(m);
 if(tap&&(tap[1]||selected))return {action:'app_tap',query:tap[1]??'',label:tap[2].trim()};
 if(/高铁|车票|车次|列车/.test(m)&&!/^(?:打开|启动|进入)/.test(m)&&/查|看|提取|日历|提醒|通知/.test(m))
  return {action:'app_train',query:'com.MobileTicket',tomorrow:m.includes('明天'),destination:/(?:去|到|往)([一-龥]{2,8}?)(?:的|高铁|车票|列车)/.exec(m)?.[1]};
 const open=/^(?:打开|启动|进入)(.*)$/.exec(m);
 if(open)return {action:'app_open',query:open[1]};
 const notice=/^(?:查看|汇总|查询|统计|看看|查一下|查)?(.*?)(?:的)?(?:当前|可见|最新)?(?:通知摘要|通知数量|通知|物流|快递|包裹)$/.exec(m);
 if(notice)return {action:'app_summary',query:notice[1],shippingOnly:/快递|物流|包裹/.test(m)};
 const info=/^(?:查询|查看|查一下|查)?(.*?)(?:的)?(?:版本号?|应用信息)$/.exec(m);
 if(info)return {action:'app_info',query:info[1]};
}

export class PhoneApps {
 constructor(private db:DatabaseSync,private now:()=>number) {
  db.exec("CREATE TABLE IF NOT EXISTS phone_desks(account TEXT NOT NULL,phone TEXT NOT NULL,revision TEXT NOT NULL,catalog TEXT,permissions TEXT NOT NULL DEFAULT '{}',refresh INTEGER NOT NULL DEFAULT 0,held INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account,phone))");
 }
 private get(account:string,phone:string){
  const row=this.db.prepare('SELECT * FROM phone_desks WHERE account=? AND phone=?').get(account,phone) as unknown as Desk|undefined;
  return row??{revision:'',permissions:'{}',catalog:null,refresh:0,held:0,updated:0};
 }
 private save(account:string,phone:string,d:Desk){
  this.db.prepare('INSERT OR REPLACE INTO phone_desks(account,phone,revision,catalog,permissions,refresh,held,updated) VALUES(?,?,?,?,?,?,?,?)')
    .run(account,phone,randomUUID(),d.catalog,d.permissions,d.refresh,d.held,d.updated);
 }
 status(account:string,phone:string,known?:string){
  const d=this.get(account,phone);
  const base={revision:d.revision,held:!!d.held,refresh:!!d.refresh,updated:d.updated};
  if(known===d.revision&&known)return base;
  const c:Catalog=d.catalog?JSON.parse(d.catalog):null,permissions=JSON.parse(d.permissions);
  return {...base,shared:!!c,summaries:!!c?.summaries,rail:!!c?.rail,apps:c?.apps.map(({name,id,version,calendar})=>({name,id,version,calendar,access:permissions[id]??'none'}))??[]};
 }
 hint(account:string,phone:string){
  const d=this.get(account,phone);
  return {protocol:1,shared:!!d.catalog,refresh:!!d.refresh,known:!!d.updated,held:!!d.held};
 }
 private cancel(account:string,phone:string,all:boolean){
  this.db.prepare("UPDATE turns SET state='failed',reply=CASE WHEN state='delivered' THEN '授权已变化，已交给手机的操作请在手机上核对。' ELSE '接收已暂停或应用授权已变化，指令已取消。' END WHERE account=? AND phone=? AND state IN ('planning','waiting','delivered') AND (? OR action LIKE '{%')").run(account,phone,+all);
 }
 sync(account:string,phone:string,catalog:Catalog){
  const d=this.get(account,phone),old:Catalog=d.catalog?JSON.parse(d.catalog):null;
  const current=new Map(catalog?.apps.map(a=>[a.id,a]));
  const permissions:Record<string,string>=JSON.parse(d.permissions);
  for(const app of old?.apps??[]){
   const next=current.get(app.id);
   if(!next||next.stamp!==app.stamp||next.name!==app.name)delete permissions[app.id];
   else if(!catalog?.summaries&&permissions[app.id])permissions[app.id]=['open','both'].includes(permissions[app.id])?'open':'none';
  }
  const value=catalog?JSON.stringify(catalog):null;
  if(value!==d.catalog)this.cancel(account,phone,false);
  this.save(account,phone,{...d,catalog:value,permissions:JSON.stringify(permissions),refresh:0,updated:this.now()});
 }
 change(account:string,phone:string,change:z.infer<typeof deskChange>){
  const d=this.get(account,phone);
  if(change.type==='hold'){
   d.held=+change.held;
   if(change.held)this.cancel(account,phone,true);
  }else if(change.type==='refresh'){
   if(!d.catalog)throw fail('请先在手机开启应用共享。');
   d.refresh=1;
  }else{
   const catalog:Catalog=d.catalog?JSON.parse(d.catalog):null;
   if(d.revision!==change.revision||!catalog?.apps.some(a=>a.id===change.id))throw fail('应用列表已变化，请刷新后重试。');
   if(!catalog.summaries&&['both','summary'].includes(change.access))throw fail('请先在手机允许通知统计。');
   const permissions=JSON.parse(d.permissions);
   if(permissions[change.id]!==change.access)this.cancel(account,phone,false);
   permissions[change.id]=change.access;
   d.permissions=JSON.stringify(permissions);
  }
  this.save(account,phone,d);
 }
 resolve(account:string,phone:string,plan:AppPlan,selected?:string):AppRequest|string{
  const d=this.get(account,phone),c:Catalog=d.catalog?JSON.parse(d.catalog):null;
  if(d.held)throw fail('已暂停接收任务。');
  if(!c)throw fail('请在手机的「加入或管理这部手机」开启应用共享。');
  if(plan.action==='app_list')return '这部手机共享了 '+c.apps.length+' 个可启动应用。'+c.apps.slice(0,12).map(a=>a.name).join('、')+(c.apps.length>12?'等。完整列表见「手机应用」。':'');
  const q=normalize(plan.query);
  if(plan.action==='app_train'&&!c.rail)throw fail('请先在手机允许提取铁路 12306 通知中的车次。');
  const exact=c.apps.filter(a=>normalize(a.name)===q||normalize(a.id)===q);
  const match=plan.action==='app_train'?c.apps.filter(a=>a.id==='com.MobileTicket'):exact.length?exact:c.apps.filter(a=>q&&normalize(a.name).includes(q));
  if(plan.action==='app_summary'&&!selected&&!exact.length&&/和|、/.test(q)){
   const group=q.split(/和|、/).map(n=>c.apps.filter(a=>normalize(a.name)===n));
   if(group.some(list=>list.length!==1))throw fail('部分应用名称无法唯一匹配，请先核对手机应用列表。');
   const result=Array.from(new Set(group.flat()));
   if(result.length>12||!c.summaries||result.some(a=>!['summary','both'].includes(JSON.parse(d.permissions)[a.id])))throw fail('请逐个允许通知统计，每次最多查询 12 个应用。');
   return {action:plan.action,targets:result};
  }
  const permissions=JSON.parse(d.permissions);
  let targets=selected?c.apps.filter(a=>a.id===selected&&(!q||match.includes(a))):match;
  const group=plan.action==='app_summary'&&!selected&&!q;
  if(group)targets=c.apps.filter(a=>['summary','both'].includes(permissions[a.id])&&(!plan.shippingOnly||shipping.test(a.name)));
  if(!targets.length)throw fail(group?'请先在「应用授权」允许目标应用的通知统计。':'没有找到匹配的应用。请在「手机应用」核对名称，或刷新列表。');
  if(!group&&targets.length!==1)throw fail('找到多个同名应用，请在「手机应用」按包名选择。');
  if(targets.length>12)throw fail('应用超过 12 个，请指定一个应用查询。');
  for(const a of targets){
   const p=permissions[a.id];
   if(['app_open','app_tap','app_calendar'].includes(plan.action)&&!['open','both'].includes(p))throw fail('请先在「应用授权」允许打开 '+a.name+'。');
   if(['app_summary','app_train'].includes(plan.action)&&(!c.summaries||!['summary','both'].includes(p)))throw fail('请先在手机和「应用授权」允许 '+a.name+' 的通知统计。');
  }
  if(plan.action==='app_calendar'&&!targets[0].calendar)throw fail('请选择支持创建日程的日历应用。');
  return {action:plan.action,targets,...(plan.action==='app_train'?{tomorrow:plan.tomorrow,destination:plan.destination}:{}),...(plan.action==='app_tap'?{label:clean(60).parse(plan.label)}:{})};
 }
}
