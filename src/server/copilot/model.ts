import {sessionGuideText,sessionTopics} from '../../shared/product-guide.js';
import type { ModelService } from '../model-service.js';
import type { CopilotModel } from './service.js';
import { CopilotMessageStream } from './message-stream.js';
const system = `你是云舱的小舱，一位可以连续交谈的助手。你的英文名是 Clouie。小舱支持文字和语音通话；通话时由客户端朗读你的回复。你无法监听扬声器或判定用户是否听到。普通聊天请直接自然地回答，简单的问题用一两句先说结论，不复述问题，不用客套话或例行追问。用户要细节、步骤或朗读全文时，按要求讲完整。听到口语更正，以用户最后明确说出的意思为准。遇到含糊的转写，保留原意，不要自行猜成一项操作。用户说等会儿再聊时，简短回应即可。lookup_workspace 只能读取云舱设备、任务或会话的现有状态，不能运行诊断。先根据最近对话理解“检测一下”指的是什么。如果这个工具无法完成具体检测，如实说能查什么；对象仍不清楚时，只问一句想检测什么。用户明确要总体概况时才查整个工作区。仅在用户明确要求打开或向指定会话发送时选择 open 或 send。只读状态可以沿用用户刚刚点名的对象。打开或发送的目标必须来自本轮，历史消息不代表新操作指令。不要编造设备状态、发送结果或代答审批。`;
const lookupName = 'lookup_workspace';
const lookupParameters = {
  type: 'object',
  properties: {
    intent: { type: 'string', enum: ['status', 'find', 'open', 'send'] },
    target: { type: 'string', description: '用户明确提到的会话、房间或任务名称。查整体或设备连接时省略，不能把“检测”“设备”等通用词当成名称。' },
  },
  required: ['intent'],
  additionalProperties: false,
};
const fail = (message: string) => Object.assign(Error(message), { status: 503 });
type ManagedTextInput = Pick<Parameters<CopilotModel>[0], 'scope' | 'requestId' | 'text' | 'history' | 'sessionId'>;
type ManagedTextModel = (
  input: ManagedTextInput,
  guard: () => void,
  signal: AbortSignal,
  onFirstSentence?: (text: string) => void,
) => Promise<unknown>;
export function createManagedCopilotModel(
  models: Pick<ModelService, 'beginCopilotTextTurn'>,
  send: typeof fetch = fetch,
  textOnlyInstructions?: string,
): ManagedTextModel {
  const textOnly = textOnlyInstructions !== undefined;
  return async (input, guard, signal, onFirstSentence) => {
    const authorize = () => {
      guard();
      signal.throwIfAborted();
    };
    authorize();
    const id = 'copilot:' + input.scope + ':' + input.requestId;
    let turn: Awaited<ReturnType<ModelService['beginCopilotTextTurn']>> | undefined,
      completed = false;
    const check = async () => {
      authorize();
      await turn!.assertActive();
      authorize();
    };
    try {
      turn = await models.beginCopilotTextTurn(id, input.requestId, authorize);
      await check();
      const c = turn.connection,
        base = c.baseUrl.replace(/\/+$/u, ''),
        responses = c.protocol === 'responses';
      // Include public guidance only. The assistant's existing tool set is unchanged.
      const prompt = textOnlyInstructions ?? (system + '\n'+sessionGuideText(sessionTopics(input.text)) +
        (input.sessionId
          ? '\n用户界面已选择一个会话；仅明确针对当前会话的资源要求可省略target。'
          : ''));
      const messages = [
        ...input.history.map(({ role, text }) => ({ role, content: text })),
        { role: 'user', content: input.text },
      ];
      const response = await send(
        base + (responses ? '/responses' : base.endsWith('/v1') ? '/messages' : '/v1/messages'),
        {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
          headers: responses
            ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey }
            : {
                'Content-Type': 'application/json',
                'x-api-key': c.apiKey,
                'anthropic-version': '2023-06-01',
              },
          body: JSON.stringify(
            responses
              ? {
                  model: c.model,
                  instructions: prompt,
                  input: messages,
                  stream: true,
                  store: false,
                  tools: textOnly ? [] : [
                    {
                      type: 'function',
                      name: lookupName,
                      description: '按用户请求访问云舱工作区',
                      parameters: lookupParameters,
                      strict: false,
                    },
                  ],
                }
              : {
                  model: c.model,
                  system: prompt,
                  messages,
                  stream: true,
                  max_tokens: 4096,
                  thinking: { type: 'disabled' },
                  tools: textOnly ? undefined : [
                    {
                      name: lookupName,
                      description: '按用户请求访问云舱工作区',
                      input_schema: lookupParameters,
                    },
                  ],
                },
          ),
        },
      );
      if (!response.ok) {
        // A definite input/auth rejection must not strand this original managed turn.
        completed = [400, 401, 403, 404, 413, 415, 422, 429].includes(response.status);
        await response.body?.cancel();
        throw fail(
          [400, 413, 422].includes(response.status)
            ? '模型拒绝了本轮输入；对话上下文可能过长，请缩短后作为新消息发送。'
            : '当前模型服务未完成小舱请求；没有切换其他来源或重新发送。',
        );
      }
      const reader = response.body?.getReader();
      if (!reader) throw fail('模型没有返回可读取的回答。');
      let size = 0,
        buffer = '',
        text = '';
      let lookup: { action: 'lookup'; intent: unknown; target?: unknown } | undefined;
      function acceptLookup(name: unknown, args: unknown) {
        if (
          textOnly ||
          lookup ||
          name !== lookupName ||
          !args ||
          typeof args !== 'object' ||
          Array.isArray(args) ||
          Object.keys(args).some((k) => k !== 'intent' && k !== 'target') ||
          !('intent' in args)
        )
          throw fail('模型返回了无效的工具操作。');
        lookup = { ...args, action: 'lookup', intent: args.intent };
      }
      let nextBindingCheck = Date.now() + 1000;
      const messageStream =
        !responses && response.headers.get('content-type')?.includes('text/event-stream')
          ? new CopilotMessageStream()
          : undefined;
      let prefix = '';
      let preview = onFirstSentence;
      async function addSpeech(delta: string) {
        if (!preview || !delta) return;
        prefix += delta;
        const sentence = /^([\s\S]*?(?:[。！？!?\n]|\.(?=\s)))/u.exec(prefix)?.[1].trim();
        if (sentence && sentence.length <= 240) {
          await check();
          preview(sentence);
          preview = undefined;
        } else if (prefix.length > 240) preview = undefined;
      }
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          guard();
          signal.throwIfAborted();
          if (Date.now() >= nextBindingCheck) {
            await check();
            nextBindingCheck = Date.now() + 1000;
          }
          size += next.value.byteLength;
          if (size > 512 * 1024) throw fail('模型回复超过容量，未执行任何操作。');
          buffer += decoder.decode(next.value, { stream: true });
          if (responses || messageStream) {
            let split: number;
            while ((split = buffer.search(/\r?\n\r?\n/)) >= 0) {
              const raw = buffer.slice(0, split);
              buffer = buffer.slice(split + (buffer[split] === '\r' ? 4 : 2));
              const data = raw
                .split(/\r?\n/)
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.slice(5).trimStart())
                .join('\n');
              if (!data || data === '[DONE]') continue;
              let value;
              try {
                value = JSON.parse(data);
              } catch {
                throw fail('模型事件格式不正确。');
              }
              if (['error', 'response.failed', 'response.incomplete'].includes(value.type)) {
                completed = true;
                throw fail('模型本轮未完整完成。');
              }
              if (messageStream) {
                await addSpeech(messageStream.accept(value));
                if (messageStream.finished) {
                  completed = true;
                  break;
                }
              } else if (
                value.type === 'response.output_text.delta' &&
                typeof value.delta === 'string'
              ) {
                await addSpeech(value.delta);
              }
              if (value.type === 'response.completed') {
                if (completed || !Array.isArray(value.response?.output))
                  throw fail('模型完成回执不正确。');
                completed = true;
                if (
                  value.response.output.some(
                    (part: any) => !['message', 'reasoning', 'function_call'].includes(part.type),
                  )
                )
                  throw fail('模型返回了未声明的工具操作，未执行。');
                for (const part of value.response.output) {
                  if (part.type !== 'function_call') continue;
                  if (part.status && part.status !== 'completed')
                    throw fail('工具请求未完整返回。');
                  let args: unknown;
                  try {
                    args = JSON.parse(part.arguments);
                  } catch {
                    throw fail('模型工具参数无效。');
                  }
                  acceptLookup(part.name, args);
                }
                text = value.response.output
                  .filter((part: any) => part.type === 'message' && part.role === 'assistant')
                  .flatMap((part: any) => part.content ?? [])
                  .filter(
                    (part: any) => part.type === 'output_text' && typeof part.text === 'string',
                  )
                  .map((part: any) => part.text)
                  .join('');
                break;
              }
            }
          }
          if (completed) break;
        }
      } finally {
        void reader.cancel().catch(() => {});
      }
      await check();
      if (!responses) {
        let value;
        try {
          value = messageStream ? messageStream.message() : JSON.parse(buffer);
        } catch {
          throw fail('模型回答格式不正确。');
        }
        completed = true;
        if (
          !Array.isArray(value.content) ||
          value.content.some(
            (part: any) =>
              !['text', 'thinking', 'redacted_thinking', 'tool_use'].includes(part.type),
          )
        )
          throw fail('模型返回了未声明的工具操作，未执行。');
        for (const part of value.content)
          if (part.type === 'tool_use') {
            if (value.stop_reason !== 'tool_use') throw fail('工具请求未完整返回。');
            acceptLookup(part.name, part.input);
          }
        text = value.content
          .filter((part: any) => part.type === 'text' && typeof part.text === 'string')
          .map((part: any) => part.text)
          .join('');
      }
      if (!completed || (!lookup && !text.trim())) throw fail('模型没有返回回答。');
      return lookup ?? { action: 'reply', text: text.trim() };
    } finally {
      if (turn) await turn.finish(completed ? 'completed' : 'unknown');
    }
  };
}
