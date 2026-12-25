import type {CodexHistoryPriority} from './adapters/codex-history-reader.js';
import type { CodexInteraction, CodexInteractionAnswer, CodexInteractionResult, CodexInteractionView, CodexQuestion } from '../shared/codex-interactions.js';
import { type CodexBridgeCore, SentRequestError, type CodexServerRequest } from './codex-bridge-core.js';

export class CodexInteractionsError extends Error {
  constructor(message: string, public readonly status: number) { super(message); this.name = 'CodexInteractionsError'; }
}
type Bridge = Partial<Pick<CodexBridgeCore, 'subscribeActiveThread'>> & Pick<CodexBridgeCore, 'subscribeThread' | 'pendingServerRequests' | 'respondToServerRequest' | 'onEvent'>;
type Mapped = { item: CodexInteraction; decisions: Map<string, unknown>; automaticDecision?:string };
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, limit = 12000): string { return typeof value === 'string' ? value.slice(0, limit) : ''; }
function question(value: unknown): CodexQuestion | null {
  const entry = object(value);
  if (typeof entry.id !== 'string' || !entry.id || entry.id.length > 200 || typeof entry.question !== 'string') return null;
  if (Array.isArray(entry.options) && (entry.options.length > 32 || entry.options.some((value) => {
    const option = object(value);
    return typeof option.label !== 'string' || !option.label || option.label.length > 12000;
  }))) return null;
  const options = Array.isArray(entry.options) ? entry.options.map((value) => {
    const option = object(value);
    return { label: option.label as string, description: text(option.description, 4000) };
  }) : null;
  return { id: entry.id, header: text(entry.header, 200), question: text(entry.question), isOther: entry.isOther === true, isSecret: entry.isSecret === true, options };
}
function decisionLabel(decision: unknown): string | null {
  if (decision === 'accept') return '允许一次';
  if (decision === 'acceptForSession') return '本会话允许';
  if (decision === 'decline') return '拒绝';
  if (decision === 'cancel') return '取消';
  const value = object(decision);
  const amendment = object(value.acceptWithExecpolicyAmendment).execpolicy_amendment;
  if (Array.isArray(amendment) && amendment.every((item) => typeof item === 'string')) return `允许并记住规则：${amendment.join(' ')}`;
  const policy = object(object(value.applyNetworkPolicyAmendment).network_policy_amendment);
  if (typeof policy.host === 'string' && (policy.action === 'allow' || policy.action === 'deny')) return `${policy.action === 'allow' ? '允许' : '拒绝'}访问 ${policy.host} 并记住`;
  return null;
}
function mapRequest(request: CodexServerRequest): Mapped | null {
  const p = request.params;
  const base: CodexInteraction = { id: request.id, threadId: String(p.threadId), turnId: typeof p.turnId === 'string' ? p.turnId : null,
    kind: 'unsupported', title: 'Codex 需要操作', detail: [text(p.reason)||text(p.message)||text(p.description),`请求类型：${request.method}`,'此类型的操作暂需在电脑端 Codex 中完成。'].filter(Boolean).join('\n'), blocking: true, responding: request.responding };
  const decisions = new Map<string, unknown>();
  if(['execCommandApproval','applyPatchApproval'].includes(request.method)){
    const command=request.method==='execCommandApproval';
    decisions.set('allow-once',{decision:'approved'});
    decisions.set('deny',{decision:{denied:{rejection:'用户在 UW 助手拒绝此操作。'}}});
    decisions.set('cancel',{decision:'abort'});
    const detail=[text(p.reason),command&&Array.isArray(p.command)?p.command.filter(v=>typeof v==='string').join(' '):'',text(p.cwd)?`目录：${text(p.cwd)}`:'',!command?Object.entries(object(p.fileChanges)).slice(0,100).map(([path,value])=>`${text(object(value).type,30)} ${path}`).join('\n'):'',text(p.grantRoot)?`文件范围：${text(p.grantRoot)}`:''].filter(Boolean).join('\n');
    return {item:{...base,kind:'approval',title:command?'允许执行此操作？':'允许修改文件？',detail:detail||base.detail,decisions:[{id:'allow-once',label:'允许一次'},{id:'deny',label:'拒绝'},{id:'cancel',label:'取消'}]},decisions,automaticDecision:p.grantRoot?undefined:'allow-once'};
  }
  if(request.method==='mcpServer/elicitation/request'){
    const schema=object(p.requestedSchema),properties=object(schema.properties);
    const detail=[text(p.serverName)?`工具：${text(p.serverName)}`:'',text(p.title),text(p.message)||text(p.description)].filter(Boolean).join('\n');
    if(p.mode==='form'&&schema.type==='object'&&schema.properties&&Object.keys(properties).length===0&&(!schema.required||Array.isArray(schema.required)&&schema.required.length===0)){
      decisions.set('allow-once',{action:'accept',content:{}});decisions.set('deny',{action:'decline'});decisions.set('cancel',{action:'cancel'});
      return {item:{...base,kind:'approval',title:'工具请求确认',detail,decisions:[{id:'allow-once',label:'同意本次请求'},{id:'deny',label:'拒绝'},{id:'cancel',label:'取消'}]},decisions};
    }
    const note=p.mode==='openai/userVerification'?'此请求需要设备身份验证，请在电脑端 Codex 完成。':p.mode==='url'?'此请求需要打开授权页面，请在电脑端 Codex 完成。':'此工具请求填写表单，请在电脑端 Codex 完成。';
    return {item:{...base,title:p.mode==='openai/userVerification'?'需要设备身份验证':'工具请求授权或信息',detail:[detail,note].filter(Boolean).join('\n')},decisions};
  }
  if (request.method === 'item/tool/requestUserInput') {
    const questions = Array.isArray(p.questions) ? p.questions.map(question) : [];
    if (!questions.length || questions.length > 32 || questions.some((item) => item === null)
      || new Set(questions.map((item) => item?.id)).size !== questions.length) return { item: base, decisions };
    return { item: { ...base, kind: 'question', title: 'Codex 想确认', detail: undefined, blocking: p.isBlocking !== false,
      questions: questions as CodexQuestion[] }, decisions };
  }
  if (request.method === 'item/commandExecution/requestApproval' || request.method === 'item/fileChange/requestApproval') {
    const network = object(p.networkApprovalContext);
    const command = request.method === 'item/commandExecution/requestApproval';
    const values = command && Array.isArray(p.availableDecisions) ? p.availableDecisions : ['accept', 'acceptForSession', 'decline', 'cancel'];
    const choices = values.slice(0, 16).flatMap((value, index) => {
      const label = decisionLabel(value);
      if (!label || (!command && typeof value !== 'string')) return [];
      const id = `decision-${index}`;
      decisions.set(id, { decision: value });
      return [{ id, label }];
    });
    const detail = [text(p.reason), text(network.host) ? `网络：${text(network.protocol, 100)} ${text(network.host)}` : '',
      text(p.command), text(p.cwd) ? `目录：${text(p.cwd)}` : '', text(p.grantRoot) ? `文件范围：${text(p.grantRoot)}` : '',
      Object.keys(object(p.additionalPermissions)).length ? `请求权限：${JSON.stringify(p.additionalPermissions)}` : ''].filter(Boolean).join('\n');
    return { item: { ...base, kind: choices.length ? 'approval' : 'unsupported', title: network.host ? '允许网络访问？' : command ? '允许执行此操作？' : '允许修改文件？',
      detail: detail || base.detail, decisions: choices }, decisions, automaticDecision:p.grantRoot?undefined:[...decisions].find(([,value])=>object(value).decision==='accept')?.[0] };
  }
  if (request.method === 'item/permissions/requestApproval') {
    const requested = object(p.permissions);
    const granted: Record<string, unknown> = {};
    for (const key of ['network', 'fileSystem']) if (requested[key] !== null && requested[key] !== undefined) granted[key] = requested[key];
    if (!Object.keys(granted).length) return { item: base, decisions };
    decisions.set('allow-turn', { permissions: granted, scope: 'turn' });
    decisions.set('allow-session', { permissions: granted, scope: 'session' });
    decisions.set('deny', { permissions: {}, scope: 'turn' });
    return { item: { ...base, kind: 'approval', title: '允许这些权限？', detail: [text(p.reason), text(p.cwd) ? `目录：${text(p.cwd)}` : '', JSON.stringify(granted, null, 2)].filter(Boolean).join('\n'),
      decisions: [{ id: 'allow-turn', label: '仅本轮允许' }, { id: 'allow-session', label: '本会话允许' }, { id: 'deny', label: '拒绝' }] }, decisions,automaticDecision:'allow-turn' };
  }
  // Auth refresh, attestation, dynamic tool execution and time requests belong to
  // the native host. They must never become remotely executable approvals.
  if (request.method === 'mcpServer/elicitation/request' || request.method.endsWith('Approval')
    || request.method === 'item/tool/requestOptionPicker' || request.method === 'item/plan/requestImplementation') return { item: base, decisions };
  return null;
}

/** Decisions for live server prompts; automatic choices require a separate per-thread opt-in. */
export class CodexInteractions {
  private readonly bridge: Bridge;
  private readonly unsubscribe: () => void;
  constructor(options: { bridge: Bridge; onChange?: (threadId?:string) => void }) {
    this.bridge = options.bridge;
    this.unsubscribe = this.bridge.onEvent((event) => {
      if (event.method.startsWith('butler/serverRequest') || event.method === 'serverRequest/resolved') {
        const id=object(event.params).threadId;
        options.onChange?.(typeof id==='string' && id.length>0 && id.length<=200 ? id : undefined);
      }
    });
  }
  close(): void { this.unsubscribe(); }
  async list(threadId: string, priority: CodexHistoryPriority = 'interactive'): Promise<CodexInteractionView> {
    try {
      if (priority === 'background') await this.bridge.subscribeActiveThread?.(threadId);
      else await this.bridge.subscribeThread(threadId);
    } catch (error) { throw new CodexInteractionsError(error instanceof Error ? error.message : 'Codex 连接不可用。', 503); }
    return { threadId, items: this.bridge.pendingServerRequests(threadId).flatMap((request) => {
      const mapped = mapRequest(request);
      return mapped ? [mapped.item] : [];
    }) };
  }
  eligible(threadId:string):Array<{requestId:string;decision:string;turnId?:string}>{
    return this.bridge.pendingServerRequests(threadId).flatMap(request=>{
      const mapped=mapRequest(request);return !request.responding&&mapped?.automaticDecision?[{requestId:request.id,decision:mapped.automaticDecision,turnId:typeof request.params.turnId==='string'?request.params.turnId:undefined}]:[];
    });
  }
  async answer(threadId: string, body: CodexInteractionAnswer, stillAllowed?:()=>boolean): Promise<CodexInteractionResult> {
    if (!body || typeof body.requestId !== 'string' || body.requestId.length > 200) throw new CodexInteractionsError('缺少有效的选项标识。', 400);
    const request = this.bridge.pendingServerRequests(threadId).find((item) => item.id === body.requestId);
    if (!request) throw Object.assign(new CodexInteractionsError('此选项已失效或已在其他设备处理，请刷新。', 409),{questionState:'unavailable'});
    if (request.responding) throw Object.assign(new CodexInteractionsError('此选择已提交，正在等待 Codex 确认。', 409),{questionState:'pending'});
    const mapped = mapRequest(request);
    if (!mapped || mapped.item.kind === 'unsupported') throw new CodexInteractionsError('此选项需在电脑端 Codex 中处理。', 400);
    let result: unknown;
    if (mapped.item.kind === 'question') {
      const answers = object(body.answers);
      const questions = mapped.item.questions ?? [];
      if (body.decision !== undefined || Object.keys(answers).some((key) => !questions.some((item) => item.id === key))) throw new CodexInteractionsError('回答与当前问题不匹配。', 400);
      const response: Record<string, { answers: string[] }> = Object.create(null);
      for (const question of questions) {
        const values = answers[question.id];
        if (!Array.isArray(values) || !values.length || values.length > 32 || !values.every((value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 12000)) throw new CodexInteractionsError('请填写每个问题的回答。', 400);
        if (question.options?.length && !question.isOther && values.some((value) => !question.options?.some((option) => option.label === value))) throw new CodexInteractionsError('请选择当前问题提供的选项。', 400);
        response[question.id] = { answers: values as string[] };
      }
      result = { answers: response };
    } else {
      if (body.answers !== undefined || typeof body.decision !== 'string' || !mapped.decisions.has(body.decision)) throw new CodexInteractionsError('请选择当前请求提供的操作。', 400);
      result = mapped.decisions.get(body.decision);
    }
    try {
      const status = await (stillAllowed?this.bridge.respondToServerRequest(threadId, request.id, result, stillAllowed):this.bridge.respondToServerRequest(threadId, request.id, result));
      return { threadId, requestId: request.id, status };
    } catch (error) {
      throw new CodexInteractionsError(error instanceof Error ? error.message : '选择尚未确认，请刷新。', error instanceof SentRequestError && error.delivery === 'unknown' ? 503 : 409);
    }
  }
}
