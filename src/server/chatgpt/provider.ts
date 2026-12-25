import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {createServer, type Server, type IncomingMessage, type ServerResponse} from 'node:http';
import type {AddressInfo} from 'node:net';
import type {ChatGptConnection} from '../../shared/chatgpt-provider.js';
import {CredentialStore, type CredentialState} from './credentials.js';
import {AUTHORIZE_URL, OpenAiAuth, REQUESTED_SCOPES, RESOURCE, authenticationError, hasPlanPermission, sameSecret} from './auth.js';
import {ChatGptError, asSafeError, cancelled, upstreamError} from './errors.js';
import {readCompletion, type ChatGptCompletion} from './stream.js';
import type {PersonalModelGate} from '../brain-inference/personal-model-gate.js';
import {ChatGptSockets,type SocketFactory} from './websocket.js';
export {ChatGptError} from './errors.js';
export type {ChatGptConnection} from '../../shared/chatgpt-provider.js';

export interface ChatGptCompleteInput {
  input: Array<{role: 'user' | 'assistant'; content: string}>;
  instructions: string;
  signal: AbortSignal;
  onDelta: (text: string) => void;
  /** Host-owned discussion ID. Omit for independent summary requests. */
  conversationKey?:string;
}
interface SignInAttempt {
  server: Server;
  state: string;
  nonce: string;
  verifier: string;
  redirectUri: string;
  clientId: string;
  expectedSubject?: string;
  expiresAt: number;
  epoch: number;
  signInEpoch: number;
  connectionRevision: string;
  signInRevision: string;
  timer?: ReturnType<typeof setTimeout>;
  controller: AbortController;
}
const validModel = (model: unknown): model is string => typeof model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(model);
const validEffort = (effort: unknown): effort is string => typeof effort === 'string' && ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort);
const signInSuperseded = () => new ChatGptError('sign_in_superseded', '连接设置已在另一处更新，本次登录已失效。请返回云舱查看当前连接。');
const random = () => randomBytes(32).toString('base64url');

/** Independent host provider: no native agent identity, history, execution or tool dependencies. */
export class ChatGptProvider {
  private readonly store: CredentialStore;
  private readonly fetcher: typeof fetch;
  private readonly auth: OpenAiAuth;
  private readonly sockets:ChatGptSockets;
  private readonly requests = new Set<AbortController>();
  private pending?: SignInAttempt;
  private epoch = 0;
  private signInEpoch = 0;
  private closed = false;
  private closing?: Promise<void>;
  private signInReason?: string;
  private readonly personalGate?: PersonalModelGate;
  constructor(options: {directory: string; fetch?: typeof fetch;webSocket?:SocketFactory;personalGate?:PersonalModelGate}) {
    this.personalGate=options.personalGate;
    this.store = new CredentialStore(options.directory); this.fetcher = options.fetch ?? globalThis.fetch; this.auth = new OpenAiAuth(this.fetcher);
    this.sockets=new ChatGptSockets(options.webSocket);
  }
  private assertOpen() {if (this.closed) throw new ChatGptError('provider_closed', 'ChatGPT 主机服务已关闭。');}
  private connection(state: CredentialState): ChatGptConnection {
    return {configured: state.authorizationRejected ? false : state.source === 'api-key' ? Boolean(state.apiKey) : state.source === 'chatgpt-plan' ? Boolean(state.registration?.tokens && hasPlanPermission(state.registration.tokens)) : false,
      source: state.source, account: state.source === 'chatgpt-plan' ? state.registration?.email ?? null : null, model: state.model, reasoningEffort: state.reasoningEffort,
      verifiedAt: state.verifiedAt, reason: this.signInReason ?? state.reason, signInPending: Boolean(this.pending), signInExpiresAt: this.pending ? new Date(this.pending.expiresAt).toISOString() : null};
  }
  async status(): Promise<ChatGptConnection> {this.assertOpen(); return this.store.transaction(state => this.connection(state));}
  private stopAttempt() {
    this.signInEpoch++;
    const attempt = this.pending; this.pending = undefined;
    if (attempt) {clearTimeout(attempt.timer); attempt.controller.abort(); attempt.server.close(); attempt.server.closeAllConnections();}
  }
  private stopRequests() {this.epoch++; for (const controller of this.requests) controller.abort(); this.sockets.close();this.stopAttempt();}
  async configureApiKey(input: {apiKey: string; model?: string}): Promise<ChatGptConnection> {
    this.assertOpen();
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (!apiKey || apiKey.length > 4096 || /[^\x21-\x7e]/.test(apiKey) || (input.model !== undefined && !validModel(input.model))) throw new ChatGptError('invalid_settings', '请填写有效的 OpenAI API key 和模型名称。');
    this.stopRequests(); this.signInReason = undefined;
    return this.store.transaction(state => {
      state.connectionRevision = randomUUID(); state.signInRevision = randomUUID();
      state.apiKey = apiKey; state.source = 'api-key'; delete state.authorizationRejected; state.model = input.model ?? state.model; state.verifiedAt = null;
      state.reason = '已保存独立 OpenAI API key；尚未通过一次完整回复验证连接。API 用量按此 key 所属账户计费。';
      return this.connection(state);
    });
  }
  async updateSettings(input: {model: string; reasoningEffort?: string}): Promise<ChatGptConnection> {
    this.assertOpen(); if (!validModel(input.model) || (input.reasoningEffort !== undefined && !validEffort(input.reasoningEffort))) throw new ChatGptError('invalid_settings', '模型名称或推理强度无效。');
    return this.store.transaction(state => {state.model = input.model; state.reasoningEffort = input.reasoningEffort ?? state.reasoningEffort; state.verifiedAt = null; return this.connection(state);});
  }
  async beginSignIn(): Promise<{url: string; expiresAt: string}> {
    this.assertOpen(); this.stopAttempt(); this.signInReason = undefined;
    const signInEpoch = this.signInEpoch;
    const state = await this.store.transaction(state => {state.signInRevision = randomUUID(); return structuredClone(state);});
    if (signInEpoch !== this.signInEpoch || this.closed) throw cancelled();
    const attempt: SignInAttempt = {server: createServer(), state: random(), nonce: random(), verifier: randomBytes(64).toString('base64url'), redirectUri: '', clientId: state.registration?.clientId ?? state.pendingRegistration?.clientId ?? 'dynamic_agent_client', expectedSubject: state.registration?.subject, expiresAt: Date.now() + 10 * 60_000, epoch: this.epoch, signInEpoch, connectionRevision: state.connectionRevision, signInRevision: state.signInRevision, controller: new AbortController()};
    attempt.server.on('request', (request, response) => {void this.callback(attempt, request, response);});
    try {await new Promise<void>((resolve, reject) => {attempt.server.once('error', reject); attempt.server.listen(0, '127.0.0.1', () => {attempt.server.removeListener('error', reject); resolve();});});}
    catch {throw new ChatGptError('loopback_unavailable', '无法启动主机本地登录回调。请在主机上重试，或使用独立 API key。');}
    if (this.closed || attempt.epoch !== this.epoch || attempt.signInEpoch !== this.signInEpoch) {attempt.server.close(); throw cancelled();}
    const port = (attempt.server.address() as AddressInfo).port; attempt.redirectUri = `http://127.0.0.1:${port}/auth/callback`;
    this.pending = attempt;
    attempt.timer = setTimeout(() => {if (this.pending === attempt) {this.stopAttempt(); this.signInReason = 'ChatGPT 登录已过期，请重新发起。';}}, 10 * 60_000); attempt.timer.unref(); attempt.server.unref();
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({client_id: attempt.clientId, ext_agent_host_id: state.hostId, response_type: 'code', redirect_uri: attempt.redirectUri, scope: REQUESTED_SCOPES, resource: RESOURCE, state: attempt.state, nonce: attempt.nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(attempt.verifier).digest('base64url')}).toString();
    if (attempt.clientId === 'dynamic_agent_client') url.searchParams.set('agent_name_hint', '云舱');
    if (state.registration?.tokens && !hasPlanPermission(state.registration.tokens)) url.searchParams.set('prompt', 'consent');
    // Retained ID tokens are deliberately not returned in a browser-visible URL.
    return {url: url.toString(), expiresAt: new Date(attempt.expiresAt).toISOString()};
  }
  private async callback(attempt: SignInAttempt, request: IncomingMessage, response: ServerResponse) {
    response.setHeader('content-type', 'text/plain; charset=utf-8'); response.setHeader('cache-control', 'no-store'); response.setHeader('referrer-policy', 'no-referrer'); response.setHeader('x-content-type-options', 'nosniff');
    let callback: URL, issuedClientId: string | undefined;
    try {callback = new URL(request.url ?? '', attempt.redirectUri);} catch {response.writeHead(400).end('无效的登录回调。'); return;}
    if (request.method !== 'GET' || callback.pathname !== '/auth/callback' || callback.origin !== new URL(attempt.redirectUri).origin || request.headers.host !== new URL(attempt.redirectUri).host) {response.writeHead(404).end('Not found'); return;}
    if (this.pending !== attempt) {response.writeHead(400).end('登录已结束，请重新发起。'); return;}
    this.pending = undefined; clearTimeout(attempt.timer); attempt.server.close(); this.requests.add(attempt.controller);
    try {
      if (attempt.expiresAt <= Date.now() || attempt.epoch !== this.epoch || callback.searchParams.getAll('state').length !== 1 || !sameSecret(callback.searchParams.get('state') ?? '', attempt.state) || callback.searchParams.has('error')) throw authenticationError();
      const code = callback.searchParams.get('code'), suppliedClient = callback.searchParams.get('client_id');
      const clientId = attempt.clientId === 'dynamic_agent_client' ? suppliedClient : attempt.clientId;
      if (!code || code.length > 8192 || callback.searchParams.getAll('code').length !== 1 || callback.searchParams.getAll('client_id').length > 1 || !clientId || !/^[a-zA-Z0-9_-]{1,200}$/.test(clientId) || clientId === 'dynamic_agent_client' || (attempt.clientId !== 'dynamic_agent_client' && suppliedClient !== null && suppliedClient !== attempt.clientId)) throw authenticationError();
      issuedClientId = clientId;
      const registration = await this.auth.exchange({code, clientId, verifier: attempt.verifier, redirectUri: attempt.redirectUri, nonce: attempt.nonce, expectedSubject: attempt.expectedSubject, signal: attempt.controller.signal});
      if (this.closed || attempt.epoch !== this.epoch || attempt.signInEpoch !== this.signInEpoch || attempt.controller.signal.aborted) throw cancelled();
      await this.store.transaction(state => {
        if (this.closed || attempt.epoch !== this.epoch || attempt.signInEpoch !== this.signInEpoch) throw cancelled();
        if (state.connectionRevision !== attempt.connectionRevision || state.signInRevision !== attempt.signInRevision) throw signInSuperseded();
        // A concurrent sign-in must not replace another registration's identity.
        if (state.registration && (state.registration.clientId !== registration.clientId || state.registration.subject !== registration.subject)) throw authenticationError();
        state.connectionRevision = randomUUID(); state.signInRevision = randomUUID();
        state.registration = registration; delete state.pendingRegistration; state.source = 'chatgpt-plan'; delete state.apiKey; delete state.authorizationRejected; state.verifiedAt = null;
        state.reason = hasPlanPermission(registration.tokens!) ? '已授权使用 ChatGPT 计划；尚未通过一次完整回复验证推理。' : '已登录 ChatGPT，但未授权计划用量。请重新授权，或配置独立 OpenAI API key。';
        this.signInReason = undefined;
      });
      response.writeHead(200).end('ChatGPT 授权已处理。请返回 云舱查看连接状态。');
    } catch (error) {
      const safe = await this.signInFailure(attempt, issuedClientId, error);
      if (attempt.epoch === this.epoch && attempt.signInEpoch === this.signInEpoch) this.signInReason = safe.code === 'sign_in_superseded' ? undefined : safe.message;
      response.writeHead(400).end(safe.message);
    }
    finally {this.requests.delete(attempt.controller);}
  }
  private async signInFailure(attempt: SignInAttempt, issuedClientId: string | undefined, error: unknown): Promise<ChatGptError> {
    const safe = asSafeError(error);
    if (this.closed || attempt.epoch !== this.epoch || attempt.signInEpoch !== this.signInEpoch) return safe;
    try {
      return await this.store.transaction(state => {
        if (this.closed || attempt.epoch !== this.epoch || attempt.signInEpoch !== this.signInEpoch || state.connectionRevision !== attempt.connectionRevision || state.signInRevision !== attempt.signInRevision) return signInSuperseded();
        // This is registration recovery metadata, never an authenticated account.
        // Keep the active source, verified identity and credentials unchanged.
        if (safe.code === 'authorization_code_expired' && issuedClientId && !state.registration) state.pendingRegistration = {clientId: issuedClientId};
        return safe;
      });
    } catch (failure) {return asSafeError(failure);}
  }
  private async credentials(signal: AbortSignal) {
    const result = await this.store.transaction(async state => {
      if (signal.aborted) return {error: cancelled()};
      if (state.authorizationRejected) return {error: new ChatGptError('sign_in_required', 'OpenAI 未接受当前凭据，请重新连接账户或更新 API key。')};
      if (state.source === 'api-key' && state.apiKey) return {token: state.apiKey, connectionRevision: state.connectionRevision, source: state.source, model: state.model, reasoningEffort: state.reasoningEffort};
      const registration = state.source === 'chatgpt-plan' ? state.registration : undefined;
      if (!registration?.tokens) return {error: new ChatGptError('not_connected', '请先连接 ChatGPT 或配置独立 OpenAI API key。')};
      if (!hasPlanPermission(registration.tokens)) return {error: new ChatGptError('plan_permission', '此 ChatGPT 登录尚未授予计划用量权限，请重新授权或配置独立 API key。')};
      if (registration.tokens.expiresAt <= Date.now() + 60_000) {
        try {registration.tokens = await this.auth.refresh(registration, signal);}
        catch (error) {
          const safe = asSafeError(error);
          if (safe.code === 'sign_in_required') {delete registration.tokens; state.verifiedAt = null; state.reason = safe.message;}
          return {error: safe};
        }
      }
      if (!hasPlanPermission(registration.tokens)) return {error: new ChatGptError('plan_permission', '续期后的授权不包含 ChatGPT 计划用量权限，请重新授权。')};
      return {token: registration.tokens.accessToken, connectionRevision: state.connectionRevision, source: state.source, model: state.model, reasoningEffort: state.reasoningEffort};
    });
    if (result.error) throw result.error;
    return result;
  }
  async complete(input: ChatGptCompleteInput): Promise<ChatGptCompletion> {
    if(this.personalGate)return this.personalGate.run(()=>this.completePersonal(input));
    return this.completePersonal(input);
  }
  private async completePersonal(input: ChatGptCompleteInput): Promise<ChatGptCompletion> {
    this.assertOpen(); if (input.signal.aborted) throw cancelled();
    if (!Array.isArray(input.input) || input.input.length === 0 || input.input.some(item => !item || !['user', 'assistant'].includes(item.role) || typeof item.content !== 'string') || typeof input.instructions !== 'string') throw new ChatGptError('invalid_input', 'ChatGPT 讨论仅接受用户和助手的可见文本消息。');
    if(input.conversationKey!==undefined&&(typeof input.conversationKey!=='string'||!input.conversationKey||input.conversationKey.length>200))throw new ChatGptError('invalid_input','ChatGPT 讨论身份无效。');
    const controller = new AbortController(), epoch = this.epoch; this.requests.add(controller);
    const signal = AbortSignal.any([input.signal, controller.signal, AbortSignal.timeout(180_000)]);
    try {
      const credential = await this.credentials(signal);
      if (signal.aborted || epoch !== this.epoch) throw cancelled();
      const markRejected=async(error:ChatGptError)=>this.store.transaction(state=>{
        if(signal.aborted||epoch!==this.epoch||state.connectionRevision!==credential.connectionRevision)throw cancelled();
        if((state.source==='api-key'&&state.apiKey===credential.token)||(state.source==='chatgpt-plan'&&state.registration?.tokens?.accessToken===credential.token)){
          state.authorizationRejected=true;state.verifiedAt=null;state.reason=error.message;
        }
      });
      let result:ChatGptCompletion;
      if(input.conversationKey){
        try{result=await this.sockets.complete(input.conversationKey,{...input,signal},credential);}
        catch(error){if(error instanceof ChatGptError&&error.code==='sign_in_required')await markRejected(error);throw error;}
      }else{
      const response = await this.fetcher(`${RESOURCE}/responses`, {method: 'POST', redirect: 'error', signal,
        headers: {authorization: `Bearer ${credential.token}`, 'content-type': 'application/json', accept: 'text/event-stream'},
        body: JSON.stringify({model: credential.model, input: input.input.map(({role, content}) => ({role, content})), instructions: input.instructions,
          reasoning: {effort: credential.reasoningEffort}, store: false, stream: true})});
      if (!response.ok) {
        let code: unknown; try {const body = await response.json() as {error?: {code?: unknown}}; code = body?.error?.code;} catch { /* Do not display untrusted response bodies. */ }
        const error = upstreamError(response.status, code);
        if (response.status === 401) await markRejected(error);
        throw error;
      }
      result = await readCompletion(response, credential.model, signal, input.onDelta);
      }
      if (signal.aborted || epoch !== this.epoch) throw cancelled();
      await this.store.transaction(state => {
        if (signal.aborted || epoch !== this.epoch || state.connectionRevision !== credential.connectionRevision) throw cancelled();
        if (state.source === credential.source && state.model === credential.model && ((state.source === 'api-key' && state.apiKey === credential.token) || (state.source === 'chatgpt-plan' && state.registration?.tokens?.accessToken === credential.token))) {
          state.verifiedAt = new Date().toISOString(); state.reason = '已通过完整回复验证连接。';
        }
      });
      if (signal.aborted || epoch !== this.epoch) throw cancelled();
      return result;
    } catch (error) {if (signal.aborted) throw cancelled(); throw asSafeError(error);}
    finally {this.requests.delete(controller);}
  }
  async disconnect(): Promise<void> {
    this.assertOpen(); this.stopRequests(); this.signInReason = undefined;
    await this.store.transaction(async state => {
      state.connectionRevision = randomUUID(); state.signInRevision = randomUUID();
      const revoked = state.registration ? await this.auth.revoke(state.registration) : true;
      delete state.apiKey; delete state.authorizationRejected; if (state.registration) delete state.registration.tokens;
      state.source = null; state.verifiedAt = null;
      state.reason = revoked ? '已断开连接，主机凭据已清除。' : '主机凭据已清除，但远端撤销尚未确认。可在 ChatGPT 设置中断开此应用。';
    });
  }
  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true; this.stopRequests();
    this.closing = this.store.close(); return this.closing;
  }
}
