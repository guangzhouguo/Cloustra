export class ChatGptError extends Error {
  readonly safeForDisplay = true;
  constructor(readonly code: string, message: string) { super(message); this.name = 'ChatGptError'; }
}

export function upstreamError(status: number, code?: unknown): ChatGptError {
  if (code === 'subscription_sharing_usage_limit_exceeded' || status === 429)
    return new ChatGptError('usage_limit', '当前用量已达到限制，请在 ChatGPT 设置 → Usage 或 OpenAI API 用量页面检查额度。');
  if (code === 'subscription_sharing_usage_unavailable' || code === 'subscription_sharing_user_unavailable' || status >= 500)
    return new ChatGptError('provider_unavailable', 'OpenAI 暂时无法处理请求。请稍后手动重试；本次请求不会自动重放。');
  if (status === 401 || code === 'subscription_sharing_invalid_user')
    return new ChatGptError('sign_in_required', 'OpenAI 未接受当前凭据，请重新连接账户或更新 API key。');
  if (status === 403 || code === 'subscription_sharing_user_not_eligible')
    return new ChatGptError('permission_denied', '当前账户、工作区、地区或授权策略不允许此请求。请检查 OpenAI 授权设置。');
  if (code === 'subscription_sharing_unsupported_capability')
    return new ChatGptError('unsupported_capability', '当前账户不支持所选模型或请求能力，请检查模型设置。');
  return new ChatGptError('response_failed', 'OpenAI 未完成回复。请检查模型与连接设置后手动重试。');
}

export function cancelled(): ChatGptError { return new ChatGptError('cancelled', '请求已停止。'); }
export function storageError(): ChatGptError { return new ChatGptError('credential_storage', '无法安全读取或保存主机上的 ChatGPT 凭据。请检查专用目录权限。'); }
export function asSafeError(error: unknown): ChatGptError {
  return error instanceof ChatGptError ? error : new ChatGptError('network_error', '无法连接 OpenAI，或连接中断。请求不会自动重放。');
}
