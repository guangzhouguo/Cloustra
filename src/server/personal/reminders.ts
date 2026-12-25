import {randomUUID} from 'node:crypto';
import type {z} from 'zod';
import {
  formatMoney,
  localDay,
  officialProduct,
  type Alert,
  type PersonalQuery,
  type Quote,
  type QuoteInput,
  type Watch,
  type reminderChange,
} from '../../shared/personal/domain.js';
import {PersonalRecords, counts, digest, failure, stamp} from './records.js';
function alert(db: PersonalRecords, owner: string, watch: Watch, key: string, detail: string) {
  const id = digest(JSON.stringify([watch.id, key]));
  if (db.get(owner, 'alert', id)) return;
  const date = new Date().toISOString();
  const value: Alert = {id, watchId: watch.id, title: watch.title, detail, date, read: false};
  db.put(owner, 'alert', id, date.slice(0, 10), watch.title, value);
}
export function checkDates(db: PersonalRecords, owner: string, today = localDay()) {
  for (const w of db.all<Watch>(owner, 'watch')) {
    if (w.type !== '到期' || w.paused) continue;
    const days = Math.round((Date.parse(w.due + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000);
    if (days <= w.days)
      alert(
        db,
        owner,
        w,
        'due:' + w.due,
        w.category + ' · ' + w.due + (days < 0 ? ' 已到期' : days === 0 ? ' 今天到期' : '，还有 ' + days + ' 天'),
      );
  }
}
export function recordQuote(
  db: PersonalRecords,
  owner: string,
  watch: Watch,
  input: QuoteInput,
  source: Quote['source'],
) {
  if (watch.type !== '商品' || watch.sku !== input.sku || watch.currency !== input.currency)
    throw failure('商品规格或币种不一致，已保留上次记录。');
  const date = stamp(watch.checkedAt),
    value: Quote = {...input, id: randomUUID(), watchId: watch.id, date, source};
  const total = input.price !== null && input.shipping !== null ? input.price + input.shipping : null;
  // Conditional coupons or membership quotes are recorded, but do not establish an unconditional target price.
  const price =
    input.stock === '无货'
      ? false
      : watch.target !== null && total !== null && !input.condition
        ? total <= watch.target
        : null;
  const stock = input.stock === '未知' ? null : input.stock === '有货';
  if (price === true && !watch.priceMatch)
    alert(
      db,
      owner,
      watch,
      'price:' + value.id,
      '已确认含运费 ' + formatMoney(total!, input.currency) + '，达到目标价。',
    );
  if (watch.restock && stock === true && !watch.stockMatch)
    alert(db, owner, watch, 'stock:' + value.id, '该规格当前有货。');
  db.put(owner, 'quote', value.id, date.slice(0, 10), watch.title, value);
  const next = {
    ...watch,
    latest: value,
    checkedAt: date,
    issue: '',
    nextAt: new Date(Date.now() + Number(watch.interval) * 60000).toISOString(),
    priceMatch: price ?? watch.priceMatch,
    stockMatch: stock ?? watch.stockMatch,
  };
  db.put(owner, 'watch', watch.id, '', watch.title, next);
}
export function saveReminder(
  db: PersonalRecords,
  owner: string,
  change: z.infer<typeof reminderChange>,
  canUseHost: boolean,
) {
  const result = counts();
  if (change.kind === 'read') {
    const a = db.get<Alert>(owner, 'alert', change.id);
    if (a) db.put(owner, 'alert', a.id, a.date.slice(0, 10), a.title, {...a, read: true});
    result.updated++;
    return result;
  }
  const id = change.kind === 'watch' ? change.watch.id : change.id,
    old = db.get<Watch>(owner, 'watch', id);
  db.checkRevision(old, change.revision);
  if (change.kind === 'watch') {
    const w = change.watch;
    if (old && old.type !== w.type) throw failure('已有提醒的类型不能变更。');
    if (w.type === '商品') {
      if (!w.restock && w.target === null) throw failure('请设置目标价或开启到货提醒。', 400);
      const product = officialProduct(w.url);
      if (
        w.automatic &&
        (!canUseHost ||
          !product ||
          (product.site !== 'jd' && !new URL(product.url).searchParams.has('skuId')) ||
          w.sku !== product.sku ||
          w.currency !== 'CNY')
      )
        throw failure('自动查价需要主机账号、带确定规格的京东或淘宝商品链接和人民币目标价。', 400);
    }
    const same =
      old?.type === '商品' &&
      w.type === '商品' &&
      old.url === w.url &&
      old.sku === w.sku &&
      old.currency === w.currency;
    const value: Watch = {
      ...w,
      paused: old?.paused ?? false,
      modified: stamp(old?.modified),
      checkedAt: same ? old.checkedAt : '',
      latest: same ? old.latest : undefined,
      issue: '',
      nextAt: '',
      priceMatch: same && old.target === w.target ? old.priceMatch : false,
      stockMatch: same && old.restock === w.restock ? old.stockMatch : false,
    };
    db.put(owner, 'watch', id, w.type === '到期' ? w.due : '', w.title, value);
    checkDates(db, owner);
    old ? result.updated++ : result.added++;
    return result;
  }
  if (!old) throw failure('没有找到这条提醒。', 404);
  if (change.kind === 'remove') {
    db.remove(owner, 'watch', id);
    for (const kind of ['quote', 'alert'])
      db.db
        .prepare("DELETE FROM personal_records WHERE owner=? AND kind=? AND json_extract(body,'$.watchId')=?")
        .run(owner, kind, id);
  } else if (change.kind === 'pause') {
    db.put(owner, 'watch', id, old.type === '到期' ? old.due : '', old.title, {
      ...old,
      paused: change.paused,
      modified: stamp(old.modified),
    });
    checkDates(db, owner);
  } else {
    if (old.paused) throw failure('请先恢复这条提醒。');
    recordQuote(db, owner, old, change.quote, '手记');
  }
  result.updated++;
  return result;
}
export function reminderPage(db: PersonalRecords, owner: string, q: PersonalQuery) {
  checkDates(db, owner);
  const all = db.all<Alert>(owner, 'alert').sort((a, b) => b.date.localeCompare(a.date));
  const items = db
    .all<Watch>(owner, 'watch')
    .sort(
      (a, b) =>
        Number(a.paused) - Number(b.paused) ||
        (a.type === '到期' ? a.due : '9999').localeCompare(b.type === '到期' ? b.due : '9999'),
    );
  const inbox = q.state === 'unread' ? all.filter((a) => !a.read) : all;
  const history = q.id
    ? db
        .all<Quote>(owner, 'quote')
        .filter((v) => v.watchId === q.id)
        .sort((a, b) => b.date.localeCompare(a.date))
    : [];
  const offset = Number(q.offset ?? 0),
    historyOffset = Number(q.historyOffset ?? 0);
  return {
    items,
    alerts: inbox.slice(offset, offset + 40),
    alertCount: inbox.length,
    unread: all.filter((a) => !a.read).length,
    today: localDay(),
    quotes: history.slice(historyOffset, historyOffset + 40),
    quoteCount: history.length,
  };
}
