import type {z} from 'zod';
import {unzipSync} from 'fflate';
import {
  type Claim,
  type ClaimSummary,
  type Invoice,
  type FileMeta,
  type claimChange,
  type PersonalQuery,
} from '../../shared/personal/domain.js';
import type {TripEntry} from '../../shared/itinerary.js';
import {PersonalRecords, counts, digest, failure, stamp} from './records.js';
import {expenses, totals} from './ledger.js';
export const blockBytes = 48 * 1024;
export function putPart(db: PersonalRecords, owner: string, hash: string, size: number, index: number, base64: string) {
  const bytes = Buffer.from(base64, 'base64'),
    expected = Math.min(blockBytes, size - index * blockBytes);
  if (expected <= 0 || bytes.length !== expected || bytes.toString('base64') !== base64)
    throw failure('票据分块不完整。', 400);
  if (db.db.prepare('SELECT 1 FROM personal_blobs WHERE owner=? AND hash=? AND length(data)=?').get(owner, hash, size))
    return {complete: true};
  db.db.prepare('DELETE FROM personal_parts WHERE at<?').run(Date.now() - 48 * 3600000);
  const existing = db.db
    .prepare('SELECT size,data FROM personal_parts WHERE owner=? AND hash=? AND part=?')
    .get(owner, hash, index);
  if (existing) {
    if (existing.size !== size || !(existing.data instanceof Uint8Array) || !bytes.equals(existing.data))
      throw failure('同一票据分块内容不一致。');
  } else {
    const sum = db.db
      .prepare('SELECT COALESCE(sum(length(data)),0) AS bytes FROM personal_parts WHERE owner=?')
      .get(owner);
    if (Number(sum?.bytes) + bytes.length > 96 * 1024 * 1024)
      throw failure('正在上传的票据总量过大，请先保存已有票据。', 413);
    db.db.prepare('INSERT INTO personal_parts VALUES(?,?,?,?,?,?)').run(owner, hash, index, size, bytes, Date.now());
  }
  return {complete: false};
}
function matchesFormat(b: Buffer, file: FileMeta) {
  switch (file.mime) {
    case 'application/pdf':
      return b.subarray(0, 5).toString('ascii') === '%PDF-';
    case 'image/jpeg':
      return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case 'image/png':
      return b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case 'application/ofd': {
      let found = false;
      try {
        unzipSync(b, {
          filter: (entry) => {
            if (entry.name === 'OFD.xml') found = true;
            return false;
          },
        });
      } catch {
        return false;
      }
      return found;
    }
  }
}
function finishFile(db: PersonalRecords, owner: string, file: FileMeta) {
  const old = db.db.prepare('SELECT data FROM personal_blobs WHERE owner=? AND hash=?').get(owner, file.hash);
  if (old?.data instanceof Uint8Array) {
    if (old.data.length !== file.size || !matchesFormat(Buffer.from(old.data), file))
      throw failure('文件类型或长度不符。');
    return;
  }
  const parts = db.db
    .prepare('SELECT part,size,data FROM personal_parts WHERE owner=? AND hash=? ORDER BY part')
    .all(owner, file.hash);
  if (
    parts.length !== Math.ceil(file.size / blockBytes) ||
    parts.some((p, i) => p.part !== i || p.size !== file.size || !(p.data instanceof Uint8Array))
  )
    throw failure('票据尚未传完，请重新选择同一文件。');
  const bytes = Buffer.concat(parts.map((p) => p.data as Uint8Array));
  if (bytes.length !== file.size || digest(bytes) !== file.hash || !matchesFormat(bytes, file))
    throw failure('票据文件校验未通过，请核对文件格式。');
  db.db.prepare('INSERT INTO personal_blobs VALUES(?,?,?)').run(owner, file.hash, bytes);
  db.db.prepare('DELETE FROM personal_parts WHERE owner=? AND hash=?').run(owner, file.hash);
}
export function readPart(db: PersonalRecords, owner: string, hash: string, part: number) {
  if (
    !db.db
      .prepare(
        "SELECT 1 FROM personal_records WHERE owner=? AND kind='invoice' AND json_extract(body,'$.file.hash')=? LIMIT 1",
      )
      .get(owner, hash)
  )
    throw failure('此档案中没有这张票据。', 404);
  const row = db.db
    .prepare('SELECT length(data) AS size,substr(data,?,?) AS block FROM personal_blobs WHERE owner=? AND hash=?')
    .get(part * blockBytes + 1, blockBytes, owner, hash);
  if (!row || !(row.block instanceof Uint8Array) || !row.block.length) throw failure('票据分块不存在。', 404);
  return {data: Buffer.from(row.block).toString('base64'), size: Number(row.size)};
}
function collectFile(db: PersonalRecords, owner: string, file: FileMeta | null | undefined) {
  if (file)
    db.db
      .prepare(
        "DELETE FROM personal_blobs WHERE owner=? AND hash=? AND NOT EXISTS(SELECT 1 FROM personal_records WHERE owner=? AND kind='invoice' AND json_extract(body,'$.file.hash')=?)",
      )
      .run(owner, file.hash, owner, file.hash);
}
export function saveClaim(db: PersonalRecords, owner: string, change: z.infer<typeof claimChange>, trips: TripEntry[]) {
  const result = counts();
  if (change.kind === 'claim') {
    const v = change.value,
      old = db.get<Claim>(owner, 'claim', v.id);
    db.checkRevision(old, change.revision);
    if (v.tripId && !trips.some((t) => t.id === v.tripId)) throw failure('关联行程不存在。');
    const orders = [...new Set(v.orders)];
    if (orders.some((id) => !db.get(owner, 'order', id))) throw failure('有关联费用已失效。');
    if (
      old &&
      db.all<Invoice>(owner, 'invoice').some((i) => i.claimId === old.id && i.orders.some((id) => !orders.includes(id)))
    )
      throw failure('请先调整票据的关联费用，再从报销夹移除此订单。');
    db.put(owner, 'claim', v.id, '', v.title, {...v, orders, modified: stamp(old?.modified)});
    old ? result.updated++ : result.added++;
    return result;
  }
  if (change.kind === 'invoice') {
    const v = change.value,
      claim = db.get<Claim>(owner, 'claim', v.claimId),
      old = db.get<Invoice>(owner, 'invoice', v.id);
    db.checkRevision(old, change.revision);
    if (!claim || (old && old.claimId !== v.claimId)) throw failure('报销夹已变化。');
    if (v.orders.some((id) => !claim.orders.includes(id))) throw failure('请先将这些费用加入报销夹。');
    if (!v.file && !v.number) throw failure('请提供票号或票据原件。', 400);
    if (v.file) finishFile(db, owner, v.file);
    db.put(owner, 'invoice', v.id, v.day, v.number, {
      ...v,
      orders: [...new Set(v.orders)],
      modified: stamp(old?.modified),
    });
    collectFile(db, owner, old?.file);
    old ? result.updated++ : result.added++;
    return result;
  }
  if (change.kind === 'remove-invoice') {
    const old = db.get<Invoice>(owner, 'invoice', change.id);
    db.checkRevision(old, change.revision);
    db.remove(owner, 'invoice', change.id);
    collectFile(db, owner, old?.file);
    result.updated++;
    return result;
  }
  const old = db.get<Claim>(owner, 'claim', change.id);
  db.checkRevision(old, change.revision);
  if (db.all<Invoice>(owner, 'invoice').some((i) => i.claimId === change.id)) throw failure('请先移除夹内票据。');
  db.remove(owner, 'claim', change.id);
  result.updated++;
  return result;
}
function markDuplicates(invoices: Invoice[]) {
  const keys = (i: Invoice) =>
    [i.file?.hash, i.number && 'n:' + i.number.trim().toUpperCase()].filter((v): v is string => !!v);
  const seen = new Map<string, number>();
  for (const i of invoices) for (const key of keys(i)) seen.set(key, (seen.get(key) ?? 0) + 1);
  return invoices.map((i) => ({...i, duplicate: keys(i).some((k) => seen.get(k)! > 1)}));
}
export function claimPage(db: PersonalRecords, owner: string, q: PersonalQuery, trips: TripEntry[]) {
  const orders = expenses(db, owner).items,
    docs = markDuplicates(db.all<Invoice>(owner, 'invoice'));
  const byId = new Map(orders.map((o) => [o.id, o]));
  const claims = db
    .all<Claim>(owner, 'claim')
    .map((claim): ClaimSummary => {
      const attached = docs.filter((d) => d.claimId === claim.id),
        linked = orders.filter((o) => claim.orders.includes(o.id));
      return {
        ...claim,
        invoices: attached.length,
        duplicates: attached.filter((d) => d.duplicate).length,
        missing: linked.filter((o) => !attached.some((d) => d.file && d.orders.includes(o.id))).length,
        totals: totals([...new Set(linked.map((o) => byId.get(o.duplicateOf ?? o.id)!))]),
      };
    })
    .sort((a, b) => b.modified.localeCompare(a.modified));
  const selected = claims.find((c) => c.id === q.id);
  return {
    items: claims,
    selected,
    expenses: selected ? orders.filter((o) => selected.orders.includes(o.id)) : [],
    invoices: selected ? docs.filter((i) => i.claimId === selected.id) : [],
    trips: trips.map(({id, title, start}) => ({id, title, start})),
  };
}
