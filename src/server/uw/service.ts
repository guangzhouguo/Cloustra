import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { CodexBridgeStatus, CodexDelivery, CodexSendRequest } from '../../shared/codex-sync.js';
import type { ModelId, SessionDetail, SessionItem } from '../../shared/types.js';
import type { UwDecision, UwDriver, UwDriverFactory, UwRequest, UwTask, UwView } from '../../shared/uw.js';
import { UwStore } from './store.js';

export interface UwHistoryPort {
  read(threadId: string, limit?: number): Promise<SessionDetail>;
  readTurn(threadId: string, turnId: string): Promise<{ status: string; items: SessionItem[]; observedAt?: string }>;
}
export interface UwCodexPort {
  status(threadId?:string): Promise<CodexBridgeStatus>;
  list(threadId: string): CodexDelivery[] | Promise<CodexDelivery[]>;
  send(threadId: string, request: CodexSendRequest): Promise<CodexDelivery>;
  reconcile(): Promise<void>;
  receipt?(threadId:string,requestId:string): CodexDelivery | null | Promise<CodexDelivery | null>;
  submit?(threadId:string,request:CodexSendRequest): Promise<CodexDelivery>;
}
export interface UwServiceOptions {
  modelService?:import('../model-service.js').ModelService;
  store: UwStore; adapter: UwHistoryPort; codexSync: UwCodexPort; driverFactory: UwDriverFactory;
  projectRoot: string; dataDir: string; model?: ModelId | (()=>ModelId); onChange?: () => void;
  resolveAttachments?: (ids: string[]) => Promise<unknown>;
  isConfigured?: (threadId:string) => boolean | Promise<boolean>;
  openDocument?: (threadId:string,path:string)=>Promise<{id:string;name:string}>;
}
const requestSchema = z.object({ requestId: z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/u),
  text: z.string().max(64000), attachmentIds: z.array(z.string().uuid()).max(10).refine(ids => new Set(ids).size === ids.length).optional() }).strict();
const decisionSchema = z.discriminatedUnion('kind',[z.object({kind:z.literal('finish'),message:z.string().trim().min(1)}).strict(),z.object({kind:z.enum(['send','ask','open']),message:z.string().trim().min(1).max(16000)}).strict()]);
const terminal = new Set(['submitted', 'completed', 'needs_input', 'failed', 'stopped']);
const error = (status: number, message: string) => Object.assign(new Error(message), { status });
const sentAck='已发送。';
const submittedAck='已提交。';
function mentionsPath(text:string,path:string):boolean {
  let source=text.replaceAll('file://','');
  try {source=decodeURIComponent(source);}catch { /* Ordinary prose may contain a literal percent sign. */ }
  let index=source.indexOf(path);
  while(index>=0){
    const before=source[index-1],after=source[index+path.length];
    const pathCharacter=/[\p{L}\p{N}_./\\-]/u;
    const endsHere=!after||!pathCharacter.test(after)||(after==='.'&&!pathCharacter.test(source[index+path.length+1]??''));
    if((!before||!pathCharacter.test(before))&&endsHere)return true;
    index=source.indexOf(path,index+1);
  }
  return false;
}
function documentPath(task:UwTask,value:string,detail:SessionDetail):string {
  if(!/(?:打开|预览|查看|阅读|读一下|看一下|看看|显示|展示|\b(?:open|preview|view|read|show)\b)/iu.test(task.text)
    ||/(?:不要|不许|禁止|别)\s*(?:打开|预览|查看|阅读|显示|展示)|\b(?:do not|don't|never)\s+(?:open|preview|view|read|show)\b/iu.test(task.text))throw new Error('No explicit document request');
  if(value.length>4096||/[\u0000-\u001f\u007f]/u.test(value)||!['.pdf','.png','.jpg','.jpeg','.webp'].includes(extname(value).toLowerCase()))throw new Error('Unsupported document path');
  if(!isAbsolute(detail.session.cwd))throw new Error('No selected project directory');
  const cwd=resolve(detail.session.cwd),path=resolve(cwd,value),within=relative(cwd,path);
  const inside=!!within&&!isAbsolute(within)&&within!=='..'&&!within.startsWith('..'+sep);
  if(!isAbsolute(value)&&!inside)throw new Error('Relative document path escapes current project');
  const native=detail.items.map(item=>item.sourceText??item.text).join('\n');
  if(![task.text,native].some(text=>mentionsPath(text,value)||mentionsPath(text,path))
    &&!(inside&&mentionsPath(task.text,within)))throw new Error('Document path has no source in this request or current native history');
  return path;
}

function readable(items: SessionItem[], max: number): string {
  const notice = '[上下文已裁剪；优先保留最近结论和消息，以下不是完整执行记录]\n';
  const candidates = items.slice(-200).map((item, index) => ({ item, index }));
  const priority = (item: SessionItem) => item.role === 'assistant' && item.assistantPhase === 'final' ? 0
    : item.role === 'assistant' || item.role === 'user' ? 1 : 2;
  candidates.sort((a, b) => priority(a.item) - priority(b.item) || b.index - a.index);
  const selected: Array<{ index: number; value: string }> = [];
  let remaining = max - notice.length;
  let truncated = items.length > candidates.length;
  for (const { item, index } of candidates) {
    if (remaining < 80) { truncated = true; break; }
    const imageCount = item.imageSources?.length ?? item.images?.length ?? 0;
    const value = `[${item.role}${item.assistantPhase ? `/${item.assistantPhase}` : ''}] ${item.text}${imageCount ? `\n[含 ${imageCount} 张图片；这里只提供记录文字，未向云舱模型提供图像像素]` : ''}`;
    const limit = Math.min(remaining - 2, 12000);
    let bounded = value;
    if (value.length > limit) {
      const marker = '\n[中间内容省略]\n';
      const head = Math.floor((limit - marker.length) / 2);
      bounded = value.slice(0, head) + marker + value.slice(-(limit - marker.length - head));
      truncated = true;
    }
    selected.push({ index, value: bounded }); remaining -= bounded.length + 2;
  }
  return (truncated ? notice : '') + selected.sort((a, b) => a.index - b.index).map(part => part.value).join('\n\n');
}

/** Only explicit floating-panel requests enter this service; it never watches arbitrary chats. */
export class UwService {
  private readonly workers = new Map<string, Promise<void>>();
  private readonly drivers = new Map<string, UwDriver>();
  private readonly disposing = new WeakMap<UwDriver,Promise<void>>();
  private closeDriver(taskId:string,driver:UwDriver){
    if(this.drivers.get(taskId)===driver)this.drivers.delete(taskId);
    let pending=this.disposing.get(driver);
    if(!pending){pending=Promise.resolve().then(()=>driver.close());this.disposing.set(driver,pending);}
    return pending;
  }
  private stopped = false;
  private scheduled = false;
  private idleRevision?: number;

  constructor(private readonly options: UwServiceOptions) { options.store.interruptThinking(); }

  private changed(): void { this.options.onChange?.(); }
  private current(id: string): UwTask | null {
    const task = this.options.store.get(id);
    return !this.stopped && task && !terminal.has(task.status) ? task : null;
  }
  private schedule(): void {
    if (this.stopped || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.stopped) void this.reconcile().catch(() => {});
    });
  }

  async get(threadId: string): Promise<UwView> {
    const detail = await this.options.adapter.read(threadId, 1);
    if (detail.session.id !== threadId) throw error(409, '原会话身份不匹配。');
    const messages = this.options.store.listMessages(threadId);
    // Attach only the referenced native round. HTTP projection is responsible for safe media URLs.
    const sources = new Map<string, SessionItem[]>();
    await Promise.all([...new Set(messages.slice(-30).flatMap(message => message.sourceTurnId ? [message.sourceTurnId] : []))].map(async turnId => {
      try { sources.set(turnId, (await this.options.adapter.readTurn(threadId, turnId)).items.slice(-200)); } catch { /* leave source unavailable */ }
    }));
    const configured = this.options.isConfigured ? await this.options.isConfigured(threadId) : true;
    return { threadId, modelSource:this.options.modelService?.uwSource(threadId), messages: messages.map(message => {
      const items = message.sourceTurnId ? sources.get(message.sourceTurnId) : undefined;
      return items ? { ...message, source: { turnId: message.sourceTurnId!, items } } : message;
    }), tasks: this.options.store.listTasks(threadId), session: detail.session,
    canSend: !this.stopped && !detail.session.archived && configured,
    reason: detail.session.archived ? '原会话已归档。' : !configured ? this.options.modelService?.unavailableReason(threadId)??'请先配置云舱模型。' : this.stopped ? '云舱服务正在关闭。' : '' };
  }

  async display(threadId:string,before?:string,limit=100,taskBefore?:string):Promise<UwView> {
    const detail=await this.options.adapter.read(threadId,1);if(detail.session.id!==threadId)throw error(409,'原会话身份不匹配。');
    const page=this.options.store.displayMessages(threadId,before,limit),tasks=this.options.store.displayTasks(threadId,taskBefore);
    const sources=new Map<string,Promise<{status:string;items:SessionItem[]}>>();
    const messages=await Promise.all(page.items.map(async message=>{
      if(!message.sourceTurnId)return message;
      try{let read=sources.get(message.sourceTurnId);if(!read){read=this.options.adapter.readTurn(threadId,message.sourceTurnId);sources.set(message.sourceTurnId,read);}return {...message,source:{turnId:message.sourceTurnId,items:(await read).items}};}catch{return message;}
    }));
    const configured=this.options.isConfigured?await this.options.isConfigured(threadId):true;
    return {threadId,modelSource:this.options.modelService?.uwSource(threadId),messages,tasks:tasks.items,messagePage:{before:page.before,hasMore:page.hasMore},taskPage:{before:tasks.before,hasMore:tasks.hasMore},activeTaskCount:this.options.store.activeTaskCount(threadId),session:detail.session,canSend:!this.stopped&&!detail.session.archived&&configured,reason:detail.session.archived?'原会话已归档。':!configured?this.options.modelService?.unavailableReason(threadId)??'请先配置云舱模型。':this.stopped?'云舱服务正在关闭。':''};
  }
  async displayFile(threadId:string,messageId:string,kind:'text'|'source'):Promise<{bytes:Buffer;mime:string;name:string}> {
    const detail=await this.options.adapter.read(threadId,1);if(detail.session.id!==threadId)throw error(409,'原会话身份不匹配。');
    const message=this.options.store.displayMessage(threadId,messageId);if(!message)throw error(404,'UW 消息不存在。');
    if(kind==='text')return {bytes:Buffer.from(message.text),mime:'text/plain',name:'UW-message.txt'};
    if(!message.sourceTurnId)throw error(404,'此消息没有原会话引用。');
    const turn=await this.options.adapter.readTurn(threadId,message.sourceTurnId);
    // Export only this authorized conversation turn, never a storage row or profile.
    const items=turn.items.map(item=>({id:item.id,role:item.role,kind:item.kind,text:item.sourceText??item.text,timestamp:item.timestamp,turnId:item.turnId,assistantPhase:item.assistantPhase}));
    return {bytes:Buffer.from(JSON.stringify({threadId,turnId:message.sourceTurnId,items})),mime:'application/json',name:'Codex-turn.json'};
  }

  async send(threadId: string, input: UwRequest): Promise<UwTask> {
    if (this.stopped) throw error(503, '云舱服务正在关闭。');
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success || (!parsed.data.text.trim() && !parsed.data.attachmentIds?.length)) throw error(400, '请输入文字或选择图片，最多 10 张。');
    const request = parsed.data;
    const prior = this.options.store.prior(threadId, request);
    if (prior) return prior;
    const admission=this.options.modelService?.managedRevision(threadId);
    const detail = await this.options.adapter.read(threadId, 1);
    if (detail.session.id !== threadId || detail.session.archived) throw error(409, '此会话身份不匹配或已归档，未创建任务。');
    if (this.options.isConfigured && !(await this.options.isConfigured(threadId))) throw error(409,this.options.modelService?.unavailableReason(threadId)??'请先配置云舱模型。');
    if (request.attachmentIds?.length) {
      try {
        if (!this.options.resolveAttachments) throw new Error('Unavailable');
        await this.options.resolveAttachments(request.attachmentIds);
      } catch { throw error(400, '图片暂不可读取，请重新选择后发送。'); }
    }
    if (this.stopped) throw error(503, '云舱服务正在关闭。');
    const model=this.options.modelService?.defaultModel(threadId)??(typeof this.options.model==='function'?this.options.model():this.options.model??'deepseek-v4-pro');
    if(admission!==undefined)this.options.modelService!.assertManagedAdmission(admission,threadId);
    this.options.modelService?.validateManagedModel(model,threadId);
    const task = this.options.store.create(threadId, request, model);
    this.options.modelService?.bindManaged('uw',task.id,threadId);
    this.changed(); this.schedule();
    return task;
  }

  modelBusy():boolean{return this.workers.size>0||this.drivers.size>0||this.options.store.pendingThreads().length>0;}

  async stop(threadId: string, taskId: string): Promise<UwTask> {
    const task = this.options.store.get(taskId);
    if (!task || task.threadId !== threadId) throw error(404, '云舱任务不存在。');
    if (terminal.has(task.status)) return task;
    const updated = this.options.store.finish(task, 'stopped', task.deliveryRequestId
      ? '已停止云舱后续调度。此前交给 Codex 的要求可能仍在执行；如需终止，请在 Codex 中停止。'
      : '已停止此云舱任务，未再向 Codex 派发要求。');
    this.changed();
    const driver = this.drivers.get(taskId);
    if (driver) await this.closeDriver(taskId,driver).catch(() => {});
    this.schedule();
    return updated;
  }

  async reconcile(trigger: 'timer' | 'manual' = 'manual'): Promise<void> {
    if (this.stopped) return;
    const { store } = this.options;
    const revision = store.reconciliationRevision;
    if (trigger === 'timer' && this.idleRevision === revision && !this.workers.size && !this.scheduled) return;
    this.idleRevision = undefined;
    // Transport owns network reconciliation. UW only reads its durable local receipts.
    const submitted = store.submittedTasks();
    await this.refreshSubmitted(submitted);
    if (this.stopped) return;
    const threads = store.pendingThreads();
    // Receipts can change without a UW write. A write during the await may
    // also move a task out of the queue into the already-scanned receipt set.
    if (!submitted.length && !threads.length && !this.workers.size && revision === store.reconciliationRevision) {
      this.idleRevision = revision;
    }
    const pending: Promise<void>[] = [];
    for (const threadId of threads) {
      let worker = this.workers.get(threadId);
      if (!worker) {
        worker = this.advance(threadId).finally(() => { this.workers.delete(threadId); });
        this.workers.set(threadId, worker);
      }
      pending.push(worker);
    }
    await Promise.all(pending);
  }

  private async advance(threadId: string): Promise<void> {
    const selected = this.options.store.next(threadId);
    if (!selected) return;
    let task: UwTask | null = selected;
    let inference:import('../model-service.js').ManagedModelTurn|undefined;
    let activeDriver:UwDriver|undefined;
    try {
      this.options.modelService?.assertManagedBinding('uw',task.id,threadId);
      if (task.status === 'dispatching' || task.status === 'waiting' || task.round>0) {
        await this.dispatchOrObserve(task);
        task = this.current(task.id);
        if (!task || task.status === 'waiting' || task.status === 'dispatching') return;
      }
      if (task.status === 'queued' || task.status === 'thinking') {
        task = this.options.store.update(task.id, { status: 'thinking', error: null }); this.changed();
        const detail = await this.options.adapter.read(threadId, 200);
        if (!this.current(task.id)) return;
        if (detail.session.id !== threadId || detail.session.archived) throw new Error('Unavailable original session');
        const pendingOpen=this.options.store.pendingOpen(task.id);
        if(pendingOpen){await this.openDocument(task,pendingOpen,detail);return;}
        inference=await this.options.modelService?.beginManagedTurn('uw',task.id,task.model,randomUUID(),threadId);
        if(!this.current(task.id))return;
        let driver = this.drivers.get(task.id);
        if (!driver) {
          driver = await this.options.driverFactory({ projectRoot: this.options.projectRoot, cwd:detail.session.cwd, dataDir: this.options.dataDir, model: task.model,connection:inference?.connection });
          activeDriver=driver;
          if (!this.current(task.id)) return;
          this.drivers.set(task.id, driver);
        }
        activeDriver=driver;
        const decision = decisionSchema.parse(await driver.decide({
          task,
          history: this.options.store.referenceHistory(threadId, task.id,id=>!this.options.modelService||this.options.modelService.sameBinding('uw',id,selected.id)),
          original: { title: detail.session.title, cwd: detail.session.cwd, text: readable(detail.items, 60000), coverageNote: detail.coverageNote },
          results: this.options.store.results(task.id),
        })) as UwDecision;
        await inference?.assertActive();
        if (!this.current(task.id)) return;
        if(decision.kind==='open'){
          const path=documentPath(task,decision.message,detail);
          task=this.options.store.decide(task,{kind:'open',message:path});this.changed();
          await this.openDocument(task,path,detail);return;
        }
        task = this.options.store.decide(task, decision); this.changed();
        if (decision.kind === 'send') await this.dispatchOrObserve(task,inference?.assertActive);
      }
    } catch {
      if (task && this.current(task.id)) {
        this.options.store.finish(task, 'failed', '云舱暂时未能处理此任务，已停止后续调度。已交给 Codex 的要求不会因此重发，请查看原会话。');
        this.changed();
      }
    } finally {
      let outcome:'completed'|'unknown'='completed';
      if (!this.current(selected.id)||inference?.connection.protocol==='responses'||inference?.connection.accountRelay) {
        if (activeDriver) await this.closeDriver(selected.id,activeDriver).catch(() => {outcome='unknown';});
      }
      try{await inference?.finish(outcome);}catch{if(this.current(selected.id))this.options.store.finish(selected,'failed','原推理回执尚未确认，任务不会自动重发。');this.changed();}
    }
  }

  private async openDocument(task:UwTask,value:string,detail:SessionDetail):Promise<void> {
    if(!this.current(task.id))return;
    const path=documentPath(task,value,detail);
    let document:{id:string;name:string};
    try{
      if(!this.options.openDocument)throw error(503,'文档功能暂不可用，请稍后重试。');
      document=await this.options.openDocument(task.threadId,path);
    }catch(cause){
      if(!this.current(task.id))return;
      // Only the document backend's public validation errors may appear in chat.
      const status=(cause as {status?:unknown})?.status;
      if(cause instanceof Error&&[400,404,409,413,415,422,503].includes(status as number)
        &&cause.message.length>0&&cause.message.length<=500&&!/[\u0000-\u001f\u007f]/u.test(cause.message)){
        this.options.store.finish(task,'needs_input',cause.message);this.changed();return;
      }
      throw cause;
    }
    if(!this.current(task.id))return;
    if(typeof document.id!=='string'||!document.id||document.id.length>200||/[\u0000-\u001f\u007f]/u.test(document.id)
      ||typeof document.name!=='string'||!document.name)throw new Error('Invalid document descriptor');
    this.options.store.finish(task,'completed',`已准备好「${document.name.slice(0,240)}」，点击文件即可查看。`,document.id);this.changed();
  }

  private async receipt(task:UwTask):Promise<CodexDelivery|null> {
    if(!task.deliveryRequestId)return null;
    const transport=this.options.codexSync;
    const delivery=transport.receipt?await transport.receipt(task.threadId,task.deliveryRequestId)
      :(await transport.list(task.threadId)).find(value=>value.requestId===task.deliveryRequestId&&value.threadId===task.threadId)??null;
    if(delivery&&(delivery.threadId!==task.threadId||delivery.requestId!==task.deliveryRequestId))throw new Error('Wrong delivery identity');
    return delivery;
  }

  private receiptOutcome(delivery:CodexDelivery):{status:'completed'|'needs_input'|'submitted';message:string} {
    if(delivery.turnId||['accepted','running','completed'].includes(delivery.status))return {status:'completed',message:sentAck};
    if(delivery.status==='queued'&&delivery.queueId?.trim())return {status:'completed',message:'已加入队列。'};
    if(['failed','interrupted','cancelled'].includes(delivery.status))return {status:'needs_input',message:'消息未能送达，请查看原会话。'};
    return {status:'submitted',message:submittedAck};
  }

  private async refreshSubmitted(submitted: UwTask[]):Promise<void> {
    for(const task of submitted){
      if(this.stopped)return;
      try {
        const delivery=await this.receipt(task);if(!delivery)continue;
        const outcome=this.receiptOutcome(delivery);if(outcome.status==='submitted')continue;
        if(this.options.store.settleSubmission(task.id,outcome.status,outcome.message,delivery.turnId??undefined))this.changed();
      } catch { /* Local receipt absence never blocks new UW work or triggers another send. */ }
    }
  }

  private async dispatchOrObserve(task: UwTask,assertActive?:()=>Promise<void>): Promise<void> {
    const { store, codexSync } = this.options;
    if (!task.deliveryRequestId || !this.current(task.id)) return;
    let delivery = await this.receipt(task);
    if (!this.current(task.id)) return;
    if (!delivery) {
      if (task.turnId) { store.finish(task,'completed',sentAck);this.changed();return; }
      const dispatch = store.dispatch(task.id);
      if (!dispatch) throw new Error('Missing prepared dispatch');
      if (dispatch.attempted) {
        store.finish(task,'needs_input','发送回执暂不可用，请查看原会话。');this.changed();return;
      }
      let status: CodexBridgeStatus;
      try { status = await codexSync.status(task.threadId); } catch {
        if(this.current(task.id)){store.finish(task,'needs_input','Codex 暂未连接，这条消息未发送。');this.changed();}return;
      }
      if (!this.current(task.id)) return;
      if (!status.canSend) {
        store.finish(task,'needs_input','Codex 暂未连接，这条消息未发送。');this.changed();return;
      }
      await assertActive?.();if(!this.current(task.id))return;
      // A fixed identity and write-ahead marker protect against duplicate submissions.
      store.markAttempted(task.id);
      try {
        const submit=codexSync.submit?.bind(codexSync)??codexSync.send.bind(codexSync);
        delivery = await submit(task.threadId, { requestId: task.deliveryRequestId, text: dispatch.text,
          ...(task.round === 1 && task.attachmentIds.length ? { attachmentIds: task.attachmentIds } : {}) });
      } catch {
        if(!this.current(task.id))return;
        delivery=await this.receipt(task);
        if(!delivery){store.finish(task,'needs_input','发送回执暂不可用，请查看原会话。');this.changed();return;}
      }
    }
    if (delivery.threadId !== task.threadId || delivery.requestId !== task.deliveryRequestId) throw new Error('Wrong delivery identity');
    const current = store.get(task.id)!;
    // Never revive a stopped task or replay its delivery when a late result arrives.
    if (current.status === 'stopped' || this.stopped) {
      if (delivery.turnId) store.update(task.id, { turnId: delivery.turnId });
      this.changed(); return;
    }
    if(!this.current(task.id))return;
    task=store.update(task.id,{turnId:delivery.turnId??task.turnId,error:null});
    const outcome=this.receiptOutcome(delivery);
    store.finish(task,outcome.status,outcome.message);this.changed();
  }

  async close(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    await Promise.allSettled([...this.drivers].map(([id,driver]) => this.closeDriver(id,driver)));
    await Promise.allSettled([...this.workers.values()]);
  }
}
