import {randomUUID} from 'node:crypto';
import WebSocket from 'ws';
import {type CodexUnixTransport, nativeRpcFrameBytes} from './codex-unix-transport.js';
import type {CodexBridgeStatus} from '../shared/codex-sync.js';

export type {CodexBridgeStatus} from '../shared/codex-sync.js';
export interface CodexNotification { method: string; params?: unknown }
export interface CodexRequestOptions { beforeSend?:()=>void; requireManagedRoute?:true; inferenceSource?:'owner-brain'|'group-pool'; deviceSelection?:true; collaborationSession?:true; ordinaryWorkspaceSession?:true }
export type CodexInferenceRouter=<T>(method:string,params:unknown,options:CodexRequestOptions|undefined,send:(params:unknown,nativeBaseUrl?:string)=>Promise<T>)=>Promise<T>;
export interface CodexServerRequest {
  id: string;
  method: string;
  params: Record<string, unknown>;
  responding: boolean;
}
/** A successful write releases UW. Codex resolves the live request separately. */
export async function writePromptResponse(write: (done: (error?: Error | null) => void) => void): Promise<'pending'> {
  try {
    await new Promise<void>((resolve, reject) => write(error => error ? reject(error) : resolve()));
    return 'pending';
  } catch {
    throw new SentRequestError('发送选择时连接中断，请查看原会话。', 'unknown');
  }
}

type BridgeTransport = WebSocket | CodexUnixTransport;
interface LiveServerRequest extends CodexServerRequest { wireId: string | number; socket: BridgeTransport }
export class SentRequestError extends Error {
  constructor(message: string, public readonly delivery: 'not-sent' | 'unknown', public readonly reason?:'native-permissions-required') { super(message); this.name = 'SentRequestError'; }
}
export class CodexRpcError extends Error {
  constructor(public readonly code: number, message: string) { super(message); this.name = 'CodexRpcError'; }
}
/** Only a rejected resume proves that no input was submitted. Never turn a
 * queue failure or a transport timeout into a safe-to-retry receipt. */
export function explainResumeConflict(error:Error,method:string,params:unknown,platform:NodeJS.Platform):Error {
  if(method!=='thread/resume'||!(error instanceof CodexRpcError)||error.code!==-32600)return error;
  const id=object(params).threadId;
  if(typeof id!=='string'||!id||error.message!==`thread ${id} already has an active writer`)return error;
  const next=platform==='linux'?'请在就绪中心的「连接 Codex」中打开 ChatGPT，或使用“云舱 · 共享 Codex”。'
    :platform==='darwin'?'请从云舱的“打开 Codex”重新连接。':'请回到云舱重试连接。';
  return new SentRequestError('此会话由另一个 Codex 进程占用。请在任务结束后正常退出占用它的程序。'+next,'not-sent');
}
const allowedMethods = new Set([
  'model/list', 'permissionProfile/list', 'thread/settings/update', 'account/read', 'account/rateLimits/read', 'account/rateLimitResetCredit/consume',
  'project/list', 'project/read', 'project/create', 'thread/start', 'thread/fork', 'thread/name/set', 'thread/delete',
  'thread/read', 'thread/items/list', 'thread/turns/list', 'thread/loaded/list', 'thread/list',
  'thread/realtime/start', 'thread/realtime/stop',
  'thread/resume', 'thread/queue/list', 'thread/queue/add', 'thread/queue/start', 'turn/interrupt', 'turn/start',
  'thread/queue/delete', 'thread/queue/update', 'turn/steer',
]);
const queueReadMethods=['thread/read','thread/turns/list','thread/queue/list','thread/loaded/list'] as const;
type CodexQueueReadMethod=(typeof queueReadMethods)[number];
export type CodexQueueRead=<T>(method:CodexQueueReadMethod,params:unknown)=>Promise<T>;

export async function withQueueReadScope<T>(work:(read:CodexQueueRead)=>Promise<T>,current:()=>boolean,request:(method:CodexQueueReadMethod,params:unknown)=>Promise<unknown>):Promise<T>{
 let active=true;
 try{
  const snapshot = await work(async<R>(method:CodexQueueReadMethod,params:unknown)=>{
   if(!active||!current()||!queueReadMethods.includes(method))throw new SentRequestError('队列读取连接已变化或不支持此操作。','not-sent');
   const result=await request(method,params) as R;
   if(!current())throw new SentRequestError('队列读取连接已变化。','not-sent');
   return result;
  });
  if(!current())throw new SentRequestError('队列读取连接已变化。','not-sent');
  return snapshot;
 }finally{active=false;}
}

export function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
/** Originator is fixed at thread creation. Retain only its ownership flag for this live connection. */
export class SharedThreadOrigins {
  private readonly taskOwned = new Map<string, boolean>();

  clear() { this.taskOwned.clear(); }

  observe(method: string, params: unknown, result: unknown) {
    if (method === 'thread/list') {
      const rows = object(result).data;
      if (Array.isArray(rows)) for (const row of rows) this.remember(object(row));
    } else if (method === 'thread/read') {
      const thread = object(object(result).thread);
      if (thread.id === object(params).threadId) this.remember(thread);
    }
  }

  private remember(thread: Record<string, unknown>) {
    const {id, originator} = thread;
    // A partial list/read from an older host says nothing about ownership.
    if (typeof id !== 'string' || !id || id.length > 200 || typeof originator !== 'string' || !originator.trim()) return;
    const owned = this.taskOwned.get(id) === true || originator === 'mac_butler_orchestration';
    this.taskOwned.delete(id);
    if (this.taskOwned.size >= 1024) this.taskOwned.delete(this.taskOwned.keys().next().value!);
    this.taskOwned.set(id, owned);
  }

  async assertResumeAllowed(threadId: unknown, read: (id: string) => Promise<unknown>): Promise<void> {
    if (typeof threadId !== 'string' || !threadId) throw new SentRequestError('缺少原会话标识。', 'not-sent');
    let owned = this.taskOwned.get(threadId);
    if (owned === undefined) {
      let metadata: unknown;
      try { metadata = await read(threadId); }
      catch { throw new SentRequestError('未能读取原会话信息，请刷新后重试。', 'not-sent'); }
      const thread = object(object(metadata).thread);
      if (thread.id !== threadId) throw new SentRequestError('原会话标识未能核对。', 'not-sent');
      // Older hosts omit originator even from full metadata. Preserve a fresh
      // successful read of the exact ID without caching that absence.
      owned = this.taskOwned.get(threadId) === true || thread.originator === 'mac_butler_orchestration';
    }
    if (owned) throw new SentRequestError('该会话由多 Agent 任务管理，请在任务中继续或恢复。', 'not-sent');
  }
}
interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface BridgeOptions {
  requestTimeoutMs?: number;
  onNotification?: (notification: CodexNotification) => void;
}

/** One protocol implementation. OS adapters own only their connection and capabilities. */
export abstract class CodexBridgeCore {
  protected readonly timeout: number;
  protected socket: BridgeTransport | null = null;
  protected stopped = false;
  private readonly onNotification?: (notification: CodexNotification) => void;
  private readonly threadOrigins = new SharedThreadOrigins();
  private inferenceGuard:()=>Promise<void>=async()=>{};
  configureInferenceGuard(guard:()=>Promise<void>){this.inferenceGuard=guard;}
  protected inferenceRouter?:CodexInferenceRouter;
  private pending = new Map<string, Pending>();
  private sequence = 0;
  private checking: Promise<CodexBridgeStatus> | null = null;
  private readonly serverRequests = new Map<string, LiveServerRequest>();
  private readonly notificationListeners = new Set<(event: CodexNotification) => void>();
  private readonly subscriptions = new Map<string, Promise<void>>();
  private readonly responseWaiters = new Map<string, { resolve: (state: 'resolved' | 'pending') => void; reject: (error: Error) => void }>();

  protected constructor(protected readonly platform: 'darwin' | 'linux' | 'win32', options: BridgeOptions) {
    this.timeout = options.requestTimeoutMs ?? 15000;
    this.onNotification = options.onNotification;
  }

  protected abstract verifyConnection(): Promise<CodexBridgeStatus>;
  protected abstract resetTransport(): void;
  coordinatedRouting(): boolean { return false; }

  async status(): Promise<CodexBridgeStatus> {
    if (this.stopped) return {state:'unavailable', canSend:false, reason:'会话连接已关闭。'};
    if (this.checking) return this.checking;
    const check = this.verifyConnection();
    this.checking = check;
    try { return await check; } finally { if (this.checking === check) this.checking = null; }
  }

  protected get websocketOptions(): WebSocket.ClientOptions {
    return {handshakeTimeout: this.timeout, maxPayload: nativeRpcFrameBytes, perMessageDeflate: false};
  }

  protected async initializeTransport(socket: BridgeTransport, verify: (info: Record<string, unknown>) => Promise<void> | void) {
    this.socket = socket;
    const lost = () => { if (this.socket === socket) this.disconnect(); };
    socket.on('message', (bytes: Buffer, binary?: boolean) => {
      if (binary) return lost();
      this.receive(socket, bytes.toString());
    });
    socket.on('close', lost);
    socket.on('error', lost);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(lost, this.timeout);
      socket.once('open', () => { clearTimeout(timer); resolve(); });
      socket.once('close', () => {
        clearTimeout(timer);
        reject(new SentRequestError('共享会话连接已断开。', 'not-sent'));
      });
    });
    const initialized = object(await this.rpc('initialize', {
      clientInfo: {name:'mac_butler', title:'云舱 Cloustra', version:'0.1.0'},
      capabilities: {experimentalApi:true, requestAttestation:false},
    }));
    await verify(initialized);
    if (this.stopped || this.socket !== socket) throw new SentRequestError('会话连接已变化。','not-sent');
    socket.send(JSON.stringify({method:'initialized'}), error => { if (error) lost(); });
  }

  protected async assertInferenceAllowed(){
    try {await this.inferenceGuard();}
    catch(error){
      // Admission runs before the native RPC is written. A local refusal or
      // failed source check cannot be classified as an uncertain submission.
      throw new SentRequestError(error instanceof Error?error.message.slice(0,600):'推理来源尚未确认，未发送。','not-sent');
    }
  }

  async request<T>(method: string, params?: unknown, options?:CodexRequestOptions): Promise<T> {
    if (!this.inferenceRouter && (options?.inferenceSource || options?.requireManagedRoute)) {
      throw new SentRequestError('此原生会话尚未接入主机推理，请使用 Server 模式。', 'not-sent');
    }
    // The desktop bridge may start only the native empty continuation. Normal
    // input still requires the original submission or steer path.
    if(method==='turn/start'){
      const p=object(params);
      if(typeof p.threadId!=='string'||!p.threadId||p.turnTrigger!=='resume_interrupted_task'||
         !Array.isArray(p.input)||p.input.length||Object.keys(p).length!==3)
        throw new SentRequestError('此连接不支持该操作。','not-sent');
      params={threadId:p.threadId,turnTrigger:'resume_interrupted_task',input:[]};
    }
    if (!allowedMethods.has(method)) throw new SentRequestError('此连接不支持该操作。', 'not-sent');
    const status = await this.status();
    if (!status.canSend) throw new SentRequestError(status.reason, 'not-sent');
    return this.requestOnVerifiedConnection<T>(method,params,options);
  }

  private async requestOnVerifiedConnection<T>(method:string,params:unknown,options?:CodexRequestOptions):Promise<T>{
    const socket = this.socket;
    const send=async(value:unknown,nativeBaseUrl?:string)=>{
      if(options?.requireManagedRoute&&!nativeBaseUrl)throw new SentRequestError('原会话的托管推理路由尚未确认。','not-sent');
      if (socket !== this.socket) throw new SentRequestError('原会话连接已变化，未发送。', 'not-sent');
      if (method === 'thread/resume') {
        await this.threadOrigins.assertResumeAllowed(object(value).threadId, id => this.rpc('thread/read', {threadId:id, includeTurns:false}));
        if (socket !== this.socket) throw new SentRequestError('原会话连接已变化，未发送。', 'not-sent');
      }
      options?.beforeSend?.();
      if(socket!==this.socket)throw new SentRequestError('原会话连接已变化，未发送。','not-sent');
      if(nativeBaseUrl){
        if(!this.coordinatedRouting())throw new SentRequestError('原生会话路由组件需随云舱更新后恢复。','not-sent');
        return await this.rpc('cloustra/inference/request',{method,params:value,baseUrl:nativeBaseUrl}) as T;
      }
      return await this.rpc(method,value) as T;
    };
    if(this.inferenceRouter)return this.inferenceRouter(method,params,options,send);
    if(['thread/realtime/start','thread/start','thread/fork','thread/queue/add','thread/queue/start','thread/queue/update','turn/steer','turn/start'].includes(method))await this.assertInferenceAllowed();
    // Synchronous guard after all async identity checks, before dispatch.
    return send(params);
  }

  /** The snapshot's read-only RPCs reuse the verified socket for this call only. */
  async withVerifiedQueueReads<T>(work:(read:CodexQueueRead)=>Promise<T>):Promise<T> {
    const status=await this.status();
    if(!status.canSend)throw new SentRequestError(status.reason,'not-sent');
    const socket = this.socket;
    return withQueueReadScope(work, () => socket === this.socket, (method, params) => this.rpc(method, params));
  }

  onEvent(listener: (event: CodexNotification) => void): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  /** Resume only the requested original thread, with no configuration overrides. */
  async subscribeThread(threadId: string, onFreshResume?:(result:unknown)=>void): Promise<void> {
    const status = await this.status();
    if (!status.canSend) throw new SentRequestError(status.reason, 'not-sent');
    return this.subscribeOnVerifiedConnection(threadId, onFreshResume);
  }

  /** thread/resume acquires a writer even with excludeTurns. Observers may only
   * join an active turn on the same verified server that reported it. */
  async subscribeActiveThread(threadId: string): Promise<boolean> {
    const status = await this.status();
    if (!status.canSend) throw new SentRequestError(status.reason, 'not-sent');
    const socket = this.socket;
    if (!this.subscriptions.has(threadId)) {
      const result = await this.rpc('thread/read', { threadId, includeTurns: false });
      const thread = object(object(result).thread);
      if (socket !== this.socket || thread.id !== threadId) throw new SentRequestError('原会话标识未能核对。', 'not-sent');
      const state = object(thread.status).type;
      if (state === 'idle' || state === 'notLoaded') return false;
      if (state !== 'active') throw new SentRequestError('原会话订阅未确认，请重新连接。', 'not-sent');
    }
    await this.subscribeOnVerifiedConnection(threadId);
    return true;
  }

  private async subscribeOnVerifiedConnection(threadId: string, onFreshResume?:(result:unknown)=>void): Promise<void> {
    const existing = this.subscriptions.get(threadId);
    if (existing) return existing;
    const socket = this.socket;
    const task: Promise<void> = this.requestOnVerifiedConnection('thread/resume', { threadId, excludeTurns: true }, {beforeSend:()=>{
      if(socket!==this.socket)throw new SentRequestError('原会话连接已变化。','not-sent');
    }}).then((result) => {
      if (this.subscriptions.get(threadId) !== task || socket !== this.socket || object(object(result).thread).id !== threadId) throw new SentRequestError('原会话订阅未确认，请重新连接。', 'not-sent');
      onFreshResume?.(result);
      this.notify({method:'butler/threadSnapshot',params:{threadId,status:object(object(result).thread).status}});
    });
    this.subscriptions.set(threadId, task);
    try { await task; } catch (error) { if (this.subscriptions.get(threadId) === task) this.subscriptions.delete(threadId); throw error; }
  }

  /** Opaque handles are valid only on the live connection that received the request. */
  pendingServerRequests(threadId: string): CodexServerRequest[] {
    return [...this.serverRequests.values()].filter((item) => item.params.threadId === threadId)
      .map(({ id, method, params, responding }) => ({ id, method, params: structuredClone(params), responding }));
  }

  async respondToServerRequest(threadId: string, requestId: string, result: unknown, stillAllowed?:()=>boolean): Promise<'resolved' | 'pending'> {
    const status = await this.status();
    if (!status.canSend) throw new SentRequestError(status.reason, 'not-sent');
    if(stillAllowed&&!stillAllowed())throw new SentRequestError('自动同意已暂停或用户正在操作。','not-sent');
    const item = this.serverRequests.get(requestId);
    if (!item || item.params.threadId !== threadId || item.socket !== this.socket) throw new SentRequestError('此选项已失效或已在其他设备处理，请刷新。', 'not-sent');
    if (item.responding) throw new SentRequestError('此选择已提交，正在等待 Codex 确认。', 'not-sent');
    item.responding = true;
    this.notify({ method: 'butler/serverRequestChanged', params: { threadId } });
    const send = (done: (error?: Error | null) => void) => item.socket.send(JSON.stringify({ id: item.wireId, result }), done);
    if (!stillAllowed) return writePromptResponse(send);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (state: 'resolved' | 'pending') => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.responseWaiters.delete(requestId); resolve(state);
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true; clearTimeout(timer); this.responseWaiters.delete(requestId); reject(error);
      };
      const timer = setTimeout(() => finish('pending'), Math.min(this.timeout, 1200));
      this.responseWaiters.set(requestId, { resolve: finish, reject: fail });
      try {
        send(error => {
          if (error) fail(new SentRequestError('选择已发出，但连接中断；请刷新确认，勿重复提交。', 'unknown'));
        });
      } catch { fail(new SentRequestError('选择未能确认，请重新连接后检查。', 'unknown')); }
    });
  }

  close(): void { this.stopped = true; this.disconnect(); }

  protected rpc(method: string, params?: unknown): Promise<unknown> {
    const socket = this.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.reject(new SentRequestError('共享会话连接已断开。', 'not-sent'));
    const id = `butler-${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new SentRequestError('未收到 Codex 的确认；消息是否已送达需要核对。', 'unknown'));
      }, this.timeout);
      this.pending.set(id, { resolve: value => {
        this.threadOrigins.observe(method, params, value);
        resolve(value);
      }, reject:error=>reject(explainResumeConflict(error,method,params,this.platform)), timer });
      try {
        socket.send(JSON.stringify({ id, method, ...(params === undefined ? {} : { params }) }), (error) => {
          if (error) this.rejectPending(id, new SentRequestError('发送连接中断；消息是否已送达需要核对。', 'unknown'));
        });
      } catch { this.rejectPending(id, new SentRequestError('发送连接中断；消息是否已送达需要核对。', 'unknown')); }
    });
  }

  private receive(socket: BridgeTransport, text: string): void {
    if (socket !== this.socket) return;
    let message: Record<string, unknown>;
    try { message = object(JSON.parse(text)); } catch { this.disconnect(); return; }
    if (typeof message.method === 'string') {
      if (message.id !== undefined) {
        // Transport retains live requests; only the scoped controls service may answer.
        const raw = object(message.params);
        const legacy=['execCommandApproval','applyPatchApproval'].includes(message.method);
        const params=legacy&&typeof raw.conversationId==='string'&&!raw.threadId?{...raw,threadId:raw.conversationId}:raw;
        if ((typeof message.id === 'string' || (typeof message.id === 'number' && Number.isSafeInteger(message.id)))
          && typeof params.threadId === 'string' && params.threadId.length <= 200) {
          const existing = [...this.serverRequests.values()].some((entry) => entry.wireId === message.id && entry.socket === socket);
          if (!existing) {
            const id = randomUUID();
            this.serverRequests.set(id, { id, wireId: message.id, socket, method: message.method, params, responding: false });
          }
        }
        this.notify({ method: 'butler/serverRequestPending', params: { method: message.method, threadId: params.threadId, turnId: params.turnId } });
      } else {
        if (message.method === 'thread/closed' || message.method === 'thread/deleted') {
          const threadId=object(message.params).threadId;
          if(typeof threadId==='string')this.subscriptions.delete(threadId);
        }
        if (message.method === 'serverRequest/resolved') {
          const params = object(message.params);
          for (const [id, item] of this.serverRequests) {
            if (item.wireId === params.requestId && item.params.threadId === params.threadId) {
              this.serverRequests.delete(id);
              this.responseWaiters.get(id)?.resolve('resolved');
            }
          }
        }
        this.notify({ method: message.method, params: message.params });
      }
      return;
    }
    const id = String(message.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id); clearTimeout(pending.timer);
    if (message.error !== undefined) {
      const error = object(message.error);
      const errorMessage=typeof error.message==='string'?error.message.slice(0,1000):'Codex 请求失败。';
      pending.reject([-32090,-32091].includes(error.code as number)&&this.coordinatedRouting()?new SentRequestError(errorMessage,error.code===-32090?'not-sent':'unknown',error.code===-32090&&object(error.data).reason==='native-permissions-required'?'native-permissions-required':undefined):new CodexRpcError(typeof error.code==='number'?error.code:-32603,errorMessage));
    } else if ('result' in message) pending.resolve(message.result);
    else pending.reject(new SentRequestError('Codex 返回了无法识别的确认。', 'unknown'));
  }
  private notify(notification: CodexNotification): void {
    for (const listener of [this.onNotification, ...this.notificationListeners]) {
      try { listener?.(notification); } catch { /* Consumer failures cannot disrupt transport. */ }
    }
  }
  private rejectPending(id: string, error: Error): void {
    const pending = this.pending.get(id);
    if (pending) { this.pending.delete(id); clearTimeout(pending.timer); pending.reject(error); }
  }
  protected disconnect(): void {
    const socket = this.socket;
    this.socket = null;
    this.resetTransport();
    this.threadOrigins.clear();
    this.subscriptions.clear();
    const hadRequests = this.serverRequests.size > 0;
    this.serverRequests.clear();
    for (const waiter of this.responseWaiters.values()) waiter.reject(new SentRequestError('共享会话连接已断开，请刷新后确认选择状态。', 'unknown'));
    this.responseWaiters.clear();
    for (const id of this.pending.keys()) this.rejectPending(id, new SentRequestError('共享会话连接已断开；未确认的消息需要核对。', 'unknown'));
    socket?.terminate();
    if (hadRequests) this.notify({ method: 'butler/serverRequestsCleared' });
    if (socket) this.notify({ method: 'butler/connectionClosed' });
  }
}
