import {authenticatedInferenceBodyBytes,encodeInferenceEnvelope,inferenceTooLarge,InferenceSizeError,InferenceCapacityRejected,capacityRejectionCode} from '../../shared/inference-request-body.js';
import {setTimeout as delay} from 'node:timers/promises';

import {GroupSupplyUnavailable,GroupContextRejected,groupContextRejectionCode} from '../../shared/brain-inference.js';

const catalogPending = '共享模型能力尚未完成核验。';
const disconnected = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET', 'EAI_AGAIN']);

/** A receipt read can recover without starting another model request. */
export function temporaryInferenceReadFailure(error: unknown) {
  const failure = error as {temporaryReadFailure?: boolean; name?: string; cause?: {code?: string}} | null;
  return failure?.temporaryReadFailure === true || failure?.name === 'TimeoutError' ||
    disconnected.has(failure?.cause?.code ?? '');
}

async function readHubReceipt(response: Response, operation: string) {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 8 * 1024 * 1024) throw Object.assign(Error('推理网关回执过大。'), {status: 502, retryable: false});
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  const body = Buffer.concat(chunks).toString();
  if (!response.ok) {
    let reason: unknown, code: unknown;
    try { const parsed=JSON.parse(body); reason=parsed?.error; code=parsed?.code; } catch { /* A proxy may return HTML. */ }
    // Older gateways use the previous label for this non-retryable response.
    if (reason === '主脑推理尚未启用。') reason = '主机推理尚未启用。';
    const status = response.status;
    if (operation === 'lease-acquire' && status === 409 && code === 'group_supply_unavailable') throw new GroupSupplyUnavailable();
    if (operation === 'submit' && status === 409 && code === groupContextRejectionCode) throw new GroupContextRejected();
    const temporary = (status === 409 && reason === catalogPending) ||
      ([502, 503, 504].includes(status) && reason !== '主机推理尚未启用。');
    let message = '推理网关暂时无法完成此请求。';
    if (reason === catalogPending || reason === '主机推理尚未启用。') message = reason;
    else if (status === 401 || status === 403) message = '推理网关未授权这次请求。';
    else if (status === 413) throw code===capacityRejectionCode?new InferenceCapacityRejected():inferenceTooLarge();
    else if (status === 429) message = '推理网关暂时限制了请求频率。';
    else if (status === 409) message = '推理网关报告原请求与当前状态冲突。';
    else if (status === 400 || status === 404) message = '推理网关无法识别此请求或目标。';
    throw Object.assign(Error(message), {
      status: [400, 401, 403, 404, 409, 429].includes(status) ? status : 503,
      temporaryReadFailure: temporary && !response.headers.has('Retry-After')
    });
  }
  if (!reader) throw Object.assign(Error('推理网关未返回回执。'), {status: 503, retryable: false});
  try { return JSON.parse(body); }
  catch { throw Object.assign(Error('推理网关回执格式不正确。'), {status: 502, retryable: false}); }
}

/** Only the host's existing connector authenticates this fixed cloud operation. */
export async function requestOwnerInferenceHub(connector: {origin: string; secret: string; basePath?: string}, operation: string, input: unknown, send: typeof fetch = fetch, signal?: AbortSignal) {
  const origin = new URL(connector.origin);
  if (origin.protocol !== 'https:' || origin.origin !== connector.origin || !/^\/computers\/[0-9a-f-]{36}$/.test(connector.basePath ?? '')) {
    throw Object.assign(Error('主机设备尚未完成账号连接。'), {status: 503});
  }
  const url = connector.origin + connector.basePath + '/api/hub/owner-inference';
  const timeout = AbortSignal.timeout(15000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const wire=await encodeInferenceEnvelope(JSON.stringify({operation,input}),operation==='submit',authenticatedInferenceBodyBytes).catch(error=>{if(error instanceof InferenceSizeError)throw new InferenceCapacityRejected();throw error;});
  const request: RequestInit = {
    method: 'POST', redirect: 'error', signal: deadline,
    headers: {Origin: connector.origin, Authorization: 'Bearer ' + connector.secret, 'Content-Type': 'application/json',...wire.headers},
    body: typeof wire.body==='string'?wire.body:new Uint8Array(wire.body)
  };
  const read = async () => {
    const receipt = await readHubReceipt(await send(url, request), operation);
    if (operation === 'authorize' && receipt?.authorized !== true) {
      throw Object.assign(Error('推理网关未授权这次请求。'), {status: 403});
    }
    return receipt;
  };
  try { return await read(); }
  catch (error) {
    // Only these probes can be repeated before admission. A lost acknowledgement
    // for a submission, lease operation or heartbeat must follow its own protocol.
    if (operation !== 'device-state' && operation !== 'supply') throw error;
    const failure = error as {temporaryReadFailure?: boolean; cause?: {code?: string}} | null;
    if (!failure?.temporaryReadFailure && !disconnected.has(failure?.cause?.code ?? '')) throw error;
    deadline.throwIfAborted();
    await delay(750, undefined, {signal: deadline});
    return read();
  }
}
