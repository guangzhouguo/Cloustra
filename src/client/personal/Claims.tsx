import {uiText} from '../language';
import {useState, type FormEvent} from 'react';
import {
  claimStages,
  currencies,
  formatMoney,
  moneyInput,
  type ClaimSummary,
  type ClaimsPage,
  type Currency,
  type Invoice,
  type InvoiceInput,
} from '../../shared/personal/domain';
import {usePersonal, type PersonalApi} from './use-personal';
import {download, putFile, getFile, claimZip} from './export';
import {Empty, Feedback, Field, MoneyStrip, Original, Pager, Panel, optionalMoney} from './ui';
type ClaimsApi = PersonalApi<'claims'>;
const val = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id];
}
function FolderForm({api, old, done}: {api: ClaimsApi; old?: ClaimSummary; done: (id?: string) => void}) {
  const [orders, setOrders] = useState(old?.orders ?? []),
    [term, setTerm] = useState(''),
    [offset, setOffset] = useState(0);
  const ledger = usePersonal('ledger', true, {q: term, offset: String(offset)}),
    d = api.data!,
    valid = ledger.data?.archive === d.archive ? ledger.data : undefined;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      id = old?.id ?? crypto.randomUUID();
    if (
      await api.change(
        {
          kind: 'claim',
          value: {
            id,
            title: val(f, 'title'),
            tripId: val(f, 'trip'),
            stage: val(f, 'stage') as ClaimSummary['stage'],
            note: val(f, 'note'),
            orders,
          },
          revision: old?.modified ?? '',
        },
        '报销夹已保存。',
      )
    )
      done(id);
  }
  return (
    <Panel title={old ? uiText('编辑报销夹') : uiText('新建报销夹')}>
      <form className="pa-form" onSubmit={submit}>
        <Field label={uiText('报销夹名称')} wide>
          <input name="title" required autoFocus maxLength={160} defaultValue={old?.title} />
        </Field>
        <Field label={uiText('关联行程')}>
          <select name="trip" defaultValue={old?.tripId ?? ''}>
            <option value="">{uiText('独立报销')}</option>
            {d.trips.map((t) => (
              <option key={t.id} value={t.id}>
                {t.start} · {t.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label={uiText('报销阶段')}>
          <select name="stage" defaultValue={old?.stage}>
            {claimStages.map((v) => (
              <option key={v} value={v}>{uiText(v)}</option>
            ))}
          </select>
        </Field>
        <Field label={uiText('报销说明')} wide>
          <textarea name="note" maxLength={800} defaultValue={old?.note} />
        </Field>
        <fieldset className="wide">
          <legend>{uiText('选择费用（已选 ')}{orders.length}{uiText(' 笔）')}</legend>
          <input
            type="search"
            aria-label={uiText('查找账本费用')}
            placeholder={uiText('搜索订单号、商户或名称')}
            value={term}
            onChange={(e) => {
              setTerm(e.target.value);
              setOffset(0);
            }}
          />
          {ledger.error && <p role="alert">{uiText(ledger.error)}</p>}
          {valid?.items.map((o) => (
            <label className="pa-pick" key={o.id}>
              <input
                type="checkbox"
                checked={orders.includes(o.id)}
                onChange={() => setOrders((v) => toggle(v, o.id))}
              />
              <span>
                {o.title}
                <small>
                  {o.day} · {uiText(o.platform)} · {o.reference}
                  {o.duplicateOf ? uiText(' · 同笔支付副本') : ''}
                </small>
              </span>
              <b>{o.net === null ? uiText('待核对') : formatMoney(o.net, o.currency)}</b>
            </label>
          ))}
          {valid && !valid.items.length && <Empty>{uiText('没有匹配的费用。可以先在消费账本里记一笔。')}</Empty>}
          {valid && <Pager offset={offset} total={valid.matches} onChange={setOffset} />}
        </fieldset>
        <div className="pa-actions wide">
          <button className="primary" disabled={api.busy}>{uiText('保存报销夹')}</button>
          <button type="button" onClick={() => done()}>{uiText('取消')}</button>
        </div>
      </form>
    </Panel>
  );
}
function InvoiceForm({api, data, old, done}: {api: ClaimsApi; data: ClaimsPage; old?: Invoice; done: () => void}) {
  const [orders, setOrders] = useState(old?.orders ?? (data.expenses.length === 1 ? [data.expenses[0].id] : [])),
    [file, setFile] = useState<File>();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (
      await api.run(async (signal, check) => {
        const currency = val(f, 'currency') as Currency,
          amount = optionalMoney(val(f, 'amount'), currency);
        const meta = file ? await putFile(data.archive, file, signal, check) : (old?.file ?? null);
        const value: InvoiceInput = {
          id: old?.id ?? crypto.randomUUID(),
          claimId: data.selected!.id,
          number: val(f, 'number'),
          issuer: val(f, 'issuer'),
          day: val(f, 'day'),
          currency,
          amount,
          orders,
          note: val(f, 'note'),
          file: meta,
        };
        check();
        await api.post({kind: 'invoice', value, revision: old?.modified ?? ''}, signal);
        return '票据已保存。';
      })
    )
      done();
  }
  return (
    <Panel title={old ? uiText('编辑票据') : uiText('添加票据')}>
      <form className="pa-form" onSubmit={submit}>
        <Field label={uiText('票据原件')} wide>
          <input
            type="file"
            aria-label={uiText('选择票据原件')}
            accept=".pdf,.ofd,.png,.jpg,.jpeg"
            onChange={(e) => setFile(e.target.files?.[0])}
          />
          {old?.file && <small>{uiText('当前原件 · ')}{old.file.name}</small>}
          <small>{uiText('支持 PDF、OFD、PNG、JPEG，每份上限 12 MB。也可先登记票号，稍后补原件。')}</small>
        </Field>
        <Field label={uiText('发票号码')}>
          <input name="number" defaultValue={old?.number} maxLength={100} />
        </Field>
        <Field label={uiText('开票方')}>
          <input name="issuer" defaultValue={old?.issuer} maxLength={180} />
        </Field>
        <Field label={uiText('开票日期')}>
          <input type="date" name="day" defaultValue={old?.day} />
        </Field>
        <Field label={uiText('票面币种')}>
          <select
            name="currency"
            defaultValue={old?.currency ?? data.expenses.find((i) => orders.includes(i.id))?.currency}
          >
            {currencies.map((v) => (
              <option key={v} value={v}>{uiText(v)}</option>
            ))}
          </select>
        </Field>
        <Field label={uiText('票面金额')}>
          <input
            name="amount"
            inputMode="decimal"
            defaultValue={old?.amount != null ? moneyInput(old.amount, old.currency) : ''}
          />
        </Field>
        <Field label={uiText('票据备注')}>
          <input name="note" defaultValue={old?.note} maxLength={500} />
        </Field>
        <fieldset className="wide">
          <legend>{uiText('这张票对应的费用')}</legend>
          {data.expenses.map((o) => (
            <label key={o.id} className="pa-pick">
              <input
                type="checkbox"
                checked={orders.includes(o.id)}
                onChange={() => setOrders((v) => toggle(v, o.id))}
              />
              <span>
                {o.title}
                <small>
                  {uiText(o.platform)} · {o.reference}
                </small>
              </span>
            </label>
          ))}
          {!data.expenses.length && <small>{uiText('在「编辑报销夹」中可以添加账本费用。')}</small>}
        </fieldset>
        <div className="pa-actions wide">
          <button className="primary" disabled={api.busy}>
            {api.busy ? uiText('正在保存…') : uiText('保存票据')}
          </button>
          <button type="button" onClick={done}>{uiText('取消')}</button>
        </div>
      </form>
    </Panel>
  );
}
export default function Claims({ready}: {ready: boolean}) {
  const [selected, setSelected] = useState(''),
    [folder, setFolder] = useState<ClaimSummary | 'new'>(),
    [invoice, setInvoice] = useState<Invoice | 'new'>(),
    [stage, setStage] = useState('');
  const api = usePersonal('claims', ready, {id: selected || undefined}),
    d = api.data,
    c = d?.selected?.id === selected ? d.selected : undefined;
  function select(id: string) {
    setSelected(id);
    setFolder(undefined);
    setInvoice(undefined);
  }
  return (
    <>
      <div className="pa-actions">
        <button
          className="primary"
          onClick={() => {
            setFolder('new');
            setInvoice(undefined);
          }}
        >{uiText('新建报销夹')}</button>
      </div>
      <Feedback {...api} />
      {d && (
        <div className="pa-stack" key={d.archive}>
          {folder && (
            <FolderForm
              api={api}
              key={folder === 'new' ? 'new' : folder.id}
              old={folder === 'new' ? undefined : folder}
              done={(id) => {
                setFolder(undefined);
                if (id) select(id);
              }}
            />
          )}
          <div className="pa-split folders">
            <Panel
              title={uiText('我的报销夹')}
              action={
                <select aria-label={uiText('筛选报销阶段')} value={stage} onChange={(e) => setStage(e.target.value)}>
                  <option value="">{uiText('全部阶段')}</option>
                  {claimStages.map((s) => (
                    <option key={s} value={s}>{uiText(s)}</option>
                  ))}
                </select>
              }
            >
              {!d.items.some((c) => !stage || c.stage === stage) && (
                <Empty>{uiText('还没有对应的报销夹。可按出差行程或报销批次建夹。')}</Empty>
              )}
              {d.items
                .filter((c) => !stage || c.stage === stage)
                .map((v) => (
                  <button key={v.id} className="pa-item" aria-pressed={v.id === selected} onClick={() => select(v.id)}>
                    <span>
                      <b>{v.title}</b>
                      <small>
                        {uiText(v.stage)} · {v.orders.length}{uiText(' 笔费用 · ')}{v.invoices}{uiText(' 张票据')}</small>
                    </span>
                    {v.missing > 0 && <span className="pa-tag">{uiText('缺票 ')}{v.missing}</span>}
                  </button>
                ))}
            </Panel>
            {c ? (
              <div className="pa-stack">
                <Panel title={c.title} action={<span className="pa-tag">{uiText(c.stage)}</span>}>
                  <p>
                    {d.trips.find((t) => t.id === c.tripId)?.title ?? uiText('独立报销')}
                    {c.note ? ' · ' + c.note : ''}
                  </p>
                  <MoneyStrip totals={c.totals} />
                  <div className="pa-actions">
                    <button onClick={() => setFolder(c)}>{uiText('编辑报销夹')}</button>
                    <button className="primary" onClick={() => setInvoice('new')}>{uiText('添加票据')}</button>
                    <button
                      disabled={api.busy}
                      onClick={() =>
                        void api.run(async (signal, check) => {
                          const zip = await claimZip(d, (file) => getFile(d.archive, file, signal, check));
                          check();
                          download(c.title + '.zip', zip, 'application/zip');
                          return '报销材料包已生成。';
                        })
                      }
                    >{uiText('导出材料包')}</button>
                  </div>
                  <h3>{uiText('费用与缺失材料')}</h3>
                  {!d.expenses.length && <Empty>{uiText('可以在「编辑报销夹」中勾选账本费用。')}</Empty>}
                  {d.expenses.map((o) => {
                    const linked = d.invoices.filter((i) => i.orders.includes(o.id));
                    return (
                      <div className="pa-row" key={o.id}>
                        <strong>
                          {o.title} · {o.net === null ? uiText('金额待核对') : formatMoney(o.net, o.currency)}
                        </strong>
                        <small>
                          {o.day} · {uiText(o.platform)} · {o.reference}
                        </small>
                        <p>
                          {linked.length ? uiText('已关联 ') + linked.length + uiText(' 张票据') : uiText('尚未关联票据')}
                          {!linked.some((i) => i.file) ? uiText(' · 缺原件') : ''}
                        </p>
                        <Original url={o.url} />
                      </div>
                    );
                  })}
                </Panel>
                {invoice && (
                  <InvoiceForm
                    key={invoice === 'new' ? 'new' : invoice.id}
                    api={api}
                    data={d}
                    old={invoice === 'new' ? undefined : invoice}
                    done={() => setInvoice(undefined)}
                  />
                )}
                <Panel
                  title={uiText('票据原件')}
                  action={
                    <small>
                      {c.invoices}{uiText(' 张 · 疑似重复 ')}{c.duplicates}{uiText(' 张')}</small>
                  }
                >
                  {!d.invoices.length && <Empty>{uiText('支持一笔费用分开补多张票，也可将一张票关联多笔费用。')}</Empty>}
                  {d.invoices.map((i) => (
                    <article className="pa-row" key={i.id}>
                      <strong>
                        {i.number || i.file?.name}
                        {i.duplicate ? uiText(' · 疑似重复') : ''}
                      </strong>
                      <small>
                        {[i.issuer, i.day, i.amount === null ? uiText('票面金额待核对') : formatMoney(i.amount, i.currency)]
                          .filter(Boolean)
                          .join(' · ')}
                      </small>
                      <p>
                        {i.file ? i.file.name : uiText('缺原件')}{uiText(' · 对应 ')}{i.orders.length}{uiText(' 笔费用')}</p>
                      <div className="pa-actions">
                        <button onClick={() => setInvoice(i)}>{uiText('编辑票据')}</button>
                        {i.file && (
                          <button
                            disabled={api.busy}
                            onClick={() =>
                              void api.run(async (signal, check) => {
                                const bytes = await getFile(d.archive, i.file!, signal, check);
                                check();
                                download(i.file!.name, bytes, i.file!.mime);
                                return '已导出原件。';
                              })
                            }
                          >{uiText('下载原件')}</button>
                        )}
                        <button
                          disabled={api.busy}
                          onClick={() => {
                            if (window.confirm(uiText('从这个报销夹移除此票据？')))
                              void api.change({kind: 'remove-invoice', id: i.id, revision: i.modified}, '票据已移除。');
                          }}
                        >{uiText('移除')}</button>
                      </div>
                    </article>
                  ))}
                </Panel>
                {!c.invoices && (
                  <button
                    className="pa-minor"
                    disabled={api.busy}
                    onClick={() => {
                      if (window.confirm(uiText('删除这个报销夹？')))
                        void api
                          .change({kind: 'remove-claim', id: c.id, revision: c.modified}, '报销夹已删除。')
                          .then((ok) => {
                            if (ok) select('');
                          });
                    }}
                  >{uiText('删除报销夹')}</button>
                )}
              </div>
            ) : (
              <Panel title={uiText('费用与票据')}>
                <Empty>{uiText('选择一个报销夹，就能核对关联费用、补票和导出材料。')}</Empty>
              </Panel>
            )}
          </div>
        </div>
      )}
    </>
  );
}
