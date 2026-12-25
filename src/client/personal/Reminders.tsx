import {interfaceLanguage, uiText} from '../language';
import {useEffect, useState, type FormEvent} from 'react';
import {apiGet, apiNotifications, apiPost} from '../api';
import {enablePhoneNotifications, notificationDeviceId, notificationSupport} from '../notification-client';
import type {NotificationSettings} from '../../shared/notifications';
import {
  currencies,
  formatMoney,
  localDay,
  moneyInput,
  officialProduct,
  type Currency,
  type Quote,
  type Watch,
  type WatchInput,
} from '../../shared/personal/domain';
import {usePersonal, type PersonalApi} from './use-personal';
import {Empty, Feedback, Field, Original, Pager, Panel, optionalMoney} from './ui';
type ReminderApi = PersonalApi<'reminders'>;
const val = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const when = (date: string) => (date ? new Date(date).toLocaleString(interfaceLanguage(), {hour12: false}) : '尚未检查');
function WatchForm({api, old, close}: {api: ReminderApi; old?: Watch; close: () => void}) {
  const [type, setType] = useState<WatchInput['type']>(old?.type ?? '到期'),
    [url, setUrl] = useState(old?.url ?? ''),
    [sku, setSku] = useState(old?.type === '商品' ? old.sku : '');
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    if (
      await api.run(async (signal) => {
        const common = {
          id: old?.id ?? crypto.randomUUID(),
          title: val(f, 'title'),
          note: val(f, 'note'),
          url: url.trim(),
        };
        const c = val(f, 'currency') as Currency;
        const watch: WatchInput =
          type === '到期'
            ? {
                ...common,
                type,
                category: val(f, 'category') as Extract<WatchInput, {type: '到期'}>['category'],
                due: val(f, 'due'),
                days: Number(f.get('days')),
              }
            : {
                ...common,
                type,
                sku: sku.trim() || officialProduct(url)?.sku || '',
                comparison: val(f, 'comparison'),
                currency: c,
                target: optionalMoney(val(f, 'target'), c),
                restock: f.has('restock'),
                automatic: f.has('automatic'),
                interval: val(f, 'interval') as '30' | '60' | '360' | '1440',
              };
        if (type === '商品' && !(watch as Extract<WatchInput, {type: '商品'}>).sku)
          throw Error('请填写商品规格或使用带规格的原网页。');
        await api.post({kind: 'watch', watch, revision: old?.modified ?? ''}, signal);
        return '提醒已保存。';
      })
    )
      close();
  }
  return (
    <Panel title={old ? uiText('编辑提醒') : uiText('新建提醒')}>
      <form className="pa-form" onSubmit={save}>
        <Field label={uiText('提醒类型')}>
          <select disabled={!!old} value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="到期">{uiText('到期')}</option>
            <option value="商品">{uiText('商品')}</option>
          </select>
        </Field>
        <Field label={uiText('提醒名称')}>
          <input
            required
            name="title"
            defaultValue={old?.title}
            maxLength={180}
            placeholder={type === '商品' ? uiText('商品名称和规格') : uiText('会员、积分或材料名称')}
          />
        </Field>
        {type === '到期' ? (
          <>
            <Field label={uiText('到期类别')}>
              <select name="category" defaultValue={old?.type === '到期' ? old.category : '会员续费'}>
                {['会员续费', '积分里程', '材料有效期', '其他'].map((v) => (
                  <option key={v} value={v}>{uiText(v)}</option>
                ))}
              </select>
            </Field>
            <Field label={uiText('到期日期')}>
              <input type="date" name="due" required defaultValue={old?.type === '到期' ? old.due : localDay()} />
            </Field>
            <Field label={uiText('提前天数')}>
              <input
                type="number"
                name="days"
                min="0"
                max="365"
                required
                defaultValue={old?.type === '到期' ? old.days : 7}
              />
            </Field>
          </>
        ) : null}
        <Field label={type === '商品' ? uiText('商品规格页') : uiText('来源网页')} wide>
          <input
            type="url"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              const p = officialProduct(e.target.value);
              if (p) setSku(p.sku);
            }}
            placeholder="https://"
          />
        </Field>
        {type === '商品' && (
          <>
            <Field label={uiText('规格编号')}>
              <input required value={sku} onChange={(e) => setSku(e.target.value)} maxLength={100} />
            </Field>
            <Field label={uiText('币种')}>
              <select name="currency" defaultValue={old?.type === '商品' ? old.currency : 'CNY'}>
                {currencies.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </Field>
            <Field label={uiText('含运费目标价')}>
              <input
                inputMode="decimal"
                name="target"
                defaultValue={old?.type === '商品' && old.target !== null ? moneyInput(old.target, old.currency) : ''}
                placeholder={uiText('仅关注到货可留空')}
              />
            </Field>
            <Field label={uiText('自动检查间隔')}>
              <select name="interval" defaultValue={old?.type === '商品' ? old.interval : '360'}>
                <option value="30">{uiText('30 分钟')}</option>
                <option value="60">{uiText('1 小时')}</option>
                <option value="360">{uiText('6 小时')}</option>
                <option value="1440">{uiText('1 天')}</option>
              </select>
            </Field>
            <Field label={uiText('同款比价组')} wide>
              <input
                name="comparison"
                maxLength={100}
                placeholder={uiText('相同型号、容量和数量填同一个名称')}
                defaultValue={old?.type === '商品' ? old.comparison : ''}
              />
            </Field>
            <label className="pa-check">
              <input type="checkbox" name="restock" defaultChecked={old?.type === '商品' ? old.restock : false} />{uiText('有货时提醒')}</label>
            <label className="pa-check">
              <input
                type="checkbox"
                name="automatic"
                disabled={!api.data?.canUseHost}
                defaultChecked={old?.type === '商品' ? old.automatic : false}
              />{uiText('主机在线时自动查价')}</label>
            <small className="wide">{uiText('自动查价支持京东商品页和含 skuId 的淘宝、天猫规格页。需领券、会员价或运费未知的报价会保留条件。')}</small>
          </>
        )}
        <Field label={uiText('备注')} wide>
          <input name="note" defaultValue={old?.note} maxLength={500} />
        </Field>
        <div className="pa-actions wide">
          <button className="primary" disabled={api.busy}>{uiText('保存提醒')}</button>
          <button type="button" onClick={close}>{uiText('取消')}</button>
        </div>
      </form>
    </Panel>
  );
}
function QuoteForm({watch: w, api}: {watch: Extract<Watch, {type: '商品'}>; api: ReminderApi}) {
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget,
      f = new FormData(form);
    if (
      await api.run(async (signal) => {
        const price = optionalMoney(val(f, 'price'), w.currency),
          shipping = optionalMoney(val(f, 'shipping'), w.currency),
          stock = val(f, 'stock') as Quote['stock'];
        if (price === null && stock === '未知') throw Error('请填写可核对的价格或库存。');
        await api.post(
          {
            kind: 'quote',
            id: w.id,
            revision: w.modified,
            quote: {
              sku: w.sku,
              price,
              shipping,
              stock,
              currency: w.currency,
              condition: val(f, 'condition'),
              evidence: val(f, 'evidence'),
            },
          },
          signal,
        );
        return '已记录报价并检查提醒条件。';
      })
    )
      form.reset();
  }
  return (
    <details className="pa-fold">
      <summary>{uiText('手动记录原页报价')}</summary>
      <form className="pa-form" onSubmit={save}>
        <Field label={uiText('原页价格 ') + w.currency}>
          <input inputMode="decimal" name="price" />
        </Field>
        <Field label={uiText('运费（包邮填 0）')}>
          <input inputMode="decimal" name="shipping" />
        </Field>
        <Field label={uiText('库存')}>
          <select name="stock">
            <option value="未知">{uiText('未知')}</option>
            <option value="有货">{uiText('有货')}</option>
            <option value="无货">{uiText('无货')}</option>
          </select>
        </Field>
        <Field label={uiText('领券或会员条件')}>
          <input name="condition" maxLength={250} />
        </Field>
        <Field label={uiText('原文摘录')} wide>
          <input name="evidence" required maxLength={650} />
        </Field>
        <button disabled={api.busy}>{uiText('保存报价')}</button>
      </form>
    </details>
  );
}
function QuoteLine({q}: {q: Quote}) {
  return (
    <div className="pa-row">
      <b>
        {q.price === null ? uiText('价格未知') : formatMoney(q.price, q.currency)} · {q.stock}
      </b>
      <small>
        {when(q.date)} · {q.source} · {q.shipping === null ? uiText('运费未知') : uiText('运费 ') + formatMoney(q.shipping, q.currency)}
      </small>
      {q.condition && <p>{uiText('适用条件 · ')}{q.condition}</p>}
      <p>{q.evidence}</p>
    </div>
  );
}
function Device({api}: {api: ReminderApi}) {
  const [settings, setSettings] = useState<NotificationSettings>(),
    [enabled, setEnabled] = useState(false);
  const archive = api.data!.archive,
    deviceId = notificationDeviceId(),
    support = notificationSupport();
  useEffect(() => {
    const abort = new AbortController();
    apiNotifications<NotificationSettings>('status', deviceId)
      .then((s) => {
        if (!abort.signal.aborted) setSettings(s);
      })
      .catch(() => {});
    apiGet<{enabled: boolean}>(
      '/api/personal/reminders/device?archive=' + archive + '&deviceId=' + deviceId,
      abort.signal,
    )
      .then((v) => {
        if (!abort.signal.aborted) setEnabled(v.enabled);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [archive, deviceId]);
  return (
    <details className="pa-fold">
      <summary>{uiText('此设备的系统通知')}</summary>
      <p>
        {enabled
          ? uiText('已订阅这台主机的提醒。')
          : support.needsHomeScreen
            ? uiText('iPhone 或 iPad 可将云舱添加到主屏幕后开启推送。')
            : !support.supported
              ? uiText('此入口可以在应用内查看提醒。')
              : uiText('开启后，主机在线并触发提醒时，也会通知这台设备。')}
      </p>
      <button
        disabled={api.busy || (!enabled && (!settings?.available || !support.supported || support.needsHomeScreen))}
        onClick={() =>
          void api.run(async (signal, check) => {
            if (!enabled && settings) {
              const s = await enablePhoneNotifications(settings.publicKey);
              check();
              if (!s.preferences.enabled)
                await apiNotifications('preferences', deviceId, {preferences: {enabled: true}});
            }
            check();
            await apiPost(
              '/api/personal/reminders/device',
              {archive, requestId: crypto.randomUUID(), deviceId, enabled: !enabled},
              15000,
              signal,
            );
            check();
            setEnabled(!enabled);
            return enabled ? '已关闭此应用的设备推送。' : '已开启此应用的设备推送。';
          })
        }
      >
        {enabled ? uiText('关闭提醒推送') : uiText('开启提醒推送')}
      </button>
    </details>
  );
}
export default function Reminders({ready}: {ready: boolean}) {
  const [selected, setSelected] = useState(''),
    [form, setForm] = useState<Watch | 'new'>(),
    [filter, setFilter] = useState('全部'),
    [unreadOnly, setUnreadOnly] = useState(true);
  const [offset, setOffset] = useState(0),
    [historyOffset, setHistoryOffset] = useState(0);
  const api = usePersonal('reminders', ready, {
      id: selected || undefined,
      state: unreadOnly ? 'unread' : undefined,
      offset: String(offset),
      historyOffset: String(historyOffset),
    }),
    d = api.data;
  const compare = new Map<string, Extract<Watch, {type: '商品'}>[]>();
  for (const w of d?.items ?? []) {
    if (w.type !== '商品' || !w.comparison || w.paused) continue;
    const key = w.comparison + ' · ' + w.currency;
    const list = compare.get(key) ?? [];
    list.push(w);
    compare.set(key, list);
  }
  const delivered = (w: Extract<Watch, {type: '商品'}>) => {
    const q = w.latest;
    return q && q.price !== null && q.shipping !== null && !q.condition && q.stock === '有货'
      ? q.price + q.shipping
      : null;
  };
  function select(id: string) {
    setSelected(id);
    setHistoryOffset(0);
  }
  useEffect(() => {
    if (!ready) return;
    const timer = setInterval(() => {
      if (!document.hidden) api.refresh();
    }, 60000);
    return () => clearInterval(timer);
  }, [ready, api.refresh]);
  return (
    <>
      <div className="pa-actions">
        <button className="primary" onClick={() => setForm('new')}>{uiText('新建提醒')}</button>
      </div>
      <Feedback {...api} />
      {d && (
        <div className="pa-stack" key={d.archive}>
          {form && (
            <WatchForm
              key={form === 'new' ? 'new' : form.id}
              old={form === 'new' ? undefined : form}
              api={api}
              close={() => setForm(undefined)}
            />
          )}
          <div className="pa-split">
            <Panel
              title={uiText('正在关注')}
              action={
                <select aria-label={uiText('筛选提醒')} value={filter} onChange={(e) => setFilter(e.target.value)}>
                  {['全部', '到期', '商品', '已暂停'].map((s) => (
                    <option key={s} value={s}>{uiText(s)}</option>
                  ))}
                </select>
              }
            >
              {!d.items.some((w) => filter === '全部' || (filter === '已暂停' ? w.paused : w.type === filter)) && (
                <Empty>{uiText('这里还没有对应的提醒。')}</Empty>
              )}
              {d.items
                .filter((w) => filter === '全部' || (filter === '已暂停' ? w.paused : w.type === filter))
                .map((w) => (
                  <article key={w.id} className="pa-record">
                    <button
                      className="pa-item"
                      aria-expanded={selected === w.id}
                      onClick={() => select(selected === w.id ? '' : w.id)}
                    >
                      <span>
                        <b>{w.title}</b>
                        <small>
                          {w.type === '到期'
                            ? w.category + ' · ' + w.due + uiText(' 到期')
                            : w.sku +
                              ' · ' +
                              (w.latest?.price != null ? formatMoney(w.latest.price, w.currency) : uiText('暂无报价'))}
                        </small>
                      </span>
                      <span className="pa-tag">
                        {w.paused
                          ? uiText('已暂停')
                          : w.type === '到期'
                            ? uiText('提前 ') + w.days + uiText(' 天')
                            : w.automatic
                              ? uiText('自动检查')
                              : uiText('手动检查')}
                      </span>
                    </button>
                    {selected === w.id && (
                      <div className="pa-detail">
                        {w.note && <p>{w.note}</p>}
                        <Original url={w.url} />
                        {w.type === '商品' && (
                          <>
                            <p>
                              {w.target !== null ? uiText('目标 ') + formatMoney(w.target, w.currency) + ' · ' : ''}{uiText('上次检查')}{' '}
                              {when(w.checkedAt)}
                            </p>
                            {w.issue && <p role="status">{w.issue}</p>}
                            <div className="pa-actions">
                              {d.canUseHost && officialProduct(w.url) && (
                                <button
                                  disabled={api.busy || w.paused}
                                  onClick={() =>
                                    void api.run(async (signal) => {
                                      await apiPost(
                                        '/api/personal/reminders/check',
                                        {archive: d.archive, requestId: crypto.randomUUID(), id: w.id},
                                        60000,
                                        signal,
                                      );
                                      return '已从规格页核对报价。';
                                    })
                                  }
                                >{uiText('立即查价')}</button>
                              )}
                            </div>
                            {!w.paused && <QuoteForm watch={w} api={api} />}
                            <details className="pa-fold">
                              <summary>{uiText('报价历史（')}{d.quoteCount}）</summary>
                              {d.quotes
                                .filter((q) => q.watchId === w.id)
                                .map((q) => (
                                  <QuoteLine key={q.id} q={q} />
                                ))}
                              <Pager total={d.quoteCount} offset={historyOffset} onChange={setHistoryOffset} />
                            </details>
                          </>
                        )}
                        <div className="pa-actions">
                          <button onClick={() => setForm(w)}>{uiText('编辑')}</button>
                          <button
                            disabled={api.busy}
                            onClick={() =>
                              void api.change(
                                {kind: 'pause', id: w.id, paused: !w.paused, revision: w.modified},
                                w.paused ? '已恢复提醒。' : '已暂停提醒。',
                              )
                            }
                          >
                            {w.paused ? uiText('恢复提醒') : uiText('暂停提醒')}
                          </button>
                          <button
                            disabled={api.busy}
                            onClick={() => {
                              if (window.confirm(uiText('删除这条提醒及它的报价与消息？')))
                                void api.change({kind: 'remove', id: w.id, revision: w.modified}, '提醒已删除。');
                            }}
                          >{uiText('删除')}</button>
                        </div>
                      </div>
                    )}
                  </article>
                ))}
            </Panel>
            <div>
              <Panel title={uiText('提醒收件箱')} action={<small>{d.unread}{uiText(' 条未读')}</small>}>
                <label className="pa-check">
                  <input
                    type="checkbox"
                    checked={unreadOnly}
                    onChange={(e) => {
                      setUnreadOnly(e.target.checked);
                      setOffset(0);
                    }}
                  />{uiText('仅看未读')}</label>
                {!d.alerts.some((a) => !unreadOnly || !a.read) && (
                  <Empty>{unreadOnly ? uiText('暂时没有未读提醒。') : uiText('还没有触发过提醒。')}</Empty>
                )}
                {d.alerts
                  .filter((a) => !unreadOnly || !a.read)
                  .map((a) => (
                    <div className="pa-row" key={a.id}>
                      <strong>{a.title}</strong>
                      <p>{a.detail}</p>
                      <small>{when(a.date)}</small>
                      <div className="pa-actions">
                        <button
                          onClick={() => {
                            setFilter('全部');
                            select(a.watchId);
                          }}
                        >{uiText('查看提醒')}</button>
                        {!a.read && (
                          <button
                            disabled={api.busy}
                            onClick={() => void api.change({kind: 'read', id: a.id}, '已标为已读。')}
                          >{uiText('标为已读')}</button>
                        )}
                      </div>
                    </div>
                  ))}
                <Pager total={d.alertCount} offset={offset} onChange={setOffset} />
              </Panel>
              <Device api={api} />
            </div>
          </div>
          {[...compare]
            .filter(([, w]) => w.length >= 2)
            .map(([group, list]) => (
              <Panel key={group} title={uiText('同款比价 · ') + group}>
                {list
                  .sort((a, b) => (delivered(a) ?? Infinity) - (delivered(b) ?? Infinity))
                  .map((w) => (
                    <div className="pa-row" key={w.id}>
                      <strong>
                        {w.title} · {delivered(w) === null ? uiText('到手价待核对') : formatMoney(delivered(w)!, w.currency)}
                      </strong>
                      <small>
                        {w.sku} · {w.latest ? when(w.latest.date) + ' · ' + w.latest.stock : uiText('暂无报价')}
                      </small>
                      {w.latest?.condition && <p>{w.latest.condition}</p>}
                      <Original url={w.url} />
                    </div>
                  ))}
              </Panel>
            ))}
        </div>
      )}
    </>
  );
}
