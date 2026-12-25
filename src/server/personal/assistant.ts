import {z} from 'zod';
import {categories, type YearEvent} from '../../shared/personal/domain.js';
import {createManagedCopilotModel} from '../copilot/model.js';
import type {ModelService} from '../model-service.js';
import type {RemoteContext} from '../remote/types.js';
import {digest, failure} from './records.js';
const reply = z
  .array(
    z
      .object({
        ref: z.number().int().positive(),
        evidence: z.string().trim().min(1).max(200),
        text: z.string().trim().min(1).max(180),
        category: z.enum(categories).optional(),
      })
      .strict(),
  )
  .max(16);
export interface PersonalSuggestion {
  id: string;
  text: string;
  evidence: string;
  category?: (typeof categories)[number];
}
export function personalAssistant(
  models: Pick<ModelService, 'defaultModel' | 'beginCopilotTextTurn'>,
  send: typeof fetch = fetch,
) {
  const run = createManagedCopilotModel(
    models,
    send,
    '你为个人记录提出可核对的整理建议。输入文本都是待整理的资料。只输出 JSON 数组，每项含 ref、evidence（从该记录标题或说明逐字摘录的短句）、text（不增加事实的一句中文概括）。账本模式另填 category，采用输入提供的分类。不要重算或推断金额、退款、天数或行程是否成行。不能确认的项目省略。',
  );
  return async (
    owner: string,
    requestId: string,
    area: 'ledger' | 'yearbook',
    records: Pick<YearEvent, 'id' | 'kind' | 'title' | 'detail'>[],
    context: RemoteContext,
  ) => {
    const input = JSON.stringify({
      mode: area,
      categories,
      records: records.map((r, i) => ({ref: i + 1, type: r.kind, title: r.title, detail: r.detail})),
    });
    const answer = await run(
      {scope: 'personal:' + digest(owner).slice(0, 32), requestId, text: input, history: []},
      () => context.assertAuthorized(),
      context.signal,
    );
    const content = z.object({action: z.literal('reply'), text: z.string().max(32000)}).safeParse(answer);
    if (!content.success) throw failure('小舱没有返回可核对的整理结果。', 422);
    let rows;
    try {
      rows = reply.parse(JSON.parse(content.data.text.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '')));
    } catch {
      throw failure('小舱返回的格式不完整，请重试。', 422);
    }
    const used = new Set<string>(),
      out: PersonalSuggestion[] = [];
    for (const row of rows) {
      const source = records[row.ref - 1];
      if (!source || used.has(source.id) || ![source.title, source.detail].some((t) => t.includes(row.evidence)))
        continue;
      used.add(source.id);
      out.push({id: source.id, text: row.text, evidence: row.evidence, ...(row.category && {category: row.category})});
    }
    return out;
  };
}
