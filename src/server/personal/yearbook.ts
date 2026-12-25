import {tripDate, type TripEntry} from '../../shared/itinerary.js';
import type {CollectionItem} from '../../shared/collections.js';
import {
  formatMoney,
  localDay,
  type MediaInput,
  type PersonalQuery,
  type YearEvent,
  type YearMonth,
  type YearCaption,
  type yearChange,
} from '../../shared/personal/domain.js';
import type {z} from 'zod';
import {PersonalRecords, counts, digest, stamp, failure} from './records.js';
import {expenses} from './ledger.js';
export function saveMedia(db: PersonalRecords, owner: string, items: MediaInput[]) {
  const result = counts();
  for (const row of items) {
    const id = digest(JSON.stringify([row.source, row.kind, row.reference]));
    const old = db.get<MediaInput>(owner, 'media', id);
    if (old && JSON.stringify(old) === JSON.stringify(row)) {
      result.unchanged++;
      continue;
    }
    db.put(owner, 'media', id, row.day, row.title, row);
    old ? result.updated++ : result.added++;
  }
  return result;
}
function normalizedDay(text: string) {
  const p = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/.exec(text);
  if (!p) return '';
  const day = [p[1], p[2].padStart(2, '0'), p[3].padStart(2, '0')].join('-');
  return tripDate(day) ? day : '';
}
export function sourceEvents(db: PersonalRecords, owner: string, trips: TripEntry[]) {
  const extra: YearEvent[] = [];
  let undated = 0;
  for (const t of trips) {
    if (!t.start) {
      undated++;
      continue;
    }
    extra.push({
      id: 'trip:' + t.id,
      kind: '行程',
      day: t.start,
      title: t.title,
      detail: [
        t.booking?.category,
        t.location,
        t.booking?.status,
        t.sourceId === 'ctrip' ? '携程行程' : t.sourceId === 'rail12306' ? '12306 行程' : '行程记录',
      ]
        .filter(Boolean)
        .join(' · '),
      url: '',
      proof: [
        t.booking?.sourceTitle,
        t.booking?.sourcePeriod,
        t.booking?.fileStatus,
        t.booking?.webTitle,
        t.booking?.webPeriod,
        t.booking?.webStatus,
        t.booking?.service,
        t.start,
        t.time,
        t.end,
        t.location,
      ].filter((v): v is string => !!v),
    });
  }
  for (const r of db.db.prepare('SELECT body FROM collection_entries WHERE owner=?').iterate(owner)) {
    const c: CollectionItem = JSON.parse(String(r.body));
    const saved = normalizedDay(c.savedDate),
      day = saved || c.addedAt.slice(0, 10);
    extra.push({
      id: 'collection:' + c.id,
      kind: '收藏',
      day,
      title: c.title,
      detail: [saved ? '原页收藏日期' : '云舱入库日期', c.topic, c.city].filter(Boolean).join(' · '),
      url: c.url,
      proof: [c.author, c.excerpt, c.savedDate, c.addedAt].filter(Boolean),
    });
  }
  for (const o of expenses(db, owner).items)
    if (!o.duplicateOf)
      extra.push({
        id: 'order:' + o.id,
        kind: '消费',
        day: o.day,
        title: o.title,
        detail: [
          o.platform,
          o.merchant,
          o.net === null ? '金额待核对' : '订单净额 ' + formatMoney(o.net, o.currency),
          o.status,
        ]
          .filter(Boolean)
          .join(' · '),
        url: o.url,
        proof: [
          o.platform + ' · ' + o.reference,
          o.evidence,
          ...o.refunds.map((r) => r.day + ' · ' + r.refundId + ' · ' + formatMoney(r.amount, r.currency)),
        ].filter(Boolean),
      });
  return {extra, undated};
}
function mediaEvent(id: string, m: MediaInput): YearEvent {
  return {
    id: 'media:' + id,
    kind: m.kind,
    day: m.day,
    title: m.title,
    detail: [m.source, m.creator, m.time].filter(Boolean).join(' · '),
    url: m.url,
    duration: m.duration,
    proof: [m.source, m.time || m.day, m.title, m.creator].filter(Boolean),
  };
}
export function resolveEvents(db: PersonalRecords, owner: string, year: string, ids: string[], extra: YearEvent[]) {
  const index = new Map(extra.map((e) => [e.id, e]));
  return [...new Set(ids)].flatMap((id) => {
    let row = index.get(id);
    if (!row && id.startsWith('media:')) {
      const m = db.get<MediaInput>(owner, 'media', id.slice(6));
      if (m) row = mediaEvent(id.slice(6), m);
    }
    return row?.day.startsWith(year + '-') ? [row] : [];
  });
}
type Selection = {ids: string[]; captions: YearCaption[]; modified: string};
export function saveYear(db: PersonalRecords, owner: string, change: z.infer<typeof yearChange>, trips: TripEntry[]) {
  if (change.kind === 'media') return saveMedia(db, owner, change.items);
  const old = db.get<Selection>(owner, 'selection', change.year);
  db.checkRevision(old, change.revision);
  const events = resolveEvents(db, owner, change.year, change.ids, sourceEvents(db, owner, trips).extra);
  if (events.length !== new Set(change.ids).size) throw failure('选集中的原始记录已变化，请刷新后重选。');
  if (
    change.captions.some(
      (c) => !events.some((e) => e.id === c.id && [e.title, e.detail].some((t) => t.includes(c.evidence))),
    )
  )
    throw failure('年鉴短句的引用已变化，请重新整理。');
  db.put(owner, 'selection', change.year, '', change.year, {
    ids: events.map((e) => e.id),
    captions: change.captions,
    modified: stamp(old?.modified),
  });
  return {added: old ? 0 : 1, updated: old ? 1 : 0, unchanged: 0};
}
export function yearPage(db: PersonalRecords, owner: string, q: PersonalQuery, trips: TripEntry[]) {
  const {extra, undated} = sourceEvents(db, owner, trips);
  const years = new Set(extra.map((e) => e.day.slice(0, 4)));
  for (const r of db.db
    .prepare("SELECT DISTINCT substr(day,1,4) AS y FROM personal_records WHERE owner=? AND kind='media'")
    .all(owner))
    years.add(String(r.y));
  const ordered = [...years].sort().reverse(),
    year = q.year ?? q.month?.slice(0, 4) ?? ordered[0] ?? localDay().slice(0, 4);
  const months: YearMonth[] = Array.from({length: 12}, (_, i) => ({
    month: year + '-' + String(i + 1).padStart(2, '0'),
    counts: {},
    listeningMs: 0,
  }));
  const add = (m: string, kind: YearEvent['kind'], count: number, duration = 0) => {
    const group = months[Number(m.slice(5, 7)) - 1];
    if (!group) return;
    group.counts[kind] = (group.counts[kind] ?? 0) + count;
    group.listeningMs += duration;
  };
  for (const e of extra) if (e.day.startsWith(year + '-')) add(e.day, e.kind, 1);
  for (const r of db.db
    .prepare(
      "SELECT substr(day,1,7) AS month,json_extract(body,'$.kind') AS type,count(*) AS n,sum(CASE WHEN json_extract(body,'$.kind')='音乐' THEN json_extract(body,'$.duration') ELSE 0 END) AS ms FROM personal_records WHERE owner=? AND kind='media' AND day>=? AND day<=? GROUP BY month,type",
    )
    .all(owner, year + '-01-01', year + '-12-31'))
    add(String(r.month), r.type as YearEvent['kind'], Number(r.n), Number(r.ms));
  const prefix = q.month ?? year,
    term = q.q?.toLocaleLowerCase() ?? '';
  const matchesEvent = (e: YearEvent) =>
    e.day.startsWith(prefix) &&
    (!q.category || e.kind === q.category) &&
    (!q.id || q.id === e.id) &&
    (!term || (e.title + ' ' + e.detail).toLocaleLowerCase().includes(term));
  const other = extra.filter(matchesEvent);
  const filters = ['owner=?', "kind='media'", 'day>=?', 'day<=?'],
    args: string[] = [owner, prefix + (q.month ? '-01' : '-01-01'), prefix + (q.month ? '-31' : '-12-31')];
  if (q.category) {
    filters.push("json_extract(body,'$.kind')=?");
    args.push(q.category);
  }
  if (q.id) {
    filters.push('id=?');
    args.push(q.id.startsWith('media:') ? q.id.slice(6) : '');
  }
  if (term) {
    filters.push("instr(lower(title||' '||json_extract(body,'$.creator')||' '||json_extract(body,'$.source')),?)>0");
    args.push(term);
  }
  const where = filters.join(' AND '),
    offset = Number(q.offset ?? 0),
    take = 40;
  const mediaCount = Number(db.db.prepare('SELECT count(*) AS n FROM personal_records WHERE ' + where).get(...args)?.n);
  // Only media that could intersect the requested page after merging other events are needed.
  const start = Math.max(0, offset - other.length),
    limit = offset + take - start;
  const music = db.db
    .prepare('SELECT id,body FROM personal_records WHERE ' + where + ' ORDER BY day DESC,id ASC LIMIT ? OFFSET ?')
    .all(...args, limit, start)
    .map((row) => {
      return mediaEvent(String(row.id), JSON.parse(String(row.body)));
    });
  const sorted = [...other, ...music].sort((a, b) => b.day.localeCompare(a.day) || a.id.localeCompare(b.id));
  const saved = db.get<Selection>(owner, 'selection', year);
  const selected = saved ? resolveEvents(db, owner, year, saved.ids, extra) : [];
  const selection = {
    items: selected.map(({proof, ...e}) => e),
    captions: (saved?.captions ?? []).filter((c) =>
      selected.some((e) => e.id === c.id && [e.title, e.detail].some((t) => t.includes(c.evidence))),
    ),
    modified: saved?.modified ?? '',
  };
  return {
    year,
    years: ordered,
    selection,
    months,
    items: sorted.slice(offset - start, offset - start + take),
    matches: mediaCount + other.length,
    undated,
  };
}
