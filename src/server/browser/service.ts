import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import type {
  BrowserCard,
  BrowserCardDraft,
  BrowserDriver,
  BrowserDriverFactory,
  BrowserJob,
  BrowserMessageInput,
  BrowserActivity,
  BrowserRespond,
  BrowserSearchRound,
  BrowserSnapshot,
  BrowserStart,
  BrowserView,
  BrowserVerificationInput,
  BrowserVerificationContinue,
  BrowserVerificationFrame,
} from "../../shared/browser.js";
import type { BrowserAction, BrowserEnginePort, BrowserFile, BrowserVerificationStream } from "./ports.js";
import { BrowserStore, type BrowserRecord } from "./store.js";
import {browserHistory} from "./context.js";
import {removeBrowserRecordFiles,pruneBrowserOrphans} from "./retention.js";
import {googlePageKind,googleSearchOrigin} from './google.js';
import {
  mergeSearchResults,
  searchProviderNames,
  searchProviders,
  searchResults,
  searchUrl,
} from "./search.js";
function fail(message: string, status = 409): never {
  throw Object.assign(Error(message), { status });
}
import {browserStartSchema,browserMessageSchema,browserRespondSchema,browserVerificationInputSchema,browserVerificationContinueSchema,browserVerificationRestartSchema} from '../../shared/remote/browser.js';
export {browserStartSchema,browserMessageSchema,browserRespondSchema,browserVerificationInputSchema,browserVerificationContinueSchema,browserVerificationRestartSchema} from '../../shared/remote/browser.js';
function googleChallenge(snapshot: BrowserSnapshot): boolean {
  return googlePageKind(snapshot.url)==='challenge';
}
interface Work {
  id: string;
  prompt?: string;
  action?: BrowserAction;
  hiddenValues?: string[];
  download?: { snapshotId: string; elementId: string };
  refresh?: boolean;
  verification?: BrowserVerificationContinue;
}
interface Options {
  modelService?:import('../model-service.js').ModelService;
  store: BrowserStore;
  engine: BrowserEnginePort;
  driverFactory: BrowserDriverFactory;
  projectRoot: string;
  dataDir: string;
  isConfigured: () => boolean;
  onChange?: () => void;
}
export class BrowserService {
  modelBusy():boolean{return !!this.activeId||!!this.worker||!!this.driver||this.stopping.size>0||this.verificationBusy.size>0||this.options.store.list().some(job=>['queued','running','waiting'].includes(job.status)||!!job.verification);}
  private queue: Work[] = [];
  private worker: Promise<void> | null = null;
  private closed = false;
  private stopping = new Set<string>();
  private driver: BrowserDriver | null = null;
  private readonly disposing = new WeakMap<BrowserDriver,Promise<void>>();
  private closeDriver(){
    const driver=this.driver;if(!driver)return Promise.resolve();
    let pending=this.disposing.get(driver);
    if(!pending){pending=Promise.resolve().then(()=>driver.close());this.disposing.set(driver,pending);}
    return pending;
  }
  private activeId: string | null = null;
  private secrets = new Map<string, Set<string>>();
  private pages = new Set<string>();
  private verificationBusy = new Set<string>();
  private liveVerifications=new Map<string,{close:()=>Promise<void>;replace:()=>Promise<void>}>();
  private restoredVerifications=new Set<string>();
  private retentionTimer:ReturnType<typeof setInterval>;
  private cleanup:Promise<void>=Promise.resolve();
  constructor(private options: Options) {
    options.store.recover();
    this.prune();
    this.sweep();
    this.retentionTimer=setInterval(()=>{this.prune();this.sweep();},60*60*1000);this.retentionTimer.unref?.();
  }
  private prune(){
    for(const record of this.options.store.pruneExpired()){
      const id=record.job.id;this.pages.delete(id);this.secrets.delete(id);
      this.cleanup=this.cleanup.then(async()=>{await this.liveVerifications.get(id)?.close();await this.options.engine.closePage(id);await removeBrowserRecordFiles(this.options.dataDir,record);}).catch(()=>{});
    }
  }
  private sweep(){
    const jobs=this.options.store.list();
    this.cleanup=this.cleanup.then(()=>pruneBrowserOrphans(this.options.dataDir,new Set(jobs.map(j=>j.id)),new Set(jobs.flatMap(j=>j.artifacts.map(f=>f.id))))).catch(()=>{});
  }
  history(offset=0){this.prune();return {jobs:this.options.store.archive(offset,30),total:this.options.store.count(),configured:this.options.isConfigured()};}

  list() {
    this.prune();
    return {
      jobs: this.options.store.recent(),
      total: this.options.store.count(),
      configured: this.options.isConfigured(),
    };
  }
  get(id: string): BrowserJob {
    this.prune();
    return this.options.store.get(id) ?? fail("网页任务不存在。", 404);
  }
  private record(id: string): BrowserRecord {
    return this.options.store.record(id) ?? fail("网页任务不存在。", 404);
  }
  private changed() {
    try {
      this.options.onChange?.();
    } catch {}
  }
  start(value: BrowserStart): BrowserJob {
    const input = browserStartSchema.parse(value);
    const old = this.options.store.prior(input);
    if (old) return old;
    this.options.modelService?.validateManagedModel(input.model);
    if (this.closed) fail("网页助手正在关闭。", 503);
    if (!this.options.isConfigured()) fail("请先配置云舱模型。", 503);
    if (
      this.options.store
        .list()
        .filter((j) => ["queued", "running"].includes(j.status)).length >= 8
    )
      fail("已有多个网页任务，请等待完成后再试。", 429);
    const job = this.options.store.create(input);
    this.options.modelService?.bindManaged('browser',job.id);
    this.enqueue({ id: job.id });
    return job;
  }
  message(id:string,value:BrowserMessageInput):BrowserJob{
    this.options.modelService?.assertManagedBinding('browser',id);
    const input=browserMessageSchema.parse(value);
    const signature=JSON.stringify(['message',input.text,input.model,input.expectedTurnId]);
    if(this.options.store.receipt(input.requestId,id,signature))return this.get(id);
    this.get(id);
    if(this.activeId===id||this.stopping.has(id))fail('上一轮正在结束，请稍后再发送。');
    if(this.closed||!this.options.isConfigured())fail('网页助手暂时不可用。',503);
    if(this.options.store.list().filter(j=>['queued','running'].includes(j.status)).length>=8)fail('请等待已有任务完成。',429);
    const job=this.options.store.acceptMessage(id,input);this.enqueue({id});return job;
  }
  private activity(id:string,kind:BrowserActivity['kind'],text:string){
    const record=this.record(id);record.job.activity=[...(record.job.activity??[]),{id:randomUUID(),kind,text:this.scrub(id,text).slice(0,2000),createdAt:new Date().toISOString()}].slice(-40);this.options.store.save(record);this.changed();
  }
  private enqueue(work: Work) {
    this.queue.push(work);
    this.changed();
    this.kick();
  }
  private signature(body: BrowserRespond) {
    return JSON.stringify([
      body.cardId,
      body.optionId ?? null,
      body.action ?? null,
      Object.keys(body.values ?? {}).sort(),
    ]);
  }
  respond(id: string, value: BrowserRespond): BrowserJob {
    this.options.modelService?.assertManagedBinding('browser',id);
    const body = browserRespondSchema.parse(value);
    const job = this.get(id);
    const signature = this.signature(body);
    if (this.options.store.receipt(body.requestId, id, signature)) return job;
    if (this.closed || this.activeId===id || this.stopping.has(id) || job.verification || !["waiting", "completed"].includes(job.status))
      fail("任务当前不能重复提交，请先核对状态。");
    const card = job.view?.cards.find((c) => c.id === body.cardId);
    if (!card) fail("此交互已更新，请查看最新结果。");
    let work: Work = { id };
    if (card.kind === "choice") {
      const option = card.options.find((o) => o.id === body.optionId);
      if (!option || body.values || body.action)
        fail("请选择当前卡片提供的选项。", 400);
      work.prompt = option.prompt;
    } else if (card.kind === "form") {
      if (!body.values || body.optionId || body.action)
        fail("表单提交不完整。", 400);
      const fields = card.fields;
      for (const [key, value] of Object.entries(body.values)) {
        const field = fields.find((f) => f.id === key);
        if (!field) fail("此字段不属于当前网页表单。", 400);
        if (
          field.kind === "select" &&
          !field.options?.some((o) => o.value === value)
        )
          fail("下拉选择已变化，请更新网页。", 400);
        if (
          ["checkbox", "radio"].includes(field.inputType ?? "") &&
          !["true", "false"].includes(value)
        )
          fail("选择字段格式不正确。", 400);
      }
      if (
        fields.some(
          (f) =>
            f.required &&
            (f.inputType === "radio"
              ? !fields.some(
                  (other) =>
                    other.inputType === "radio" &&
                    other.group === f.group &&
                    body.values?.[other.id] === "true",
                )
              : f.inputType === "checkbox"
                ? body.values?.[f.id] !== "true"
                : !body.values?.[f.id]?.trim()),
        )
      )
        fail("请填写必填字段。", 400);
      const selectedRadios = fields.filter(
        (f) => f.inputType === "radio" && body.values?.[f.id] === "true",
      );
      if (
        new Set(selectedRadios.map((f) => f.group ?? f.id)).size !==
        selectedRadios.length
      )
        fail("同一组选项只能选择一项。", 400);
      work.action = {
        snapshotId: card.snapshotId,
        fields: { ...body.values },
        ...(card.submitId ? { clickId: card.submitId } : {}),
      };
      work.hiddenValues = fields
        .filter(
          (f) =>
            f.kind === "input" &&
            !["checkbox", "radio"].includes(f.inputType ?? ""),
        )
        .map((f) => body.values?.[f.id] ?? "")
        .filter(Boolean);
    } else if (card.kind === "download") {
      if (body.action !== "download" || body.values || body.optionId)
        fail("下载请求不正确。", 400);
      work.download = {
        snapshotId: card.snapshotId,
        elementId: card.elementId,
      };
    } else fail("此卡片不包含可执行操作。", 400);
    this.options.store.reserve(body.requestId, id, signature);
    this.options.store.appendUser(id,card.kind==='choice'?work.prompt!:card.kind==='form'?'已确认填写网页表单（填写内容不进入对话）':'下载：'+card.title,body.requestId);
    const next = this.options.store.update(id, {
      status: "queued",
      error: null,
      progress: work.action ? "等待提交到网页" : "等待继续处理",
    });
    this.enqueue(work);
    return next;
  }
  private pendingVerification(id: string, verificationId: string) {
    this.options.modelService?.assertManagedBinding('browser',id);
    const job = this.get(id);
    if (
      this.closed ||
      job.status !== "waiting" ||
      job.verification?.id !== verificationId
    )
      fail("验证会话已变化，请重新读取任务。");
    return job;
  }
  private async verificationOperation<T>(
    id: string,
    verificationId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.pendingVerification(id, verificationId);
    if (this.verificationBusy.has(id)) fail("验证画面正在操作，请稍后再试。");
    this.verificationBusy.add(id);
    try {
      const result = await operation();
      this.pendingVerification(id, verificationId);
      return result;
    } finally {
      this.verificationBusy.delete(id);
    }
  }
  async openVerificationStream(id:string,verificationId:string,onFrame:(frame:BrowserVerificationFrame)=>void,onError:(error:Error)=>void){
    z.string().uuid().parse(verificationId);this.pendingVerification(id,verificationId);
    await this.liveVerifications.get(id)?.replace();
    let port:BrowserVerificationStream|undefined,closed=false;
    const owner={
      close:async()=>{if(closed)return;closed=true;if(this.liveVerifications.get(id)===owner)this.liveVerifications.delete(id);await port?.close();},
      replace:async()=>{if(closed)return;onError(Object.assign(Error('已在另一个窗口打开。'),{status:410,code:'verification_replaced'}));await owner.close();},
    };
    this.liveVerifications.set(id,owner);
    const assertCurrent=()=>{this.pendingVerification(id,verificationId);if(closed||this.liveVerifications.get(id)!==owner)fail('接管窗口已变化。',410);};
    const frame=(value:Omit<BrowserVerificationFrame,'verificationId'>)=>{try{assertCurrent();onFrame({...value,verificationId});}catch{void owner.close();}};
    const error=(cause:Error)=>{if(!closed)onError(Object.assign(Error('网页连接需要恢复。'),{status:(cause as {status?:number}).status??502}));};
    try{
      await this.verificationOperation(id,verificationId,async()=>{
        const engine=this.options.engine;if(!engine.verificationStream)fail('当前主机不支持实时画面。',501);
        try{port=await engine.verificationStream(id,frame,error);}
        catch(cause){
          const status=(cause as {status?:number}).status,key=id+':'+verificationId;
          // Only recreate a lost browser page. An existing page may be finishing
          // a redirect; reopening the search here would discard its verification.
          if(status!==410||this.restoredVerifications.has(key)||!engine.verificationRestart)throw cause;
          const round=this.get(id).searches?.at(-1);if(!round)throw cause;
          assertCurrent();this.restoredVerifications.add(key);
          await engine.verificationRestart(id,searchUrl('google',round.query));
          assertCurrent();port=await engine.verificationStream(id,frame,error);
          this.options.store.update(id,{error:null,progress:'等待你完成 Google 验证'});this.changed();
        }
        assertCurrent();
      });
    }catch(cause){await owner.close();await port?.close();throw cause;}
    return {close:owner.close,refresh:async()=>{assertCurrent();await port!.refresh();},input:async(value:BrowserVerificationInput)=>{
      assertCurrent();const body=browserVerificationInputSchema.parse(value);
      if(body.verificationId!==verificationId)fail('验证会话已变化。');
      await this.verificationOperation(id,verificationId,async()=>{
        assertCurrent();
        const signature='verification-live-input:'+createHash('sha256').update(JSON.stringify([body.verificationId,body.frameId,body.action])).digest('hex');
        if(this.options.store.receipt(body.requestId,id,signature))return;
        this.options.store.reserve(body.requestId,id,signature);this.options.store.touch(id);
        if(body.action.kind==='text'){const hidden=this.secrets.get(id)??new Set<string>();hidden.add(body.action.text);this.secrets.set(id,hidden);}
        try{await port!.input(body);}catch(cause){fail('操作结果未确认，请查看更新后的画面；不会自动重发。',(cause as {status?:number}).status??502);}
      });
    }};
  }
  async verificationFrame(
    id: string,
    verificationId: string,
  ): Promise<BrowserVerificationFrame> {
    z.string().uuid().parse(verificationId);
    return this.verificationOperation(id, verificationId, async () => {
      if (!this.options.engine.verificationFrame)
        fail("当前浏览器不支持验证接管。", 503);
      const frame = await this.options.engine.verificationFrame(id);
      return { ...frame, verificationId };
    });
  }
  async verificationInput(
    id: string,
    value: BrowserVerificationInput,
  ): Promise<BrowserVerificationFrame> {
    const body = browserVerificationInputSchema.parse(value);
    const signature =
      "verification-input:" +
      createHash("sha256")
        .update(
          JSON.stringify([body.verificationId, body.frameId, body.action]),
        )
        .digest("hex");
    return this.verificationOperation(id, body.verificationId, async () => {
      if (
        !this.options.engine.verificationInput ||
        !this.options.engine.verificationFrame
      )
        fail("当前浏览器不支持验证接管。", 503);
      if (this.options.store.receipt(body.requestId, id, signature))
        return {
          ...(await this.options.engine.verificationFrame(id)),
          verificationId: body.verificationId,
        };
      this.options.store.reserve(body.requestId, id, signature);
      this.options.store.touch(id);
      if (body.action.kind === "text") {
        const hidden = this.secrets.get(id) ?? new Set<string>();
        hidden.add(body.action.text);
        this.secrets.set(id, hidden);
      }
      try {
        return {
          ...(await this.options.engine.verificationInput(id, {
            frameId: body.frameId,
            action: body.action,
          })),
          verificationId: body.verificationId,
        };
      } catch (error) {
        const status = (error as { status?: number }).status ?? 502;
        fail(
          this.scrub(
            id,
            error instanceof Error
              ? error.message
              : "验证操作结果尚未确认，请刷新画面核对。",
          ),
          status,
        );
      }
    });
  }
  async restartVerification(id:string,value:{requestId:string;verificationId:string}):Promise<BrowserVerificationFrame>{
    const body=browserVerificationRestartSchema.parse(value);
    return this.verificationOperation(id,body.verificationId,async()=>{
      const engine=this.options.engine;
      if(!engine.verificationRestart||!engine.verificationFrame)fail('当前浏览器不支持重新加载验证页。',503);
      const round=this.get(id).searches?.at(-1);
      if(!round)fail('原搜索记录已失效，请重新发起任务。');
      const signature=JSON.stringify(['verification-restart',body.verificationId]);
      if(this.options.store.receipt(body.requestId,id,signature))return {...await engine.verificationFrame(id),verificationId:body.verificationId};
      this.options.store.reserve(body.requestId,id,signature);
      this.options.store.touch(id);
      const frame=await engine.verificationRestart(id,searchUrl('google',round.query));
      this.pendingVerification(id,body.verificationId);
      this.options.store.update(id,{error:null,progress:'等待你完成 Google 验证'});this.changed();
      return {...frame,verificationId:body.verificationId};
    });
  }
  /** Check actual results, not a timer or the user's click. Challenge contents never reach the driver. */
  async verificationCompleted(id:string,verificationId:string):Promise<BrowserJob|undefined>{
    const verified=await this.verificationOperation(id,verificationId,async()=>{
      const snapshot=await this.readVerificationResults(id);
      return !!snapshot&&!googleChallenge(snapshot)&&searchResults('google',snapshot).length>0;
    });
    if(!verified)return;
    return this.continueVerification(id,{requestId:randomUUID(),verificationId,action:'continue'},false);
  }
  continueVerification(
    id: string,
    value: BrowserVerificationContinue,
    explicit=true,
  ): BrowserJob {
    const body = browserVerificationContinueSchema.parse(value);
    const signature = JSON.stringify([
      "verification-continue",
      body.verificationId,
      body.action,
    ]);
    if (this.options.store.receipt(body.requestId, id, signature))
      return this.get(id);
    this.pendingVerification(id, body.verificationId);
    if (this.verificationBusy.has(id)) fail("验证操作尚未结束，请稍后继续。");
    this.options.store.reserve(body.requestId, id, signature);
    if(explicit)this.options.store.touch(id);
    void this.liveVerifications.get(id)?.close();
    const job = this.options.store.update(id, {
      status: "queued",
      error: null,
      progress: "正在核对验证结果",
    });
    this.enqueue({ id, verification: body });
    return job;
  }
  refresh(id: string, requestId: string, expectedTurnId?:string): BrowserJob {
    this.options.modelService?.assertManagedBinding('browser',id);
    z.string().uuid().parse(requestId);
    const job = this.get(id);
    if (this.options.store.receipt(requestId, id, "refresh")) return job;
    if(expectedTurnId && expectedTurnId!==job.currentTurnId)fail("会话已更新，请核对最新回合。");
    if (this.closed || this.activeId===id || this.stopping.has(id) || ["queued", "running"].includes(job.status))
      fail("任务正在执行，请等待。");
    if (job.verification) fail("请先完成验证，或选择跳过 Google。");
    if (!job.sources.length) fail("尚未读取网页，请新建任务。");
    this.options.store.reserve(requestId, id, "refresh");
    this.options.store.appendUser(id,"更新网页信息",requestId);
    const next = this.options.store.update(id, {
      status: "queued",
      error: null,
      progress: "正在重新读取网页",
    });
    this.enqueue({ id, refresh: true });
    return next;
  }
  async stop(id: string, expectedTurnId?:string): Promise<BrowserJob> {
    const current=this.get(id);
    if(expectedTurnId && expectedTurnId!==current.currentTurnId)fail("会话已更新，请核对最新回合。");
    if(this.stopping.has(id))fail("正在停止当前回合。");
    this.stopping.add(id);
    try{
      this.options.store.touch(id);
      this.pages.delete(id);
      this.queue=this.queue.filter(work=>work.id!==id);
      this.options.store.update(id,{status:'cancelled',verification:undefined,progress:'已停止',error:null});
      this.options.store.finishTurn(id,'已停止本轮研究，你可以补充要求后继续。');
      await this.liveVerifications.get(id)?.close();
      if(this.activeId===id)await this.closeDriver().catch(()=>{});
      await this.options.engine.closePage(id).catch(()=>{});
      this.changed();return this.get(id);
    }finally{this.stopping.delete(id);}
  }
  file(id: string, fileId: string): BrowserFile {
    return (
      this.record(id).files.find((f) => f.id === fileId) ??
      fail("文件不存在或不属于此任务。", 404)
    );
  }
  async idle() {
    while (this.worker) await this.worker;
  }
  async close() {
    this.closed = true;
    clearInterval(this.retentionTimer);
    await Promise.all([...this.liveVerifications.values()].map(live=>live.close()));
    this.queue = [];
    for (const job of this.options.store.list()){
      if(job.status==='waiting'&&job.verification){
        this.options.store.update(job.id,{error:'服务已关闭，重新连接后可重新加载验证页。操作未自动重放。'});
      }else if (["queued", "running"].includes(job.status) || job.verification)
        this.options.store.update(job.id, {
          status: "failed",
          verification: undefined,
          error: "服务已关闭，操作未自动重放。",
          progress: "需要核对",
        });
    }
    await this.closeDriver().catch(() => {});
    await this.options.engine.close();
    await this.idle();
    await this.cleanup;
    this.secrets.clear();
    this.pages.clear();
  }
  private live(id: string) {
    return !this.closed && this.get(id).status === "running";
  }
  private kick() {
    if (this.worker || this.closed) return;
    this.worker = Promise.resolve()
      .then(async () => {
        while (this.queue.length && !this.closed) {
          const work = this.queue.shift()!;
          if (this.get(work.id).status !== "queued") continue;
          this.activeId = work.id;
          await this.run(work);
          this.activeId = null;
        }
      })
      .finally(() => {
        this.worker = null;
        if (this.queue.length && !this.closed) this.kick();
      });
  }
  private scrub(id: string, text: string) {
    for (const secret of this.secrets.get(id) ?? [])
      if (secret) {
        for (const value of new Set([
          secret,
          encodeURIComponent(secret),
          encodeURIComponent(secret).replace(/%20/g, "+"),
        ]))
          text = text.split(value).join("[已隐藏]");
      }
    return text;
  }
  private observe(id: string, snapshot: BrowserSnapshot) {
    if (googleChallenge(snapshot)) fail("Google 验证页面只能由你操作，不能作为模型参考。", 409);
    const safe: BrowserSnapshot = {
      ...snapshot,
      title: this.scrub(id, snapshot.title),
      text: this.scrub(id, snapshot.text),
      url: this.scrub(id, snapshot.url),
      elements: snapshot.elements.map((e) => ({
        ...e,
        label: this.scrub(id, e.label),
        ...(e.href ? { href: this.scrub(id, e.href) } : {}),
        ...(e.options
          ? {
              options: e.options.map((o) => ({
                ...o,
                label: this.scrub(id, o.label),
              })),
            }
          : {}),
      })),
    };
    const record = this.record(id);
    record.observations = [...record.observations.slice(-39), safe];
    const source={id:safe.id,url:safe.url,title:safe.title,observedAt:safe.observedAt};
    const existing=record.job.sources.findIndex(item=>item.url===safe.url);
    if(existing>=0)record.job.sources[existing]=source;
    else record.job.sources.push(source);
    this.options.store.save(record);
    this.changed();
  }
  private cite(id: string, text: string): string {
    const record = this.record(id);
    for (const page of [...record.job.sources, ...record.observations,...(record.job.messages??[]).flatMap(message=>message.sources??[])]) {
      const index = record.job.sources.findIndex(
        (source) => source.url === page.url,
      );
      if (index >= 0) text = text.split(`[${page.id}]`).join(`[${index + 1}]`);
    }
    // Some model responses use a positional snapshot label instead of its ID.
    // Only resolve labels within the exact bounded observation window it saw.
    record.observations.slice(-4).forEach((page, offset) => {
      const index = record.job.sources.findIndex(
        (source) => source.url === page.url,
      );
      if (index >= 0)
        text = text.split(`[snapshot-${offset + 1}]`).join(`[${index + 1}]`);
    });
    return text;
  }
  private async preparePage(id: string) {
    this.pages.delete(id);
    while (this.pages.size >= 10) {
      const oldest = this.pages.values().next().value!;
      if (this.options.store.get(oldest)?.verification)
        this.options.store.update(oldest, {
          verification: undefined,
          status: "failed",
          error: "验证页面因任务过多已关闭，请重新发起搜索。",
          progress: "需要重新搜索",
        });
      await this.options.engine.closePage(oldest);
      this.pages.delete(oldest);
    }
    this.pages.add(id);
  }
  private cards(id: string, drafts: BrowserCardDraft[]): BrowserCard[] {
    const page = this.record(id).observations.at(-1);
    return drafts.map((draft) => {
      const text = (value: string) => this.cite(id, value);
      const base = { id: randomUUID(), title: text(draft.title) };
      if (draft.kind === "facts")
        return { ...draft, ...base, items: draft.items.map(text) };
      if (draft.kind === "table")
        return {
          ...draft,
          ...base,
          columns: draft.columns.map(text),
          rows: draft.rows.map((row) => row.map(text)),
        };
      if (draft.kind === "choice")
        return {
          ...draft,
          ...base,
          options: draft.options.map((option) => ({
            ...option,
            id: randomUUID(),
            label: text(option.label),
          })),
        };
      if (!page) fail("尚未读取网页，无法生成网页操作。");
      const element = (id: string) =>
        page!.elements.find((e) => e.id === id) ??
        fail("网页中的操作目标尚未确认，请更新网页。");
      if (draft.kind === "form") {
        const fields = draft.fieldIds.map(element);
        if (
          fields.some((f) => !["input", "select"].includes(f.kind)) ||
          new Set(draft.fieldIds).size !== draft.fieldIds.length
        )
          fail("网页表单字段尚未确认。");
        const submit = draft.submitId ? element(draft.submitId) : null;
        if (submit && submit.kind !== "button") fail("网页提交按钮尚未确认。");
        return {
          ...base,
          kind: "form",
          description: text(draft.description),
          snapshotId: page!.id,
          fields,
          ...(submit ? { submitId: submit.id, submitLabel: submit.label } : {}),
        };
      }
      if (draft.kind === "links")
        return {
          ...base,
          kind: "links",
          items: draft.elementIds.map((id) => {
            const e = element(id);
            if (e.kind !== "link" || !e.href || !/^https?:\/\//.test(e.href))
              fail("网页来源链接尚未确认。");
            return { label: e.label, url: e.href! };
          }),
        };
      const e = element(draft.elementId);
      if (e.kind !== "link" || !e.href) fail("下载链接尚未确认。");
      return {
        ...base,
        kind: "download",
        snapshotId: page!.id,
        elementId: e.id,
        label: e.label,
      };
    });
  }
  private waitVerification(
    id: string,
    round: BrowserSearchRound,
    history: BrowserSearchRound[],
  ) {
    const verification = this.get(id).verification ?? {
      id: randomUUID(),
      provider: "google" as const,
      origin: "https://www.google.com",
    };
    round.attempts = [
      {
        provider: "google",
        status: "verification",
        message: "需要你完成 Google 验证，完成后可继续搜索。",
      },
    ];
    this.options.store.update(id, {
      status: "waiting",
      progress: "等待你完成 Google 验证",
      verification,
      view: null,
      searches: [...history, round],
    });
    this.changed();
  }
  private holdGoogleChallenge(id:string,snapshot:BrowserSnapshot,requestedUrl?:string):boolean {
    if(!googleChallenge(snapshot))return false;
    if(!this.options.engine.verificationFrame||!this.options.engine.verificationInput)fail('Google 需要人工验证，当前浏览器不支持接管。',503);
    let query=this.get(id).request.slice(0,2000);
    if(requestedUrl){try{const url=new URL(requestedUrl);if(googleSearchOrigin(url))query=url.searchParams.get('q')?.slice(0,2000)||query;}catch{}}
    this.waitVerification(id,{query:this.scrub(id,query),createdAt:new Date().toISOString(),attempts:[],results:[]},this.get(id).searches?.slice(-3)??[]);
    return true;
  }
  private async search(
    id: string,
    query: string,
    resume?: { snapshot?: BrowserSnapshot; skip?: boolean },
  ) {
    const old = this.get(id).searches ?? [];
    const round: BrowserSearchRound = resume
      ? structuredClone(old.at(-1)!)
      : {
          query: this.scrub(id, query),
          createdAt: new Date().toISOString(),
          attempts: [],
          results: [],
        };
    round.attempts = [];
    round.results = [];
    const groups: BrowserSearchRound["results"][] = [];
    const history = resume ? old.slice(0, -1) : old.slice(-3);
    for (const provider of searchProviders) {
      if (!this.live(id)) return;
      const name = searchProviderNames[provider];
      this.options.store.update(id, {
        progress: `正在搜索 ${name}`,
        searches: [...history, round],
      });
      this.changed();
      if (provider === "google" && resume?.skip) {
        round.attempts.push({
          provider,
          status: "unavailable",
          message: "你已跳过 Google 验证，本次继续使用 Bing。",
        });
        continue;
      }
      try {
        const snapshot =
          provider === "google" && resume?.snapshot
            ? resume.snapshot
            : await this.options.engine.navigate(
                id,
                searchUrl(provider, query),
              );
        if (!this.live(id)) return;
        if (
          provider === "google" &&
          googleChallenge(snapshot) &&
          this.options.engine.verificationFrame &&
          this.options.engine.verificationInput
        ) {
          this.waitVerification(id, round, history);
          return;
        }
        const results = searchResults(provider, snapshot).map((result) => ({
          ...result,
          title: this.scrub(id, result.title),
          url: this.scrub(id, result.url),
        }));
        if (!results.length)
          throw Error("未获得可读取的搜索结果，可能需要验证或调整关键词。");
        groups.push(results);
        round.results = mergeSearchResults(groups);
        round.attempts.push({
          provider,
          status: "read",
          message: `读取 ${results.length} 条结果`,
          sourceId: snapshot.id,
        });
        this.observe(id, {
          ...snapshot,
          title: `${name} 搜索：${query}`,
          elements: [],
        });
      } catch (error) {
        if (!this.live(id)) return;
        round.attempts.push({
          provider,
          status: "unavailable",
          message: this.scrub(
            id,
            error instanceof Error ? error.message : "搜索暂不可用。",
          ).slice(0, 300),
        });
      }
      if (!this.live(id)) return;
      this.options.store.update(id, { searches: [...history, round] });
      this.changed();
    }
    if (!round.results.length)
      fail(
        "Google 和 Bing 当前均未取得可用结果，请稍后重试或直接提供网址。",
        502,
      );
  }
  private readVerificationResults(id:string){
    const engine=this.options.engine;
    return engine.readSearch?engine.readSearch(id):engine.read(id);
  }
  private async resumeVerification(
    id: string,
    body: BrowserVerificationContinue,
  ) {
    const job = this.get(id),
      round = job.searches?.at(-1);
    if (job.verification?.id !== body.verificationId || !round)
      fail("验证记录已变化，请重新发起搜索。");
    let snapshot: BrowserSnapshot | undefined;
    if (body.action === "continue") {
      snapshot = await this.readVerificationResults(id)??undefined;
      if (!this.live(id)) return;
      if (
        !snapshot || googleChallenge(snapshot) ||
        searchResults("google", snapshot).length === 0
      ) {
        this.options.store.update(id, {
          status: "waiting",
          error: "尚未读取到 Google 搜索结果，请继续完成验证或跳过 Google。",
          progress: "等待你完成 Google 验证",
        });
        return;
      }
    }
    if (!this.live(id)) return;
    this.options.store.update(id, { verification: undefined, error: null });
    await this.search(id, round.query, {
      snapshot,
      skip: body.action === "skip",
    });
  }
  private async run(work: Work) {
    const { id } = work;
    let inference:import('../model-service.js').ManagedModelTurn|undefined;
    this.options.store.update(id, {
      status: "running",
      progress: "正在理解网页任务",
      error: null,
    });
    this.changed();
    try {
      this.options.modelService?.assertManagedBinding('browser',id);
      await this.preparePage(id);
      if (!this.live(id)) return;
      if (work.verification) {
        await this.resumeVerification(id, work.verification);
        if (!this.live(id)) return;
      }
      if (work.action) {
        const hidden = this.secrets.get(id) ?? new Set<string>();
        for (const value of work.hiddenValues ?? [])
          if (value) hidden.add(value);
        this.secrets.set(id, hidden);
        this.options.store.update(id, { progress: "正在提交你确认的网页操作" });
        this.changed();
        const snapshot = await this.options.engine.act(id, {
          ...work.action,
          fields: { ...work.action.fields },
        });
        work.action.fields = {};
        if (!this.live(id)) return;
        if (this.holdGoogleChallenge(id,snapshot)) return;
        this.observe(id, snapshot);
        const r = this.record(id);
        r.history.push({
          role: "user",
          text: "用户已通过当前表单卡片提交。请核对页面实际结果，不能假定提交成功。",
        });
        this.options.store.save(r);
      }
      if (work.download) {
        const file = await this.options.engine.download(
          id,
          work.download.snapshotId,
          work.download.elementId,
        );
        if (!this.live(id)) return;
        const record = this.record(id);
        record.files.push(file);
        record.job.artifacts.push({
          id: file.id,
          name: file.name,
          size: file.size,
          url: `/api/browser/jobs/${id}/downloads/${file.id}`,
        });
        record.job.status = "waiting";
        record.job.progress = "文件已保存，可下载";
        if (record.job.view)
          record.job.view.cards = record.job.view.cards.map((c) => ({
            ...c,
            id: randomUUID(),
          }));
        this.options.store.save(record);
        this.options.store.finishTurn(id,"文件已保存，可下载。");
        return;
      }
      if (work.refresh) {
        let snapshot: BrowserSnapshot;
        try {
          snapshot = await this.options.engine.read(id);
        } catch {
          snapshot = await this.options.engine.navigate(
            id,
            this.record(id).observations.at(-1)?.url ?? this.get(id).sources.at(-1)!.url,
          );
        }
        if (!this.live(id)) return;
        if (this.holdGoogleChallenge(id,snapshot,this.record(id).observations.at(-1)?.url)) return;
        this.observe(id, snapshot);
      }
      if (work.prompt) {
        const r = this.record(id);
        r.history = [
          ...r.history.slice(-10),
          { role: "user", text: work.prompt },
        ];
        this.options.store.save(r);
      }
      this.options.modelService?.assertManagedBinding('browser',id);
      inference=await this.options.modelService?.beginManagedTurn('browser',id,this.get(id).model,randomUUID());
      if(!this.live(id))return;
      this.driver = await this.options.driverFactory({
        connection:inference?.connection,
        projectRoot: this.options.projectRoot,
        dataDir: this.options.dataDir,
        model: this.get(id).model,
        sessionId: id,
      });
      const attempted=new Map<string,number>();
      for (let step = 0; step < 10 && this.live(id); step++) {
        const record = this.record(id);
        this.options.store.update(id, {
          step: record.job.step + 1,
          progress: record.observations.length
            ? "正在阅读并生成交互"
            : "正在查找网页",
        });
        this.changed();
        const decision = await this.driver.decide({
          request: record.job.messages?.findLast(m=>m.role==='user')?.text ?? record.job.request,
          conversationRequest: record.job.request,
          history: record.job.messages?browserHistory(record.job):record.history,
          activity: record.job.activity,
          plan: record.job.plan,
          observations: record.observations,
          searches: record.job.searches,
          step,
        });
        await inference?.assertActive();
        if (!this.live(id)) return;
        if(decision.kind==='plan'){
          if((this.get(id).activity??[]).filter(a=>a.kind==='plan').length>=2){this.activity(id,'error','已更新两次计划，请直接执行检索或回答。');continue;}
          this.options.store.update(id,{plan:decision.steps});this.activity(id,'plan',decision.steps.join(' → '));continue;
        }
        const latest = this.record(id).observations.at(-1);
        if (decision.kind === "present") {
          if (
            !latest &&
            ((!decision.cards.length && decision.intent!=="clarify") ||
              decision.cards.some((c) => c.kind !== "choice"))
          )
            fail(record.job.activity?.findLast(a=>a.kind==='error')?.text ?? "尚未取得网页内容，不能将推测当作网页结果。");
          const view: BrowserView = {
            title: this.cite(id, decision.title),
            summary: this.cite(id, decision.summary),
            cards: this.cards(id, decision.cards),
          };
          const r = this.record(id);
          r.job.view = view;
          r.job.status = view.cards.some((c) =>
            ["choice", "form", "download"].includes(c.kind),
          )
            ? "waiting"
            : "completed";
          r.job.progress =
            r.job.status === "waiting" ? "等待你的选择" : "已整理";
          r.history = [
            ...r.history.slice(-10),
            { role: "assistant", text: decision.summary.slice(0, 4000) },
          ];
          this.options.store.save(r);
          this.options.store.finishTurn(id);
          return;
        }
        if (decision.kind === "search") {
          const key='search:'+decision.query.trim().toLowerCase();const count=(attempted.get(key)??0)+1;attempted.set(key,count);
          if(count>2){this.activity(id,'error','这个关键词已搜索过两次，请换关键词、读取来源或汇总已有证据。');continue;}
          this.activity(id,'search','搜索：'+decision.query);
          try{await this.search(id, decision.query);}catch(error){if(!this.live(id))return;this.activity(id,'error',error instanceof Error?error.message:'搜索失败，请调整关键词或来源。');}
          continue;
        }
        let url: string;
        if (decision.kind === "navigate") url = decision.url;
        else {
          const link = latest?.elements.find(
            (e) => e.id === decision.elementId && e.kind === "link",
          );
          if (!link?.href) fail("只能跟随当前网页中实际读取到的链接。");
          url = link.href;
        }
        this.options.store.update(id, {
          progress: "正在打开并读取网页",
        });
        this.changed();
        const key='read:'+url;const count=(attempted.get(key)??0)+1;attempted.set(key,count);
        if(count>2){this.activity(id,'error','这个网页已读取两次，请尝试其它来源或汇总已有证据。');continue;}
        this.activity(id,'read','读取：'+url);
        try{
          const snapshot = await this.options.engine.navigate(id, url);
          if (!this.live(id)) return;
          if (this.holdGoogleChallenge(id,snapshot,url)) return;
          this.observe(id, snapshot);
        }catch(error){if(!this.live(id))return;this.activity(id,'error',error instanceof Error?error.message:'页面读取失败，请尝试其它来源。');}
      }
      if (this.live(id)) fail("本轮已读取多次网页，请缩小问题范围后继续。");
    } catch (error) {
      if (this.live(id)) {
        // Browser/driver errors can echo input values or remote response text.
        const message = work.action
          ? "网页操作结果尚未确认，请更新网页信息后核对；系统不会重发提交。"
          : this.scrub(
              id,
              error instanceof Error ? error.message : "网页任务未完成。",
            ).slice(0, 800);
        this.options.store.update(id, {
          status: this.get(id).verification ? "waiting" : "failed",
          error: message,
          progress: this.get(id).verification ? "等待你完成 Google 验证" : "需要处理",
        });
      }
    } finally {
      if (work.action) work.action.fields = {};
      work.hiddenValues = [];
      const final=this.options.store.get(id);
      if(final && ["completed","failed","cancelled"].includes(final.status))this.options.store.finishTurn(id,final.error??undefined);
      let outcome:'completed'|'unknown'='completed';
      await this.closeDriver().catch(() => {outcome='unknown';});
      this.driver = null;
      try{await inference?.finish(outcome);}catch{this.options.store.update(id,{status:'failed',error:'原推理回执尚未确认，任务不会自动重发。'});}
      this.changed();
    }
  }
}
