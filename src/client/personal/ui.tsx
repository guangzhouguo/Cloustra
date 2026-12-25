import {uiText} from '../language';
import {useState, type ReactNode} from 'react';
import {apiPost} from '../api';
import {
  categories,
  formatMoney,
  parseMoney,
  type Currency,
  type MoneyTotal,
  type PersonalArea,
  type PersonalMeta,
} from '../../shared/personal/domain';
import type {PersonalApi} from './use-personal';

export function Feedback({
  error,
  notice,
  loading,
  data,
}: {
  error: string;
  notice: string;
  loading: boolean;
  data?: PersonalMeta;
}) {
  return (
    <>
      {data?.mode === 'device' && (
        <p className="pa-message">{uiText('当前使用配对设备自己的档案。用主机所有者的云舱账号打开同一台主机，即可查看主机档案。')}{' '}
          <Original url={data.accountLogin ?? ''} label={uiText('账号登录')} />
        </p>
      )}
      {error && (
        <p className="pa-message error" role="alert">
          {uiText(error)}
        </p>
      )}
      {notice && (
        <p className="pa-message" role="status">
          {uiText(notice)}
        </p>
      )}
      {loading && !notice && !error && (
        <p className="pa-loading" role="status">{uiText('正在读取档案…')}</p>
      )}
    </>
  );
}
export function Panel({title, action, children}: {title: string; action?: ReactNode; children: ReactNode}) {
  return (
    <section className="pa-panel">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}
export function Field({label, children, wide}: {label: string; children: ReactNode; wide?: boolean}) {
  return (
    <label className={'pa-field' + (wide ? ' wide' : '')}>
      <span>{uiText(label)}</span>
      {children}
    </label>
  );
}
export function Empty({children}: {children: ReactNode}) {
  return <p className="pa-empty">{children}</p>;
}
export function Original({url, label = '打开原网页'}: {url: string; label?: string}) {
  return url && /^https?:\/\//i.test(url) ? (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {uiText(label)} ↗
    </a>
  ) : null;
}
export function Pager({offset, total, onChange}: {offset: number; total: number; onChange: (n: number) => void}) {
  if (total <= 40 && !offset) return null;
  return (
    <nav className="pa-pager" aria-label={uiText('记录分页')}>
      <button type="button" disabled={!offset} onClick={() => onChange(Math.max(0, offset - 40))}>{uiText('上一页')}</button>
      <span>
        {Math.min(offset + 1, total)}–{Math.min(offset + 40, total)} / {total}
      </span>
      <button type="button" disabled={offset + 40 >= total} onClick={() => onChange(offset + 40)}>{uiText('下一页')}</button>
    </nav>
  );
}
export function MoneyStrip({totals}: {totals: MoneyTotal[]}) {
  return (
    <div className="pa-money">
      {totals.map((t) => (
        <div key={t.currency} aria-label={t.currency + uiText(' 汇总')}>
          {[
            ['实付', t.paid],
            ['已确认退款', t.refund],
            [t.unknown ? '已核对净支出' : '净支出', t.net],
          ].map(([label, value]) => (
            <div key={label}>
              <span>{uiText(String(label))}</span>
              <strong>
                {label === '已核对净支出' && t.unknown === t.count ? uiText('待核对') : formatMoney(Number(value), t.currency)}
              </strong>
            </div>
          ))}
          <small>
            {t.count}{uiText(' 笔')}{t.unknown ? ' · ' + t.unknown + uiText(' 笔待核对') : ''}
          </small>
        </div>
      ))}
    </div>
  );
}
export function optionalMoney(s: string, c: Currency) {
  if (!s.trim()) return null;
  const n = parseMoney(s, c);
  if (n === null) throw Error('请核对金额的小数位和币种。');
  return n;
}
export const resultText = (r: {added: number; updated: number; unchanged: number}) =>
  '新增 ' + r.added + ' 条，更新 ' + r.updated + ' 条，已有 ' + r.unchanged + ' 条。';
export type Suggestion = {id: string; text: string; evidence: string; category?: (typeof categories)[number]};
export function Assistant<A extends 'ledger' | 'yearbook'>({
  api,
  year,
  rows,
  apply,
}: {
  api: PersonalApi<A>;
  year: string;
  rows: {id: string; title: string}[];
  apply?: (s: Suggestion) => Promise<boolean>;
}) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const targets = rows.slice(0, 16);
  return (
    <details className="pa-fold">
      <summary>{uiText('小舱整理')}</summary>
      <p>
        {api.area === 'ledger'
          ? uiText('按标题和商户为当前列表的前 16 笔提出分类建议。')
          : uiText('根据当前所选记录整理年鉴短句，每条附有原文摘录。')}
      </p>
      <button
        disabled={api.busy || !targets.length}
        onClick={() =>
          void api.run(async (signal, check) => {
            const result = await apiPost<Suggestion[]>(
              '/api/personal/assist',
              {
                archive: api.data!.archive,
                requestId: crypto.randomUUID(),
                area: api.area,
                year,
                ids: targets.map((r) => r.id),
              },
              105000,
              signal,
            );
            check();
            setSuggestions(result);
            return result.length ? '已生成 ' + result.length + ' 条可核对的建议。' : '本批记录没有可核对的建议。';
          })
        }
      >
        {api.busy ? uiText('处理中…') : uiText('请小舱整理')}
      </button>
      {suggestions
        .filter((s) => rows.some((r) => r.id === s.id))
        .map((s) => (
          <div className="pa-row" key={s.id}>
            <strong>{rows.find((r) => r.id === s.id)?.title}</strong>
            <p>{s.text}</p>
            <small>{uiText('原文「')}{s.evidence}」</small>
            {apply && (s.category || api.area === 'yearbook') && (
              <button
                disabled={api.busy}
                onClick={async () => {
                  if (await apply(s)) setSuggestions((v) => v.filter((i) => i.id !== s.id));
                }}
              >
                {api.area === 'yearbook' ? uiText('收录这条短句') : uiText('采用「') + s.category + '」'}
              </button>
            )}
          </div>
        ))}
    </details>
  );
}
export type AppProps = {ready: boolean; active: boolean; onBack: () => void; area: PersonalArea};
