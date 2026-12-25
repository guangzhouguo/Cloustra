import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {ChangeResult, Claim, Expense, YearCaption} from '../../shared/personal/domain.js';
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export const failure = (message: string, status = 409) => Object.assign(Error(message), {status});
export const counts = (): ChangeResult => ({added: 0, updated: 0, unchanged: 0});
export const stamp = (previous = '') => new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
export class PersonalRecords {
  constructor(readonly db: DatabaseSync) {
    db.exec(
      [
        'CREATE TABLE IF NOT EXISTS personal_records(owner TEXT NOT NULL,kind TEXT NOT NULL,id TEXT NOT NULL,day TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(owner,kind,id))',
        'CREATE INDEX IF NOT EXISTS personal_day ON personal_records(owner,kind,day,id)',
        'CREATE TABLE IF NOT EXISTS personal_requests(owner TEXT NOT NULL,id TEXT NOT NULL,signature TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(owner,id))',
        'CREATE TABLE IF NOT EXISTS personal_blobs(owner TEXT NOT NULL,hash TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(owner,hash))',
        'CREATE TABLE IF NOT EXISTS personal_parts(owner TEXT NOT NULL,hash TEXT NOT NULL,part INTEGER NOT NULL,size INTEGER NOT NULL,data BLOB NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(owner,hash,part))',
      ].join(';'),
    );
  }
  get<T>(owner: string, kind: string, id: string): T | undefined {
    const row = this.db
      .prepare('SELECT body FROM personal_records WHERE owner=? AND kind=? AND id=?')
      .get(owner, kind, id);
    return row ? (JSON.parse(String(row.body)) as T) : undefined;
  }
  all<T>(owner: string, kind: string): T[] {
    return this.db
      .prepare('SELECT body FROM personal_records WHERE owner=? AND kind=? ORDER BY day DESC,id')
      .all(owner, kind)
      .map((row) => JSON.parse(String(row.body)) as T);
  }
  put(owner: string, kind: string, id: string, day: string, title: string, value: unknown) {
    this.db
      .prepare(
        'INSERT INTO personal_records VALUES(?,?,?,?,?,?) ON CONFLICT(owner,kind,id) DO UPDATE SET day=excluded.day,title=excluded.title,body=excluded.body',
      )
      .run(owner, kind, id, day, title, JSON.stringify(value));
  }
  remove(owner: string, kind: string, id: string) {
    this.db.prepare('DELETE FROM personal_records WHERE owner=? AND kind=? AND id=?').run(owner, kind, id);
  }
  checkRevision(item: {modified: string} | undefined, revision: string) {
    if ((item?.modified ?? '') !== revision) throw failure('这条记录已在其他设备更改，请刷新后重新保存。');
  }
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  once<T>(owner: string, id: string, payload: unknown, fn: () => T) {
    const signature = digest(JSON.stringify(payload));
    return this.transaction(() => {
      const old = this.db
        .prepare('SELECT signature,result FROM personal_requests WHERE owner=? AND id=?')
        .get(owner, id);
      if (old) {
        if (old.signature !== signature) throw failure('同一个操作编号不能用于不同的内容。');
        return JSON.parse(String(old.result)) as T;
      }
      const result = fn();
      this.db
        .prepare('INSERT INTO personal_requests VALUES(?,?,?,?)')
        .run(owner, id, signature, JSON.stringify(result));
      return result;
    });
  }
}
export function bindPersonal(db: DatabaseSync, owner: string, trips?: Map<string, string>) {
  if (trips) {
    const rows = db.prepare("SELECT id,body FROM personal_records WHERE owner='local' AND kind='claim'").all();
    for (const row of rows) {
      const claim: Claim = JSON.parse(String(row.body));
      if (claim.tripId) {
        claim.tripId = trips.get(claim.tripId) ?? '';
        db.prepare("UPDATE personal_records SET body=? WHERE owner='local' AND kind='claim' AND id=?").run(
          JSON.stringify(claim),
          row.id,
        );
      }
    }
  }
  // A phone may have already saved the same order or curated the same year before first host binding.
  const localOrders = db
    .prepare(
      "SELECT a.id,a.body AS a,b.body AS b FROM personal_records a JOIN personal_records b ON b.owner=? AND b.kind=a.kind AND b.id=a.id WHERE a.owner='local' AND a.kind='order'",
    )
    .all(owner);
  const update = db.prepare('UPDATE personal_records SET day=?,title=?,body=? WHERE owner=? AND kind=? AND id=?');
  for (const row of localOrders) {
    const local: Expense = JSON.parse(String(row.a)),
      account: Expense = JSON.parse(String(row.b));
    const [latest, prior] = local.modified > account.modified ? [local, account] : [account, local];
    const combined = {...latest};
    if (latest.currency === prior.currency) {
      combined.paid ??= prior.paid;
      combined.refunded ??= prior.refunded;
      combined.evidence ||= prior.evidence;
      combined.url ||= prior.url;
      combined.merchant ||= prior.merchant;
    }
    if (!latest.categoryEdited && prior.categoryEdited) {
      combined.categoryEdited = true;
      combined.category = prior.category;
    }
    combined.note ||= prior.note;
    update.run(combined.day, combined.title, JSON.stringify(combined), owner, 'order', row.id);
  }
  type Selection = {ids: string[]; captions: YearCaption[]; modified: string};
  for (const row of db.prepare("SELECT id,body FROM personal_records WHERE owner='local' AND kind='selection'").all()) {
    const local: Selection = JSON.parse(String(row.body)),
      mapped = (id: string) =>
        trips && id.startsWith('trip:') ? 'trip:' + (trips.get(id.slice(5)) ?? id.slice(5)) : id;
    local.ids = local.ids.map(mapped);
    local.captions = local.captions.map((c) => ({...c, id: mapped(c.id)}));
    const old = db
      .prepare("SELECT body FROM personal_records WHERE owner=? AND kind='selection' AND id=?")
      .get(owner, row.id);
    if (old) {
      const dest: Selection = JSON.parse(String(old.body));
      const [first, second] = local.modified > dest.modified ? [local, dest] : [dest, local];
      const result = {
        ids: [...new Set([...first.ids, ...second.ids])],
        captions: [...new Map([...second.captions, ...first.captions].map((c) => [c.id, c])).values()],
        modified: stamp(first.modified),
      };
      update.run('', row.id, JSON.stringify(result), owner, 'selection', row.id);
    } else update.run('', row.id, JSON.stringify(local), 'local', 'selection', row.id);
  }
  for (const [table, columns] of [
    ['personal_records', 'kind,id,day,title,body'],
    ['personal_requests', 'id,signature,result'],
    ['personal_blobs', 'hash,data'],
    ['personal_parts', 'hash,part,size,data,at'],
  ]) {
    db.prepare(
      'INSERT OR IGNORE INTO ' + table + ' SELECT ?,' + columns + ' FROM ' + table + " WHERE owner='local'",
    ).run(owner);
    db.prepare('DELETE FROM ' + table + " WHERE owner='local'").run();
  }
}
