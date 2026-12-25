import type {z} from 'zod';
import {
  type Claim,
  type ledgerChange,
  type Currency,
  type Expense,
  type MoneyTotal,
  type OrderInput,
  type PersonalQuery,
  type Refund,
  type RepeatExpense,
} from '../../shared/personal/domain.js';
import {PersonalRecords, counts, digest, failure, stamp} from './records.js';

type StoredOrder = OrderInput & {id: string; modified: string; note: string; categoryEdited: boolean; manual?: boolean};
export const orderId = (platform: string, reference: string) => digest(JSON.stringify([platform, reference]));
export function saveLedger(db: PersonalRecords, owner: string, change: z.infer<typeof ledgerChange>) {
  const result = counts();
  if (change.kind === 'manual') {
    const item = change.item,
      key = orderId(item.platform, item.reference),
      old = db.get<StoredOrder>(owner, 'order', key);
    if ((change.id && change.id !== key) || (old && !change.id))
      throw failure('这个平台的订单号已经存在，或原订单标识已变化。');
    if (change.id && (!old?.manual || old.currency !== item.currency)) throw failure('请选择可编辑的同币种手记。');
    db.checkRevision(old, change.revision);
    db.put(owner, 'order', key, item.day, item.title, {
      ...item,
      id: key,
      manual: true,
      categoryEdited: true,
      note: old?.note ?? '',
      modified: stamp(old?.modified),
    });
    return {...result, added: old ? 0 : 1, updated: old ? 1 : 0};
  }
  if (change.kind === 'remove-manual') {
    const old = db.get<StoredOrder>(owner, 'order', change.id);
    if (!old?.manual) throw failure('只有手记可以从这里删除。');
    db.checkRevision(old, change.revision);
    if (
      db.all<Claim>(owner, 'claim').some((c) => c.orders.includes(old.id)) ||
      db.get(owner, 'duplicate', old.id) ||
      db.all<{primary: string}>(owner, 'duplicate').some((d) => d.primary === old.id)
    )
      throw failure('请先解除这笔费用与报销夹或其他订单的关联。');
    for (const row of db.db
      .prepare(
        "SELECT id FROM personal_records WHERE owner=? AND kind='refund-link' AND json_extract(body,'$.order')=?",
      )
      .all(owner, old.id))
      db.remove(owner, 'refund-link', String(row.id));
    db.remove(owner, 'order', old.id);
    result.updated++;
    return result;
  }
  if (change.kind === 'link-refund') {
    const r = change.refund,
      key = digest(JSON.stringify([r.platform, r.reference, r.refundId]));
    const old = db.get<Refund>(owner, 'refund', key),
      order = db.get<StoredOrder>(owner, 'order', change.order);
    if (!old || !order || JSON.stringify(old) !== JSON.stringify(r) || order.currency !== r.currency)
      throw failure('退款资料或所选订单已变化。');
    if (db.get(owner, 'refund-link', key)) throw failure('这条退款已关联。');
    db.put(owner, 'refund-link', key, '', '', {order: change.order});
    result.updated++;
    return result;
  }
  if (change.kind === 'duplicate') {
    const o = db.get<StoredOrder>(owner, 'order', change.id);
    if (!o) throw failure('没有找到这笔订单。');
    db.checkRevision(o, change.revision);
    if (change.primary) {
      const primary = db.get<StoredOrder>(owner, 'order', change.primary);
      if (
        !primary ||
        o.id === primary.id ||
        o.currency !== primary.currency ||
        o.paid === null ||
        o.paid !== primary.paid ||
        db.get(owner, 'duplicate', primary.id) ||
        db.all<{primary: string}>(owner, 'duplicate').some((link) => link.primary === o.id)
      )
        throw failure('请选择同一币种、相同实付的独立订单。');
      db.put(owner, 'duplicate', o.id, '', '', {primary: primary.id});
    } else db.remove(owner, 'duplicate', o.id);
    db.put(owner, 'order', o.id, o.day, o.title, {...o, modified: stamp(o.modified)});
    result.updated++;
    return result;
  }
  if (change.kind === 'classify') {
    const old = db.get<StoredOrder>(owner, 'order', change.id);
    if (!old) throw failure('这笔订单已移除。', 404);
    db.checkRevision(old, change.revision);
    db.put(owner, 'order', old.id, old.day, old.title, {
      ...old,
      category: change.category,
      note: change.note,
      categoryEdited: true,
      modified: stamp(old.modified),
    });
    result.updated++;
    return result;
  }
  if (change.kind === 'refunds') {
    for (const row of change.items) {
      const id = digest(JSON.stringify([row.platform, row.reference, row.refundId])),
        old = db.get<Refund>(owner, 'refund', id);
      if (old && JSON.stringify(old) === JSON.stringify(row)) {
        result.unchanged++;
        continue;
      }
      db.put(owner, 'refund', id, row.day, row.reference, row);
      old ? result.updated++ : result.added++;
    }
    return result;
  }
  for (const row of change.items) {
    const id = orderId(row.platform, row.reference),
      old = db.get<StoredOrder>(owner, 'order', id);
    if (old && row.currency !== old.currency) throw failure('同一订单的币种发生变化，请核对来源。');
    const next: StoredOrder = {
      ...row,
      id,
      paid: row.paid ?? old?.paid ?? null,
      refunded: row.refunded ?? old?.refunded ?? null,
      merchant: row.merchant || old?.merchant || '',
      url: row.url || old?.url || '',
      evidence: row.evidence || old?.evidence || '',
      status: row.status || old?.status || '',
      category: old?.categoryEdited ? old.category : row.category,
      note: old?.note ?? '',
      categoryEdited: old?.categoryEdited ?? false,
      modified: old?.modified ?? '',
    };
    if (old && JSON.stringify(next) === JSON.stringify(old)) {
      result.unchanged++;
      continue;
    }
    next.modified = stamp(old?.modified);
    db.put(owner, 'order', id, next.day, next.title, next);
    old ? result.updated++ : result.added++;
  }
  return result;
}
export function expenses(db: PersonalRecords, owner: string) {
  const refunds = new Map<string, Refund[]>();
  for (const r of db.all<Refund>(owner, 'refund')) {
    const key = digest(JSON.stringify([r.platform, r.reference, r.refundId])),
      id = db.get<{order: string}>(owner, 'refund-link', key)?.order ?? orderId(r.platform, r.reference),
      prior = refunds.get(id) ?? [];
    prior.push(r);
    refunds.set(id, prior);
  }
  const items = db.all<StoredOrder>(owner, 'order').map((o): Expense => {
    const related = refunds.get(o.id) ?? [],
      same = related.filter((r) => r.currency === o.currency),
      unmatched = related.filter((r) => r.currency !== o.currency);
    if (unmatched.length) refunds.set(o.id, unmatched);
    else refunds.delete(o.id);
    const events = same.reduce((sum, r) => sum + r.amount, 0);
    const confirmed = o.refunded === null && !same.length ? null : Math.max(o.refunded ?? 0, events);
    const review =
      o.paid === null ||
      unmatched.length > 0 ||
      (o.paid !== null && confirmed !== null && confirmed > o.paid) ||
      (confirmed === null && /退[款货]|售后/.test(o.status));
    return {
      ...o,
      refunds: same,
      confirmedRefund: confirmed,
      net: review || o.paid === null ? null : o.paid - (confirmed ?? 0),
      review,
    };
  });
  const byId = new Map(items.map((o) => [o.id, o]));
  for (const row of db.db
    .prepare("SELECT id,body FROM personal_records WHERE owner=? AND kind='duplicate'")
    .all(owner)) {
    const secondary = byId.get(String(row.id)),
      primary = byId.get(JSON.parse(String(row.body)).primary);
    if (!secondary || !primary || primary.paid !== secondary.paid || primary.currency !== secondary.currency) continue;
    secondary.duplicateOf = primary.id;
    if (secondary.confirmedRefund !== null)
      primary.confirmedRefund = Math.max(primary.confirmedRefund ?? 0, secondary.confirmedRefund);
    primary.review = primary.review || secondary.review;
    primary.net = primary.review || primary.paid === null ? null : primary.paid - (primary.confirmedRefund ?? 0);
  }
  return {items, unmatched: [...refunds.values()].flat()};
}
export function totals(rows: Expense[]): MoneyTotal[] {
  const by = new Map<Currency, MoneyTotal>();
  for (const o of rows) {
    if (o.duplicateOf) continue;
    const t = by.get(o.currency) ?? {currency: o.currency, paid: 0, refund: 0, net: 0, count: 0, unknown: 0};
    t.paid += o.paid ?? 0;
    t.refund += o.confirmedRefund ?? 0;
    t.net += o.net ?? 0;
    t.count++;
    if (o.review) t.unknown++;
    by.set(o.currency, t);
  }
  return [...by.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}
function repeated(rows: Expense[]): RepeatExpense[] {
  const groups = new Map<string, Expense[]>();
  for (const o of rows) {
    if (
      o.duplicateOf ||
      !o.merchant ||
      o.review ||
      o.paid === null ||
      o.paid <= 0 ||
      o.confirmedRefund ||
      /取消|失败|关闭|未付/.test(o.status)
    )
      continue;
    const key = JSON.stringify([o.merchant, o.currency, o.paid]);
    const group = groups.get(key) ?? [];
    group.push(o);
    groups.set(key, group);
  }
  const result: RepeatExpense[] = [];
  for (const group of groups.values()) {
    const months = [...new Set(group.map((o) => o.day.slice(0, 7)))].sort();
    const ordinal = (m: string) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5));
    if (!months.some((m, i) => i >= 2 && ordinal(m) - ordinal(months[i - 2]) === 2)) continue;
    const [first] = group;
    result.push({
      merchant: first.merchant,
      currency: first.currency,
      amount: first.paid!,
      months,
      ids: group.map((o) => o.id),
    });
  }
  return result.sort((a, b) => b.months.length - a.months.length);
}
export function ledgerPage(db: PersonalRecords, owner: string, q: PersonalQuery) {
  const {items, unmatched} = expenses(db, owner),
    search = q.q?.toLocaleLowerCase().split(/\s+/).filter(Boolean) ?? [];
  const filtered = items.filter(
    (o) =>
      (!q.id || o.id === q.id) &&
      (!q.month || o.day.startsWith(q.month)) &&
      (!q.year || o.day.startsWith(q.year)) &&
      (!q.category || o.category === q.category) &&
      (!q.platform || o.platform === q.platform) &&
      (!q.state || (q.state === '待核对' ? o.review : q.state === '有退款' ? !!o.confirmedRefund : true)) &&
      search.every((t) => [o.title, o.merchant, o.reference, o.note].join(' ').toLocaleLowerCase().includes(t)),
  );
  if (q.sort === 'amount')
    filtered.sort(
      (a, b) =>
        a.currency.localeCompare(b.currency) ||
        (b.net ?? -Infinity) - (a.net ?? -Infinity) ||
        b.day.localeCompare(a.day),
    );
  if (q.sort === 'old') filtered.reverse();
  const candidates = new Map<string, Expense>(),
    possibleDuplicates: {id: string; primary: string; title: string; other: string}[] = [];
  for (const o of items) {
    if (o.duplicateOf || o.paid === null || o.paid <= 0 || !o.merchant) continue;
    const key = JSON.stringify([o.day, o.currency, o.paid, o.merchant.trim().toLowerCase()]),
      other = candidates.get(key);
    if (other && other.platform !== o.platform && possibleDuplicates.length < 60)
      possibleDuplicates.push({
        id: o.id,
        primary: other.id,
        title: o.platform + ' · ' + o.title,
        other: other.platform + ' · ' + other.title,
      });
    else if (!other) candidates.set(key, o);
  }
  const offset = Number(q.offset ?? 0);
  return {
    items: filtered.slice(offset, offset + 40),
    matches: filtered.length,
    platforms: [...new Set(items.map((o) => o.platform))].sort(),
    months: [...new Set(items.map((o) => o.day.slice(0, 7)))],
    totals: totals(filtered),
    possibleDuplicates,
    recurring: repeated(items).slice(0, 24),
    unmatched: unmatched.slice(0, 100),
  };
}
