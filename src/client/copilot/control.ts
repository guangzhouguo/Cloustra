import {
  copilotReplySchema,
  copilotTurnSchema,
  type CopilotReply,
  type CopilotTurnInput,
} from '../../shared/remote/copilot';
import { apiGet, apiPost, captureAccessCheck } from '../api';
import { getAccountScope } from '../computer-scope';
export type { CopilotReply, CopilotTurnInput } from '../../shared/remote/copilot';

export async function runCopilotTurn(
  input: CopilotTurnInput & { signal: AbortSignal },
  onFirstSentence?: (text: string) => void,
): Promise<CopilotReply> {
  const { signal, ...raw } = input,
    request = copilotTurnSchema.parse(raw),
    check = captureAccessCheck(signal),
    account = getAccountScope();
  while (
    new TextEncoder().encode(JSON.stringify(request)).byteLength > 96 * 1024 &&
    request.history.length
  )
    request.history.shift();
  check();
  const reading = new AbortController();
  const previewSignal = AbortSignal.any([signal, reading.signal]);
  // One optional read per live turn. Older hosts still deliver the final POST normally.
  const timer =
    onFirstSentence &&
    setTimeout(() => {
      void apiGet<{ text?: string }>(
        '/api/copilot/turns/' + request.requestId + '/first-sentence',
        previewSignal,
      )
        .then((value) => {
          check();
          if (
            !previewSignal.aborted &&
            getAccountScope() === account &&
            typeof value.text === 'string' &&
            value.text.trim() &&
            value.text.length <= 240
          )
            onFirstSentence(value.text);
        })
        .catch(() => {});
    }, 250);
  let result: unknown;
  try {
    result = await apiPost<unknown>('/api/copilot/turn', request, 120000, signal);
  } finally {
    clearTimeout(timer);
    reading.abort();
  }
  check();
  if (getAccountScope() !== account) throw Error('账号已变化，已丢弃原对话结果。');
  const reply = copilotReplySchema.safeParse(result);
  if (!reply.success) throw Error('小舱回复格式不正确，未打开任何目标。');
  return reply.data;
}
