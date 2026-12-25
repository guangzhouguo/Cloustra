import {uiText} from '../language';
import {useState, type FormEvent} from 'react';
import {apiGet} from '../api';
import {
  categories,
  currencies,
  platforms,
  localDay,
  guessCategory,
  formatMoney,
  moneyInput,
  type Currency,
  type Expense,
  type LedgerPage,
  type OrderInput,
  type PersonalQuery,
  type Refund,
} from '../../shared/personal/domain';
import {orderHomes, type OrderSite} from '../../shared/personal/web-source';
import {usePersonal, type PersonalApi} from './use-personal';
import {Assistant, Empty, Feedback, Field, MoneyStrip, Original, Pager, Panel, optionalMoney, resultText} from './ui';
import {billRows, readTable, type BillImport} from './import-data';
import {csv, download} from './export';
import {scanOrders} from './order-sync';
import {PersonalWebsite} from './PersonalWebsite';

const blank = (): BillImport => ({orders: [], refunds: [], issues: [], skipped: 0});
type LedgerApi = PersonalApi<'ledger'>;
const val = (f: FormData, key: string) => String(f.get(key) ?? '').trim();
function OrderForm({api, done, old}: {api: LedgerApi; done: () => void; old?: Expense}) {
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const ok = await api.run(async (signal) => {
      const currency = old?.currency ?? (val(f, 'currency') as Currency),
        title = val(f, 'title');
      const item: OrderInput = {
        platform: val(f, 'platform') as OrderInput['platform'],
        reference: val(f, 'reference') || crypto.randomUUID(),
        title,
        merchant: val(f, 'merchant'),
        day: val(f, 'day'),
        currency,
        paid: optionalMoney(val(f, 'paid'), currency),
        refunded: optionalMoney(val(f, 'refunded'), currency),
        category: (val(f, 'category') as OrderInput['category']) || guessCategory(title),
        status: val(f, 'status'),
        evidence: val(f, 'evidence'),
        url: val(f, 'url'),
      };
      return resultText(
        await api.post({kind: 'manual', id: old?.id ?? '', revision: old?.modified ?? '', item}, signal),
      );
    });
    if (ok) done();
  }
  return (
    <Panel title={old ? uiText('编辑这笔手记') : uiText('记一笔')}>
      <form className="pa-form" onSubmit={save}>
        <Field label={uiText('费用名称')} wide>
          <input name="title" defaultValue={old?.title} required maxLength={320} autoFocus />
        </Field>
        <Field label={uiText('日期')}>
          <input type="date" name="day" required defaultValue={old?.day ?? localDay()} />
        </Field>
        <Field label={uiText('平台')}>
          <input
            name="platform"
            list="pa-platforms"
            defaultValue={old?.platform ?? '手记'}
            readOnly={!!old}
            maxLength={40}
            required
          />
          <datalist id="pa-platforms">
            {platforms.map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
        </Field>
        <Field label={uiText('订单号')}>
          <input
            name="reference"
            defaultValue={old?.reference}
            readOnly={!!old}
            placeholder={uiText('手记可留空')}
            maxLength={128}
          />
        </Field>
        <Field label={uiText('商户')}>
          <input name="merchant" defaultValue={old?.merchant} maxLength={140} />
        </Field>
        <Field label={uiText('币种')}>
          <select name="currency" defaultValue={old?.currency} disabled={!!old}>
            {currencies.map((v) => (
              <option key={v} value={v}>{uiText(v)}</option>
            ))}
          </select>
        </Field>
        <Field label={uiText('分类')}>
          <select name="category" defaultValue={old?.category ?? ''}>
            <option value="">{uiText('按名称分类')}</option>
            {categories.map((v) => (
              <option key={v} value={v}>{uiText(v)}</option>
            ))}
          </select>
        </Field>
        <Field label={uiText('实际支付')}>
          <input
            name="paid"
            defaultValue={old?.paid != null ? moneyInput(old.paid, old.currency) : ''}
            inputMode="decimal"
            placeholder={uiText('未知可留空')}
          />
        </Field>
        <Field label={uiText('累计已退款')}>
          <input
            name="refunded"
            defaultValue={old?.refunded != null ? moneyInput(old.refunded, old.currency) : ''}
            inputMode="decimal"
            placeholder={uiText('以来源为准')}
          />
        </Field>
        <Field label={uiText('原单状态')}>
          <input name="status" defaultValue={old?.status} maxLength={80} />
        </Field>
        <Field label={uiText('原网页')}>
          <input name="url" defaultValue={old?.url} type="url" />
        </Field>
        <Field label={uiText('来源摘录')} wide>
          <input name="evidence" defaultValue={old?.evidence} maxLength={900} />
        </Field>
        <div className="pa-actions wide">
          <button className="primary" disabled={api.busy}>{uiText('保存费用')}</button>
          <button type="button" onClick={done}>{uiText('取消')}</button>
        </div>
      </form>
    </Panel>
  );
}
function OrderDetail({o, api}: {o: Expense; api: LedgerApi}) {
  const [refund, setRefund] = useState(false),
    [editing, setEditing] = useState(false);
  async function edit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await api.change({
      kind: 'classify',
      id: o.id,
      revision: o.modified,
      category: val(f, 'category') as Expense['category'],
      note: val(f, 'note'),
    });
  }
  async function addRefund(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (
      await api.run(async (signal) => {
        const amount = optionalMoney(val(f, 'amount'), o.currency);
        if (!amount) throw Error('退款金额需大于零。');
        return resultText(
          await api.post(
            {
              kind: 'refunds',
              items: [
                {
                  platform: o.platform,
                  reference: o.reference,
                  currency: o.currency,
                  amount,
                  refundId: val(f, 'number'),
                  day: val(f, 'day'),
                  evidence: val(f, 'proof'),
                },
              ],
            },
            signal,
          ),
        );
      })
    )
      setRefund(false);
  }
  const money = (n: number | null) => (n === null ? '未提供' : formatMoney(n, o.currency));
  if (editing) return <OrderForm old={o} api={api} done={() => setEditing(false)} />;
  return (
    <div className="pa-detail">
      <dl>
        <dt>{uiText('订单号')}</dt>
        <dd>{o.reference}</dd>
        <dt>{uiText('实付 / 已确认退款')}</dt>
        <dd>
          {money(o.paid)} / {money(o.confirmedRefund)}
        </dd>
        {o.status && (
          <>
            <dt>{uiText('来源状态')}</dt>
            <dd>{o.status}</dd>
          </>
        )}
        {o.evidence && (
          <>
            <dt>{uiText('来源摘录')}</dt>
            <dd>{o.evidence}</dd>
          </>
        )}
      </dl>
      <Original url={o.url} />
      {o.manual && (
        <div className="pa-actions">
          <button onClick={() => setEditing(true)}>{uiText('编辑手记')}</button>
          <button
            disabled={api.busy}
            onClick={() => {
              if (window.confirm(uiText('删除这笔手记？已有退款流水会保留，供重新关联。')))
                void api.change({kind: 'remove-manual', id: o.id, revision: o.modified}, '手记已删除。');
            }}
          >{uiText('删除手记')}</button>
        </div>
      )}
      {o.refunds.map((r) => (
        <p key={r.refundId}>
          {r.day}{uiText(' · 退款 ')}{money(r.amount)} · {r.refundId} {r.evidence}
        </p>
      ))}
      <form className="pa-form" onSubmit={edit}>
        <Field label={uiText('订单分类')}>
          <select name="category" defaultValue={o.category}>
            {categories.map((v) => (
              <option key={v} value={v}>{uiText(v)}</option>
            ))}
          </select>
        </Field>
        <Field label={uiText('核对备注')}>
          <input name="note" defaultValue={o.note} maxLength={600} />
        </Field>
        <div className="pa-actions wide">
          <button disabled={api.busy}>{uiText('保存分类与备注')}</button>
          <button type="button" onClick={() => setRefund(!refund)}>{uiText('登记退款流水')}</button>
          {o.duplicateOf && (
            <button
              type="button"
              disabled={api.busy}
              onClick={() =>
                void api.change({kind: 'duplicate', id: o.id, primary: '', revision: o.modified}, '已恢复独立统计。')
              }
            >{uiText('恢复独立统计')}</button>
          )}
        </div>
      </form>
      {refund && (
        <form className="pa-form pa-inset" onSubmit={addRefund}>
          <Field label={uiText('退款流水号')}>
            <input name="number" required maxLength={128} />
          </Field>
          <Field label={uiText('退款日期')}>
            <input name="day" type="date" required defaultValue={localDay()} />
          </Field>
          <Field label={uiText('退款金额 ') + o.currency}>
            <input name="amount" required inputMode="decimal" />
          </Field>
          <Field label={uiText('退款摘录')}>
            <input name="proof" />
          </Field>
          <button disabled={api.busy}>{uiText('保存退款流水')}</button>
        </form>
      )}
    </div>
  );
}
function ImportOrders({api, openWeb}: {api: LedgerApi; openWeb: (s: OrderSite) => void}) {
  const [site, setSite] = useState<OrderSite>('京东'),
    [platform, setPlatform] = useState<OrderInput['platform']>('其他'),
    [batch, setBatch] = useState(blank),
    [coverage, setCoverage] = useState(''),
    [done, setDone] = useState(0);
  const total = batch.orders.length + batch.refunds.length;
  function readFile(file: File) {
    void api.run(async (_, check) => {
      const b = billRows(await readTable(file), platform);
      check();
      setBatch(b);
      setCoverage(file.name);
      setDone(0);
      return '已读取文件，请核对预览。';
    });
  }
  function scan() {
    setBatch(blank());
    setCoverage('');
    setDone(0);
    void api.run(async (signal, check) => {
      const message = await scanOrders(site, signal, (orders, pages, skipped) => {
        check();
        setBatch({orders, refunds: [], skipped, issues: []});
        setCoverage('已读取 ' + pages + ' 页');
      });
      check();
      setCoverage(message);
      return message;
    });
  }
  async function commit() {
    let count = 0;
    await api.run(async (signal, check) => {
      const sums = {added: 0, updated: 0, unchanged: 0};
      for (const kind of ['orders', 'refunds'] as const) {
        for (let i = 0; i < batch[kind].length; i += 70) {
          const r = await api.post(
            kind === 'orders'
              ? {kind, items: batch.orders.slice(i, i + 70)}
              : {kind, items: batch.refunds.slice(i, i + 70)},
            signal,
          );
          check();
          for (const key of ['added', 'updated', 'unchanged'] as const) sums[key] += r[key];
          count += Math.min(70, batch[kind].length - i);
          setDone(count);
        }
      }
      setBatch(blank());
      return resultText(sums);
    });
  }
  return (
    <Panel title={uiText('同步与导入')}>
      <div className="pa-columns">
        <div>
          <h3>{uiText('读取云舱订单网页')}</h3>
          <p>{uiText('沿网页的下一页读取当前日期范围，先预览，再入账。')}</p>
          <div className="pa-actions">
            <select aria-label={uiText('订单网站')} value={site} onChange={(e) => setSite(e.target.value as OrderSite)}>
              {Object.keys(orderHomes).map((s) => (
                <option key={s} value={s}>{uiText(s)}</option>
              ))}
            </select>
            {api.data?.canUseHost ? (
              <>
                <button onClick={() => openWeb(site)}>{uiText('打开订单网页')}</button>
                <button disabled={api.busy} onClick={scan}>{uiText('读取网页订单')}</button>
              </>
            ) : (
              <small>{uiText('主机所有者可使用已登录的网页。')}</small>
            )}
          </div>
        </div>
        <div>
          <h3>{uiText('导入平台账单')}</h3>
          <p>{uiText('支持支付宝、微信支付账单和带订单号、日期的 CSV / XLSX。')}</p>
          <div className="pa-actions">
            <select
              aria-label={uiText('文件默认平台')}
              value={platform}
              onChange={(e) => setPlatform(e.target.value as typeof platform)}
            >
              {platforms.map((v) => (
                <option key={v} value={v}>{uiText(v)}</option>
              ))}
            </select>
            <label className="pa-upload">{uiText('选择账单文件')}<input
                type="file"
                aria-label={uiText('选择账单文件')}
                accept=".csv,.xlsx,.tsv"
                disabled={api.busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) readFile(f);
                }}
              />
            </label>
            <button
              onClick={() =>
                download(
                  '账单模板.csv',
                  csv([
                    [
                      '平台',
                      '订单号',
                      '日期',
                      '标题',
                      '商户',
                      '币种',
                      '实付',
                      '累计退款',
                      '分类',
                      '状态',
                      '原链接',
                      '原订单号',
                      '退款单号',
                      '退款金额',
                    ],
                  ]),
                  'text/csv;charset=utf-8',
                )
              }
            >{uiText('下载模板')}</button>
          </div>
        </div>
      </div>
      {(coverage || total > 0) && (
        <div className="pa-inset">
          <strong>{coverage}</strong>
          <p>
            {batch.orders.length}{uiText(' 笔订单 · ')}{batch.refunds.length}{uiText(' 条退款 · 跳过 ')}{batch.skipped}{uiText(' 行')}{done > 0 ? uiText(' · 已处理 ') + done + uiText(' 条') : ''}
          </p>
          {batch.orders.slice(0, 5).map((o) => (
            <div key={o.platform + o.reference}>
              {o.day} · {o.title} · {o.paid === null ? uiText('实付待核对') : formatMoney(o.paid, o.currency)}
            </div>
          ))}
          {batch.refunds.slice(0, 3).map((r) => (
            <div key={r.refundId}>
              {r.day}{uiText(' · 退款 ')}{formatMoney(r.amount, r.currency)} · {r.refundId}
            </div>
          ))}
          {batch.issues.map((s) => (
            <small key={s}>{s}</small>
          ))}
          {total > 0 && (
            <button className="primary" disabled={api.busy} onClick={() => void commit()}>{uiText('确认导入 ')}{total}{uiText(' 条')}</button>
          )}
        </div>
      )}
    </Panel>
  );
}
function Orphan({r, api}: {r: Refund; api: LedgerApi}) {
  const [q, setQ] = useState(''),
    [found, setFound] = useState<Expense[]>([]);
  return (
    <div className="pa-row">
      <strong>
        {uiText(r.platform)} · {formatMoney(r.amount, r.currency)}
      </strong>
      <small>
        {r.day}{uiText(' · 流水 ')}{r.refundId}
      </small>
      <form
        className="pa-actions"
        onSubmit={(e) => {
          e.preventDefault();
          void api.run(async (signal, check) => {
            const page = await apiGet<LedgerPage>('/api/personal/ledger?q=' + encodeURIComponent(q), signal);
            check();
            if (page.archive !== api.data?.archive) throw Error('档案已变化。');
            setFound(page.items.filter((o) => o.currency === r.currency));
            return '请选择对应的原订单。';
          });
        }}
      >
        <input
          required
          aria-label={uiText('查找退款的原订单')}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={uiText('订单号或标题')}
        />
        <button disabled={api.busy}>{uiText('查找原订单')}</button>
      </form>
      {found.map((o) => (
        <button
          key={o.id}
          disabled={api.busy}
          onClick={() => void api.change({kind: 'link-refund', refund: r, order: o.id}, '退款已关联。')}
        >{uiText('关联 ')}{o.title} · {o.reference}
        </button>
      ))}
    </div>
  );
}
export default function Ledger({ready}: {ready: boolean}) {
  const [query, setQuery] = useState<PersonalQuery>({}),
    [offset, setOffset] = useState(0),
    [tool, setTool] = useState(''),
    [web, setWeb] = useState<OrderSite>(),
    [expanded, setExpanded] = useState('');
  const api = usePersonal('ledger', ready, {...query, offset: String(offset)}),
    d = api.data,
    filter = (p: PersonalQuery) => {
      setOffset(0);
      setQuery((v) => ({...v, ...p}));
    };
  if (web)
    return (
      <PersonalWebsite
        site={web}
        ready={ready}
        onBack={() => {
          setWeb(undefined);
          setTool('import');
        }}
      />
    );
  return (
    <>
      <div className="pa-actions">
        <button
          className="primary"
          aria-pressed={tool === 'import'}
          onClick={() => setTool(tool === 'import' ? '' : 'import')}
        >{uiText('同步与导入')}</button>
        <button aria-pressed={tool === 'new'} onClick={() => setTool(tool === 'new' ? '' : 'new')}>{uiText('记一笔')}</button>
      </div>
      <Feedback {...api} />
      {d && (
        <div className="pa-stack" key={d.archive}>
          {tool === 'import' && <ImportOrders api={api} openWeb={setWeb} />}{' '}
          {tool === 'new' && <OrderForm api={api} done={() => setTool('')} />}
          <Panel title={uiText('账本明细')} action={<small>{d.matches}{uiText(' 笔')}</small>}>
            <div className="pa-filters">
              <input
                aria-label={uiText('搜索订单')}
                type="search"
                placeholder={uiText('搜索订单、商户或备注')}
                value={query.q ?? ''}
                onChange={(e) => filter({q: e.target.value})}
              />
              <select aria-label={uiText('月份')} value={query.month ?? ''} onChange={(e) => filter({month: e.target.value})}>
                <option value="">{uiText('全部月份')}</option>
                {d.months.map((v) => (
                  <option key={v} value={v}>{uiText(v)}</option>
                ))}
              </select>
              {(
                [
                  ['分类', 'category', categories],
                  ['平台', 'platform', [...new Set([...d.platforms, ...platforms])]],
                  ['状态', 'state', ['待核对', '有退款']],
                ] as const
              ).map(([label, key, list]) => (
                <select
                  key={key}
                  aria-label={uiText(label)}
                  value={query[key] ?? ''}
                  onChange={(e) => filter({[key]: e.target.value})}
                >
                  <option value="">{uiText('全部') + label}</option>
                  {list.map((v) => (
                    <option key={v} value={v}>{uiText(v)}</option>
                  ))}
                </select>
              ))}
              <select
                aria-label={uiText('排序')}
                value={query.sort ?? 'new'}
                onChange={(e) => filter({sort: e.target.value as PersonalQuery['sort']})}
              >
                <option value="new">{uiText('最新在前')}</option>
                <option value="old">{uiText('最早在前')}</option>
                <option value="amount">{uiText('按币种和净额')}</option>
              </select>
            </div>
            <MoneyStrip totals={d.totals} />
            {!d.items.length && (
              <Empty>
                {Object.values(query).some(Boolean)
                  ? uiText('这个筛选范围里还没有费用。')
                  : uiText('还没有费用。可以同步云舱中的订单网页，或选择平台导出的账单。')}
              </Empty>
            )}
            {d.items.map((o) => (
              <article className="pa-record" key={o.id}>
                <button
                  className="pa-item"
                  aria-expanded={expanded === o.id}
                  onClick={() => setExpanded(expanded === o.id ? '' : o.id)}
                >
                  <span>
                    <b>{o.title}</b>
                    <small>{[o.day, o.platform, o.merchant, o.category].filter(Boolean).join(' · ')}</small>
                  </span>
                  <span>
                    <b>{o.net === null ? uiText('金额待核对') : formatMoney(o.net, o.currency)}</b>
                    <small>
                      {o.duplicateOf ? uiText('已关联同笔交易') : o.review ? uiText('待核对') : o.confirmedRefund ? uiText('含退款') : uiText('净支出')}
                    </small>
                  </span>
                </button>
                {expanded === o.id && <OrderDetail key={o.modified} o={o} api={api} />}
              </article>
            ))}
            <Pager offset={offset} total={d.matches} onChange={setOffset} />
          </Panel>
          <Assistant
            key={d.archive}
            api={api}
            year={localDay().slice(0, 4)}
            rows={d.items}
            apply={(s) => {
              const o = d.items.find((i) => i.id === s.id);
              return o && s.category
                ? api.change({kind: 'classify', id: o.id, revision: o.modified, category: s.category, note: o.note})
                : Promise.resolve(false);
            }}
          />
          <Panel title={uiText('对账线索')}>
            {!d.recurring.length && !d.unmatched.length && !d.possibleDuplicates.length && (
              <Empty>{uiText('有连续三个月的同商户同金额支出、疑似重复支付或待关联退款时，会在这里列出原记录。')}</Empty>
            )}
            {d.recurring.map((r) => (
              <details className="pa-fold" key={r.merchant + r.amount + r.currency}>
                <summary>
                  {r.merchant} · {formatMoney(r.amount, r.currency)}{uiText(' · 可能的周期支出')}</summary>
                <p>{r.months.join('、')}</p>
                <button
                  onClick={() => {
                    setQuery({q: r.merchant});
                    setOffset(0);
                  }}
                >{uiText('查看商户订单')}</button>
              </details>
            ))}
            {d.possibleDuplicates.map((v) => (
              <div className="pa-row" key={v.id}>
                <strong>{uiText('可能是同一笔支付')}</strong>
                <p>
                  {v.title} / {v.other}
                </p>
                <button
                  disabled={api.busy}
                  onClick={() =>
                    void api.run(async (signal, check) => {
                      const a = await apiGet<LedgerPage>('/api/personal/ledger?id=' + v.id, signal);
                      check();
                      if (a.archive !== d.archive || !a.items[0]) throw Error('订单已变化。');
                      await api.post(
                        {kind: 'duplicate', id: v.id, primary: v.primary, revision: a.items[0].modified},
                        signal,
                      );
                      return '已关联两条原单，净支出只统计一次。';
                    })
                  }
                >{uiText('确认同笔，只统计一次')}</button>
              </div>
            ))}
            {d.unmatched.map((r) => (
              <Orphan key={r.platform + r.reference + r.refundId} r={r} api={api} />
            ))}
          </Panel>
        </div>
      )}
    </>
  );
}
