import {chmodSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {teamCreateSchema,workPlanSchema,workerReportSchema,teamTerminal,type TeamAction,type TeamCall,type TeamRun,type TeamWorker,type VerifiedCollection,type WorkerReport} from '../../shared/codex-team.js';
import {createPrivateDirectory} from '../orchestration/private-storage.js';
import {privatePath} from '../../shared/private-files.mjs';

export interface TeamPorts {
  baseline(project:string):Promise<string>;
  dshReady():Promise<boolean>;
  shellNotice?():Promise<string>;
  certify?(worker:TeamWorker,report:WorkerReport):VerifiedCollection;
  completedFollowUp?(session:string,after:string):{id:string;output:string;input?:string}|undefined;
  execute(run:TeamRun,call:TeamCall,worker:TeamWorker|null,signal:AbortSignal,bind:(session:string)=>void,recover:boolean,notice?:(value:string)=>void):Promise<string>;
  stopCodex(session:string,requestId:string):Promise<void>;
}
export const teamError=(message:string,status=409)=>Object.assign(Error(message),{status});
export class Uncertain extends Error {}
export class MissingKey extends Error {}
const fresh=():TeamCall=>({id:randomUUID(),sessionId:null,state:'queued',error:'',output:''});
function decode(text:string){return JSON.parse(text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i,'$1'));}
export class CodexTeamService {
  private db:DatabaseSync;
  private active=new Map<string,{abort:AbortController;work:Promise<void>}>();
  private runs=new Map<string,TeamRun>();
  private closed=false;
  constructor(directory:string,private ports:TeamPorts){
    try{createPrivateDirectory(directory);}catch{throw teamError('协作记录目录需要本机用户的私有权限。');}
    const path=join(directory,'teams.sqlite');
    for(const suffix of ['','-wal','-shm']){
      const file=lstatSync(path+suffix,{throwIfNoEntry:false});
      if(file&&(!file.isFile()||file.nlink!==1||!privatePath(path+suffix,file)))throw teamError('协作记录文件权限无效。');
    }
    this.db=new DatabaseSync(path);chmodSync(path,0o600);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
    for(const row of this.db.prepare('SELECT body FROM runs').all()){
      const run=JSON.parse(String(row.body)) as TeamRun;
      this.runs.set(run.id,run);
      if(!teamTerminal(run.phase)){
        for(const call of [run.lead,...run.workers.map(w=>w.call),run.final]){
          if(call.state==='running'){call.state='unknown';call.error='主机曾重启，需核对原会话回执。';}
        }
        run.phase='attention';run.error='主机恢复后请核对并继续。';this.save(run);
      }
    }
  }
  private save(run:TeamRun){this.db.prepare('INSERT OR REPLACE INTO runs VALUES(?,?)').run(run.id,JSON.stringify(run));}
  async directory(){return {runs:this.list(),dshReady:await this.ports.dshReady(),...this.ports.shellNotice?{shellNotice:await this.ports.shellNotice()}:{}};}
  list(){return [...this.runs.values()].reverse().slice(0,100).map(({id,goal,phase,created})=>({id,goal,phase,created}));}
  detail(id:string){const r=this.runs.get(id);if(!r)throw teamError('任务不存在。',404);return structuredClone(r);}
  create(raw:unknown){
    const input=teamCreateSchema.parse(raw),prior=this.runs.get(input.requestId);
    if(prior){if(prior.goal!==input.goal||prior.projectId!==input.projectId||(prior.publicResearch||false)!==(input.publicResearch||false))throw teamError('任务编号已用于其他需求。');return this.detail(prior.id);}
    if(this.closed||this.active.size||[...this.runs.values()].some(r=>!teamTerminal(r.phase)))throw teamError('请先完成或停止当前分层协作任务。');
    const run:TeamRun={id:input.requestId,goal:input.goal,projectId:input.projectId,...input.publicResearch?{publicResearch:input.publicResearch}:{},revision:null,phase:'planning',created:Date.now(),lead:fresh(),final:fresh(),workers:[],error:'',result:''};
    this.save(run);this.runs.set(run.id,run);this.start(run);return this.detail(run.id);
  }
  private start(run:TeamRun,checkReplies=false){
    if(this.closed||this.active.has(run.id)||teamTerminal(run.phase))return;
    const abort=new AbortController();
    const work=Promise.resolve().then(()=>{
      if(checkReplies)this.readWorkerReplies(run);
      return this.drive(run,abort.signal);
    }).catch(error=>{
      if(!abort.signal.aborted){run.phase='attention';run.error=error instanceof Error?error.message:'调度失败';this.save(run);}
    }).finally(()=>{this.active.delete(run.id);});
    this.active.set(run.id,{abort,work});
  }
  private readWorkerReplies(run:TeamRun){
    for(const w of run.workers){
      if(w.provider!=='codex'||!['failed','unknown'].includes(w.call.state)||!w.call.sessionId)continue;
      const reply=this.ports.completedFollowUp?.(w.call.sessionId,w.call.id);
      if(!reply)continue;
      try{
        if(reply.output.length>64000)throw Error();
        const report=workerReportSchema.parse(decode(reply.output));
        this.verifyReport(w,report);
        w.previous=w.call;
        w.call={id:reply.id,sessionId:w.call.sessionId,output:reply.output,state:report.status==='done'?'done':'failed',error:report.status==='blocked'?report.result:''};
        w.report=report;w.clarification=reply.input?.slice(0,6000);
      }catch(e){if(e instanceof Error&&'status' in e)throw e;throw teamError(w.id+' 的最新回复缺少有效回执。请在原会话要求返回 status、result 和 evidence 后再核对。');}
    }
  }
  private verifyReport(w:TeamWorker,report:WorkerReport){
    if(report.status!=='done'||!w.collect)return;
    try{
      if(!this.ports.certify)throw Error('主机缺少取数校验能力。');
      w.verified=this.ports.certify(w,report);
    }catch(error){throw teamError(error instanceof Error?error.message:'取数校验失败。');}
  }
  private async dispatch(run:TeamRun,call:TeamCall,w:TeamWorker|null,signal:AbortSignal){
    const recover=call.state==='unknown';
    if(signal.aborted)return;
    call.state='running';call.error='';this.save(run);
    try{
      const output=await this.ports.execute(run,call,w,signal,id=>{
        if(signal.aborted)return;call.sessionId=id;this.save(run);
      },recover,value=>{if(!signal.aborted&&call.error!==value){call.error=value;this.save(run);}});
      if(signal.aborted)return;
      if(!output.trim()||output.length>64000)throw teamError('返回结果为空或超过交接上限。');
      call.output=output;
      if(w){
        w.report=workerReportSchema.parse(decode(output));
        try{this.verifyReport(w,w.report);}catch(e){
          if(w.corrected)throw e;
          w.corrected=true;call.state='failed';call.error=e instanceof Error?e.message:'请重新核查明细样本。';
          w.previous=call;w.call={...fresh(),sessionId:call.sessionId};delete w.report;return;
        }
        if(w.report.status==='blocked'){
          throw teamError(w.report.result);
        }
      }else if(call===run.lead){
        const plan=workPlanSchema.parse(decode(output));
        const collectors=plan.tasks.filter(t=>t.collect);
        if(run.publicResearch==='auto'&&!plan.mode)throw teamError('自动分工需要声明 mode 为 public_data 或 provided，请修正规划。');
        if(plan.mode==='provided'&&collectors.length)throw teamError('仅使用材料的计划不能调用公开网页工具。');
        if((run.publicResearch===true||plan.mode==='public_data')&&!collectors.length)throw teamError('公开取数计划必须安排带 collect 的明细采集步骤，请修正规划。');
        if(collectors.some(t=>t.tier!=='hard')||collectors.length&&!run.publicResearch)throw teamError('公开网页采集只能分派给已获取数范围的 Codex。');
        run.workers=plan.tasks.map(t=>({...t,provider:t.tier==='hard'?'codex':'dsh',call:fresh()}));
      }else run.result=output;
      call.state='done';call.error='';
    }catch(error){
      if(signal.aborted)return;
      call.state=error instanceof MissingKey?'waiting':error instanceof Uncertain?'unknown':'failed';
      call.error=error instanceof SyntaxError||error instanceof Error&&error.name==='ZodError'?'返回内容不符合任务协议，已保留原回执。':error instanceof Error?error.message:'执行失败。';
    }finally{this.save(run);}
  }
  private async drive(run:TeamRun,signal:AbortSignal){
    run.error='';
    if(run.projectId&&!run.revision){run.revision=await this.ports.baseline(run.projectId);this.save(run);}
    if(signal.aborted)return;
    if(run.lead.state!=='done'){
      run.phase='planning';this.save(run);await this.dispatch(run,run.lead,null,signal);
      if(signal.aborted)return;
      if(run.publicResearch&&run.lead.state==='failed'&&run.lead.output&&!run.planCorrection){
        run.planCorrection=run.lead.error;run.lead={...fresh(),sessionId:run.lead.sessionId};this.save(run);
        await this.dispatch(run,run.lead,null,signal);
        if(signal.aborted)return;
      }
      if((run.lead as TeamCall).state!=='done')throw teamError(run.lead.error);
    }
    run.phase='workers';this.save(run);
    while(!signal.aborted&&run.workers.some(w=>w.call.state!=='done')){
      const ready=run.workers.filter(w=>['queued','unknown'].includes(w.call.state)&&w.dependsOn.every(d=>run.workers.find(x=>x.id===d)?.call.state==='done'));
      const runnable:TeamWorker[]=[];
      for(const w of ready){
        // An ambiguous DSH call has no queryable native receipt. It may never be reissued.
        if(w.provider==='dsh'&&w.call.state==='unknown')continue;
        if(w.provider==='dsh'&&!await this.ports.dshReady()){w.call.state='waiting';w.call.error='等待 DSH 凭据，可单独改交 Codex。';continue;}
        runnable.push(w);if(runnable.length===2)break;
      }
      this.save(run);
      if(!runnable.length)throw teamError('请处理等待、失败或结果未知的步骤。已完成的结果会保留。');
      await Promise.all(runnable.map(w=>this.dispatch(run,w.call,w,signal)));
      if(runnable.some(w=>w.call.state==='unknown'))throw teamError('存在未确认回执，请核对原执行。');
    }
    if(signal.aborted)return;
    run.phase='synthesis';run.final.sessionId=run.lead.sessionId;this.save(run);
    if(run.final.state!=='done')await this.dispatch(run,run.final,null,signal);
    if(signal.aborted)return;
    run.phase=run.final.state==='done'?'completed':'attention';run.error=run.final.error;this.save(run);
  }
  async action(id:string,action:TeamAction){
    const r=this.runs.get(id);if(!r)throw teamError('任务不存在。',404);
    const payload=JSON.stringify([id,action]),prior=this.db.prepare('SELECT payload FROM actions WHERE id=?').get(action.requestId);
    if(prior){if(prior.payload!==payload)throw teamError('操作编号冲突。');return this.detail(id);}
    const record=()=>{
      this.db.exec('BEGIN IMMEDIATE');
      try{this.save(r);this.db.prepare('INSERT INTO actions VALUES(?,?)').run(action.requestId,payload);this.db.exec('COMMIT');}
      catch(error){this.db.exec('ROLLBACK');throw error;}
    };
    if(action.action==='stop'){
      if(!teamTerminal(r.phase)){
        r.phase='stopped';this.active.get(id)?.abort.abort();
        const pending=[r.lead,...r.workers.map(w=>w.call),r.final].filter(c=>c.state==='running'||c.state==='unknown');
        record();
        const codex=pending.filter(c=>c.sessionId&&!r.workers.some(w=>w.provider==='dsh'&&w.call===c));
        const stops=await Promise.allSettled(codex.map(c=>this.ports.stopCodex(c.sessionId!,c.id)));
        for(const c of pending){c.state='unknown';c.error='后续调度已停止。原执行状态请以会话回执为准。';}
        r.error=stops.some(s=>s.status==='rejected')?'已停止后续派发，部分原生会话中断待核对。':'已停止后续派发。';
        this.save(r);
      }
      return this.detail(id);
    }
    if(r.phase!=='attention'||this.active.has(id))throw teamError('任务状态已变化，请刷新。');
    if(action.action==='retry'){
      const w=r.workers.find(x=>x.id===action.task);
      if(!w||w.call.state!=='failed')throw teamError('仅能重试已确认失败的步骤。');
      w.previous=w.call;w.call=fresh();delete w.report;delete w.verified;delete w.corrected;
    }else if(action.action==='promote'){
      const w=r.workers.find(x=>x.id===action.task);
      if(!w||w.provider!=='dsh'||!['waiting','failed'].includes(w.call.state))throw teamError('只有明确未执行或已结束的 DSH 任务可以改派。');
      w.previous=w.call;w.call=fresh();w.provider='codex';delete w.report;
    }else{
      for(const w of r.workers)if(w.call.state==='waiting')w.call.state='queued';
      // A confirmed invalid/failed lead or synthesis may be corrected in the same session.
      for(const key of ['lead','final'] as const)if(r[key].state==='failed')r[key]={...fresh(),sessionId:r[key].sessionId};
    }
    record();this.start(r,action.action==='continue');return this.detail(id);
  }
  async close(){this.closed=true;for(const a of this.active.values())a.abort.abort();await Promise.all([...this.active.values()].map(a=>a.work));this.db.close();}
}
