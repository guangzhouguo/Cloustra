import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {ChromeBrowserBackend} from '../browser/chrome/source.js';
import {CHROME_LIMITS, type ChromeSnapshot} from '../../shared/chrome-browser.js';
import {officialProduct, type Watch} from '../../shared/personal/domain.js';
import {readProduct} from '../../shared/personal/web-source.js';
import {PersonalRecords, failure} from './records.js';
import {checkDates, recordQuote} from './reminders.js';

export class PersonalMonitor {
  private readonly abort = new AbortController();
  private started = false;
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private pending = new Map<string, Promise<void>>();
  constructor(
    private records: () => PersonalRecords,
    private owner: () => string,
    private browser?: ChromeBrowserBackend,
    private deliver?: (owner: string) => void,
  ) {}
  start() {
    if (this.started || this.abort.signal.aborted) return;
    this.started = true;
    this.tick();
  }
  private tick() {
    if (this.running || this.abort.signal.aborted) return;
    this.running = this.scan()
      .then(() => this.reschedule())
      .catch(() => this.wakeAfter(60000))
      .finally(() => {
        this.running = undefined;
      });
  }
  private wakeAfter(ms: number) {
    if (this.abort.signal.aborted) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.tick(), ms);
    this.timer.unref();
  }
  /** A saved reminder or completed scan determines the next wake-up. */
  reschedule() {
    if (!this.started || this.abort.signal.aborted) return;
    clearTimeout(this.timer);
    const rows = this.records().db
      .prepare("SELECT owner,body FROM personal_records WHERE kind='watch' AND json_extract(body,'$.paused')=0")
      .all();
    const now = Date.now();
    let next = Infinity;
    let host: string | undefined;
    for (const row of rows) {
      const watch: Watch = JSON.parse(String(row.body));
      if (watch.type === '到期') {
        const due = new Date(watch.due + 'T00:00:00');
        due.setDate(due.getDate() - watch.days);
        if (due.getTime() > now) next = Math.min(next, due.getTime());
      } else if (this.browser && watch.automatic) {
        host ??= this.owner();
        if (host === row.owner) next = Math.min(next, Math.max(now + 60000, Date.parse(watch.nextAt) || 0));
      }
    }
    // Re-evaluate distant dates against the local calendar after timezone changes.
    if (Number.isFinite(next)) this.wakeAfter(Math.min(next - now, 86400000));
  }
  private async scan() {
    const db = this.records();
    const owners = db.db.prepare("SELECT DISTINCT owner FROM personal_records WHERE kind='watch'").all();
    for (const r of owners) {
      const owner = String(r.owner);
      checkDates(db, owner);
      this.deliver?.(owner);
    }
    if (!owners.length || !this.browser) return;
    const host = this.owner(),
      now = new Date().toISOString();
    for (const watch of db
      .all<Watch>(host, 'watch')
      .filter((w) => w.type === '商品' && w.automatic && !w.paused && w.nextAt <= now)
      .sort((a, b) => a.nextAt.localeCompare(b.nextAt))
      .slice(0, 3)) {
      this.abort.signal.throwIfAborted();
      await this.check(host, watch.id).catch(() => {});
    }
  }
  async check(owner: string, id: string) {
    this.abort.signal.throwIfAborted();
    if (!this.browser || owner !== this.owner()) throw failure('请在所选主机的所有者账号下检查价格。', 403);
    const key = JSON.stringify([owner, id]),
      old = this.pending.get(key);
    if (old) return old;
    const run = this.read(owner, id, this.browser).finally(() => this.pending.delete(key));
    this.pending.set(key, run);
    return run;
  }
  private async read(owner: string, id: string, b: ChromeBrowserBackend) {
    const db = this.records(),
      watch = db.get<Watch>(owner, 'watch', id);
    if (watch?.type !== '商品' || watch.paused) throw failure('请先恢复商品提醒。');
    const signal = this.abort.signal,
      actor = {kind: 'local'} as const;
    const guard = () => {
      signal.throwIfAborted();
      const current = db.get<Watch>(owner, 'watch', id);
      if (owner !== this.owner() || !current || current.paused || current.modified !== watch.modified)
        throw failure('提醒归属或规格已变化。');
    };
    const product = officialProduct(watch.url);
    if (product?.sku !== watch.sku || watch.currency !== 'CNY') throw failure('这个商品需要从对应规格页手动记录报价。');
    let tabId = '',
      lease = '',
      issue = '网页尚未返回可核对的报价。';
    try {
      guard();
      const tab = await b.open(actor, {url: product.url, requestId: randomUUID()}, guard);
      tabId = tab.tabId;
      lease = tab.leaseId ?? '';
      for (let i = 0; i < 15; i++) {
        guard();
        const t = (await b.list(actor, guard)).tabs.find((t) => t.tabId === tabId);
        if (!t || !lease || t.leaseId !== lease || (t.interaction && !t.interaction.isController))
          throw failure('查价标签的控制权已变化。');
        if (!t.loading && t.url !== 'about:blank') {
          const scope = {tabId, leaseId: lease, documentId: t.documentId};
          const first = await b.snapshot(actor, scope, guard);
          let part = first,
            bytes = 0;
          const chunks: Buffer[] = [];
          for (let n = 0; ; n++) {
            guard();
            if (
              part.documentId !== t.documentId ||
              part.revision !== first.revision ||
              part.snapshotId !== first.snapshotId ||
              n > 255
            )
              throw failure('商品页发生变化。');
            const block = Buffer.from(part.data, 'base64');
            bytes += block.length;
            if (bytes > CHROME_LIMITS.snapshotBytes) throw failure('商品页面过大。');
            chunks.push(block);
            if (part.cursor === undefined) break;
            if (part.cursor !== n + 1) throw failure('商品页分块发生变化。');
            part = await b.snapshot(actor, {...scope, snapshotId: first.snapshotId, cursor: part.cursor}, guard);
          }
          const doc = JSON.parse(Buffer.concat(chunks).toString()) as ChromeSnapshot;
          if (doc.documentId !== t.documentId || doc.revision !== first.revision || doc.url !== t.url)
            throw failure('商品页已切换。');
          let quote;
          try {
            quote = readProduct(doc, watch.url, watch.sku);
          } catch (error) {
            issue = error instanceof Error ? error.message : issue;
            if (/验证|登录|规格/.test(issue)) throw failure(issue);
          }
          if (quote) {
            guard();
            const current = db.get<Watch>(owner, 'watch', id)!;
            db.transaction(() => recordQuote(db, owner, current, quote, '网页'));
            this.deliver?.(owner);
            return;
          }
        }
        await delay(600, undefined, {signal});
      }
      throw failure(issue);
    } catch (error) {
      if (!signal.aborted && this.owner() === owner) {
        const current = db.get<Watch>(owner, 'watch', id);
        if (current?.modified === watch.modified)
          db.put(owner, 'watch', id, '', current.title, {
            ...current,
            issue: error instanceof Error ? error.message.slice(0, 200) : issue,
            checkedAt: new Date().toISOString(),
            nextAt: new Date(Date.now() + Number(watch.interval) * 60000).toISOString(),
          });
      }
      throw error;
    } finally {
      if (tabId)
        try {
          const list = await b.list(actor);
          const t = list.tabs.find(
            (t) => t.tabId === tabId && t.leaseId === lease && (!t.interaction || t.interaction.isController),
          );
          if (t) await b.closeTab(actor, {tabId, requestId: randomUUID()});
        } catch {}
    }
  }
  async close() {
    clearTimeout(this.timer);
    this.abort.abort();
    await Promise.allSettled([this.running, ...this.pending.values()]);
  }
}
