import {afterEach, expect, it, vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {unzipSync, strFromU8} from 'fflate';
import {ItineraryStore, itineraryHandlers} from '../src/server/itinerary';
import {digest} from '../src/server/personal/records';
import {orderId, saveLedger, ledgerPage} from '../src/server/personal/ledger';
import {claimPage, putPart, readPart, saveClaim, blockBytes} from '../src/server/personal/claims';
import {checkDates, saveReminder, reminderPage, recordQuote} from '../src/server/personal/reminders';
import {saveMedia, saveYear, yearPage} from '../src/server/personal/yearbook';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {personalAssistant} from '../src/server/personal/assistant';
import {PersonalMonitor} from '../src/server/personal/monitor';
import type {ChromeBrowserBackend} from '../src/server/browser/chrome/source';
import type {NotificationService} from '../src/server/notifications/service';
import {parseOrders, orderHomes, readProduct} from '../src/shared/personal/web-source';
import {
  parseMoney,
  localDay,
  officialProduct,
  type ClaimInput,
  type FileMeta,
  type InvoiceInput,
  type OrderInput,
  type Refund,
  type QuoteInput,
  type Watch,
  type WatchInput,
  type LedgerPage,
} from '../src/shared/personal/domain';
import {claimZip, yearHtml} from '../src/client/personal/export';
import {csvRows, billRows, dateFrom, mediaFile} from '../src/client/personal/import-data';
import type {ChromeSnapshot, ChromeNode} from '../src/shared/chrome-browser';
import type {RemoteContext} from '../src/server/remote/types';
const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
function setup() {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  const store = new ItineraryStore(db);
  return {store, r: store.personal};
}
const owner = 'local';
const expense: OrderInput = {
  platform: '京东',
  reference: '123456789',
  day: '2026-01-15',
  title: '差旅材料',
  merchant: '印刷社',
  currency: 'CNY',
  paid: 30000,
  refunded: null,
  category: '其他',
  status: '已完成',
  url: '',
  evidence: '订单实付 300 元',
};
const refund: Refund = {
  platform: '京东',
  reference: expense.reference,
  refundId: 'refund-one',
  day: '2026-02-01',
  currency: 'CNY',
  amount: 3010,
  evidence: '退款成功 30.10',
};
const id = orderId(expense.platform, expense.reference);
const product: Extract<WatchInput, {type: '商品'}> = {
  type: '商品',
  id: randomUUID(),
  title: '测试商品',
  sku: '12345678',
  currency: 'CNY',
  url: 'https://item.jd.com/12345678.html',
  target: 12000,
  restock: false,
  automatic: true,
  interval: '60',
  note: '',
};
const quote: QuoteInput = {
  sku: product.sku,
  price: 10900,
  shipping: 100,
  currency: 'CNY',
  stock: '有货',
  condition: '',
  evidence: '现价 109，运费 1',
};
const context = (mode: RemoteContext['accessMode'] = 'local', session = randomUUID()): RemoteContext => ({
  accessMode: mode,
  csrfToken: 'test',
  principal: {computerId: 'fixture', sessionId: session, origin: 'https://fixture.test', preview: false},
  assertAuthorized() {},
  signal: new AbortController().signal,
});
function doc(nodes: ChromeNode[], url: string, title = '网页'): ChromeSnapshot {
  return {documentId: 'fixture', revision: 1, nodes, url, title};
}

it('parses minor units, currency, dates, quoted exports and unmatched refund rows without manufacturing amounts', async () => {
  expect(parseMoney('￥1,234.50', 'CNY')).toBe(123450);
  expect(parseMoney('123.1', 'JPY')).toBeNull();
  expect(parseMoney('1.005', 'USD')).toBeNull();
  expect(parseMoney('面议', 'CNY')).toBeNull();
  expect(dateFrom('07/04/2025', 'mdy')).toBe('2025-07-04');
  expect(dateFrom('07/04/2025', 'dmy')).toBe('2025-04-07');
  expect(dateFrom('2025-02-29')).toBe('');
  const result = billRows(
    csvRows(
      '订单号,日期,标题,实付,退款单号,退款金额\n001,2026-04-01,"笔记,纸",42.50,,\n002,2026-04-02,会员,,,\n001,2026-04-03,,,REF-1,3.25\n003,2030-02-31,错误,20,,',
    ),
    '京东',
  );
  expect(result.orders.map((o) => [o.reference, o.title, o.paid])).toEqual([
    ['001', '笔记,纸', 4250],
    ['002', '会员', null],
  ]);
  expect(result.refunds[0]).toMatchObject({reference: '001', amount: 325});
  expect(result.skipped).toBe(1);
  const f = new File(['Title,Date\n"影片,甲",1/4/26'], 'ViewingActivity.csv');
  expect((await mediaFile(f, 'Netflix', 'mdy')).items[0]).toMatchObject({
    title: '影片,甲',
    day: '2026-01-04',
    kind: '观影',
  });
  const music = new File(
    [JSON.stringify([{ts: '2025-12-10T20:00:00Z', master_metadata_track_name: '作品', ms_played: 65000}])],
    'Streaming.json',
  );
  expect((await mediaFile(music, 'Spotify', 'mdy')).items[0]).toMatchObject({
    title: '作品',
    duration: 65000,
    day: '2025-12-10',
  });
});
it('merges multiple partial refunds and snapshots, preserves edits, and leaves unresolved amounts out of known net', () => {
  const {r} = setup();
  saveLedger(r, owner, {kind: 'refunds', items: [refund]});
  expect(ledgerPage(r, owner, {}).unmatched).toHaveLength(1);
  expect(saveLedger(r, owner, {kind: 'orders', items: [expense]}).added).toBe(1);
  expect(saveLedger(r, owner, {kind: 'orders', items: [expense]}).unchanged).toBe(1);
  saveLedger(r, owner, {kind: 'refunds', items: [{...refund, refundId: 'two', amount: 2000}]});
  saveLedger(r, owner, {kind: 'orders', items: [{...expense, refunded: 5010}]});
  const a = ledgerPage(r, owner, {}).items[0];
  expect(a).toMatchObject({net: 24990, confirmedRefund: 5010, review: false});
  expect(a.refunds).toHaveLength(2);
  saveLedger(r, owner, {kind: 'classify', id, revision: a.modified, note: '已核对', category: '购物'});
  expect(() => saveLedger(r, owner, {kind: 'classify', id, revision: a.modified, note: '', category: '其他'})).toThrow(
    '其他设备',
  );
  saveLedger(r, owner, {
    kind: 'orders',
    items: [
      {...expense, paid: null},
      {...expense, reference: '2', currency: 'JPY', paid: null, refunded: 500},
      {...expense, reference: '3', status: '退款中', refunded: null},
    ],
  });
  expect(ledgerPage(r, owner, {id}).items[0]).toMatchObject({category: '购物', note: '已核对', net: 24990});
  expect(ledgerPage(r, owner, {}).totals).toMatchObject([
    {currency: 'CNY', net: 24990, unknown: 1},
    {currency: 'JPY', net: 0, unknown: 1},
  ]);
});
it('relates orphan refunds, confirms a cross-platform duplicate once and can restore it', () => {
  const {r} = setup(),
    second = {...expense, platform: '支付宝' as const, reference: 'other'},
    orphan = {...refund, reference: 'unknown'};
  saveLedger(r, owner, {kind: 'orders', items: [expense, second]});
  saveLedger(r, owner, {kind: 'refunds', items: [orphan]});
  expect(ledgerPage(r, owner, {}).possibleDuplicates).toHaveLength(1);
  saveLedger(r, owner, {kind: 'link-refund', refund: orphan, order: id});
  expect(ledgerPage(r, owner, {}).unmatched).toHaveLength(0);
  const a = ledgerPage(r, owner, {id}).items[0];
  saveLedger(r, owner, {
    kind: 'duplicate',
    id,
    primary: orderId(second.platform, second.reference),
    revision: a.modified,
  });
  const list = ledgerPage(r, owner, {});
  expect(list.items).toHaveLength(2);
  expect(list.totals[0]).toMatchObject({count: 1, net: 26990, refund: 3010});
  expect(yearPage(r, owner, {year: '2026'}, []).matches).toBe(1);
  saveLedger(r, owner, {kind: 'duplicate', id, primary: '', revision: ledgerPage(r, owner, {id}).items[0].modified});
  expect(ledgerPage(r, owner, {}).totals[0].count).toBe(2);
});
it('backs possible subscriptions with three successive months and exact references', () => {
  const {r} = setup();
  saveLedger(r, owner, {
    kind: 'orders',
    items: ['2025-12', '2026-01', '2026-02', '2026-04'].map((m, i) => ({
      ...expense,
      reference: String(i),
      day: m + '-15',
    })),
  });
  expect(ledgerPage(r, owner, {}).recurring[0].ids).toHaveLength(4);
  expect(ledgerPage(r, owner, {month: '2026-02', q: '印刷社'}).matches).toBe(1);
});
it('binds local data to the verified host, isolates a paired guest even with trip access, and replays exact requests', async () => {
  const {store, r} = setup(),
    account = randomUUID(),
    first = randomUUID(),
    second = randomUUID(),
    guest = randomUUID(),
    host = {registration: 'https://fixture.test/computers/test', accountId: undefined as string | undefined};
  const h = itineraryHandlers(
    () => store,
    (s) => (s === first || s === second ? account : undefined),
    undefined,
    () => host,
  );
  const call = async <T>(operation: string, c: RemoteContext, body?: unknown) => {
    const result = await h[operation]({operation, params: {}, query: {}, body}, c);
    return (result as {body: T}).body;
  };
  const local = context(),
    before = await call<LedgerPage>('personal.ledger.list', local),
    request = {archive: before.archive, requestId: randomUUID(), change: {kind: 'orders', items: [expense]}};
  expect(await call('personal.ledger.change', local, request)).toEqual(
    await call('personal.ledger.change', local, request),
  );
  await expect(
    call('personal.ledger.change', local, {...request, change: {kind: 'refunds', items: [refund]}}),
  ).rejects.toThrow('操作编号');
  await expect(call('personal.ledger.change', local, {change: request.change})).rejects.toThrow();
  host.accountId = account;
  const after = await call<LedgerPage>('personal.ledger.list', local);
  expect(after.archive).not.toBe(before.archive);
  expect(after.matches).toBe(1);
  expect(r.all(owner, 'order')).toHaveLength(0);
  for (const s of [first, second])
    expect(await call('personal.ledger.list', context('public', s))).toMatchObject({
      archive: after.archive,
      matches: 1,
      canUseHost: true,
    });
  const g = context('public', guest),
    issued = await call<{code: string}>('itinerary.device', local, {action: 'issue', requestId: randomUUID()});
  await call('itinerary.device', g, {action: 'view', code: issued.code});
  expect(await call('personal.ledger.list', g)).toMatchObject({matches: 0, mode: 'device', canUseHost: false});
  await expect(call('personal.ledger.change', g, {...request, archive: after.archive})).rejects.toThrow('档案');
  for (const area of ['claims', 'ledger', 'yearbook', 'reminders'])
    expect(isAllowedPublicRequest('GET', '/api/personal/' + area)).toBe(true);
  expect(isAllowedPublicRequest('GET', '/api/personal/claims/file/' + digest('x'))).toBe(true);
});
it('checks two invoice originals per order, duplicate numbers and file hashes, and exports verified original bytes', async () => {
  const {r} = setup();
  saveLedger(r, owner, {kind: 'orders', items: [expense]});
  const c: ClaimInput = {id: randomUUID(), title: '出差', tripId: '', stage: '整理中', orders: [id], note: ''};
  saveClaim(r, owner, {kind: 'claim', value: c, revision: ''}, []);
  expect(claimPage(r, owner, {id: c.id}, []).selected?.missing).toBe(1);
  const bytes = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(blockBytes + 20, 65)]),
    file: FileMeta = {name: '资料.pdf', hash: digest(bytes), size: bytes.length, mime: 'application/pdf'};
  const inv: InvoiceInput = {
    claimId: c.id,
    id: randomUUID(),
    number: 'NO001',
    issuer: '测试',
    day: expense.day,
    currency: 'CNY',
    amount: 12000,
    orders: [id],
    note: '',
    file,
  };
  for (const i of [1, 0, 0])
    putPart(r, owner, file.hash, file.size, i, bytes.subarray(i * blockBytes, (i + 1) * blockBytes).toString('base64'));
  saveClaim(r, owner, {kind: 'invoice', value: inv, revision: ''}, []);
  saveClaim(r, owner, {kind: 'invoice', value: {...inv, id: randomUUID(), number: 'NO002'}, revision: ''}, []);
  const d = claimPage(r, owner, {id: c.id}, []);
  expect(d.selected).toMatchObject({missing: 0, duplicates: 2, invoices: 2});
  expect(() => readPart(r, 'another', file.hash, 0)).toThrow();
  expect(() => saveClaim(r, owner, {kind: 'remove-claim', id: c.id, revision: d.selected!.modified}, [])).toThrow(
    '票据',
  );
  const zip = unzipSync(
    await claimZip({...d, archive: digest(owner), mode: 'local', canUseHost: true}, async (f) =>
      Buffer.concat([0, 1].map((i) => Buffer.from(readPart(r, owner, f.hash, i).data, 'base64'))),
    ),
  );
  expect(Object.keys(zip).filter((k) => k.startsWith('原始票据/'))).toHaveLength(1);
  expect(Buffer.from(zip['原始票据/001-资料.pdf'])).toEqual(bytes);
  expect(strFromU8(zip['费用明细.csv'])).toMatch(/NO00[12] \/ NO00[12]/);
  const bad = {...file, hash: digest('bad'), size: 3};
  putPart(r, owner, bad.hash, 3, 0, Buffer.from('bad').toString('base64'));
  expect(() =>
    saveClaim(r, owner, {kind: 'invoice', value: {...inv, id: randomUUID(), file: bad}, revision: ''}, []),
  ).toThrow('校验');
});
it('keeps a reminder subscription on the same device across direct and public HTTP requests', async () => {
  const {store} = setup();
  const accountId = randomUUID(), session = randomUUID(), deviceId = randomUUID();
  const status = vi.fn(() => ({subscribed: true, preferences: {enabled: true}}));
  const cancelPersonal = vi.fn();
  const notifications = {status, cancelPersonal} as unknown as NotificationService;
  const handlers = itineraryHandlers(() => store, () => accountId, undefined, undefined, undefined, {notifications});
  const direct = context('public', session);
  const archive = digest('account:' + accountId);
  const operation = 'personal.reminders.device';
  await handlers[operation]({
    operation, params: {}, query: {}, body: {archive, requestId: randomUUID(), deviceId, enabled: true},
  }, direct);
  expect(status).toHaveBeenCalledWith('public:' + session, deviceId);
  const read = 'personal.reminders.deviceStatus';
  const state = (c: RemoteContext) => handlers[read]({operation: read, params: {}, query: {archive, deviceId}}, c);
  expect(await state({...direct, fileOwner: 'public:' + session + ':preview'})).toMatchObject({body: {enabled: true}});
  expect(await state(context('public'))).toMatchObject({body: {enabled: false}});
  await handlers[operation]({
    operation, params: {}, query: {}, body: {archive, requestId: randomUUID(), deviceId, enabled: false},
  }, direct);
  expect(cancelPersonal).toHaveBeenCalledWith('public:' + session, deviceId);
  expect(await state(direct)).toMatchObject({body: {enabled: false}});
});

it('wakes for a saved due date and leaves no polling timer when there is no remaining work', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 30, 23, 59, 58));
  const {store, r} = setup();
  const deliver = vi.fn();
  const monitor = new PersonalMonitor(() => r, () => owner, undefined, deliver);
  const handlers = itineraryHandlers(() => store, () => undefined, undefined, undefined, undefined, {monitor});
  const operation = 'personal.reminders.change';
  const change = (value: unknown) => handlers[operation]({
    operation, params: {}, query: {},
    body: {archive: digest(owner), requestId: randomUUID(), change: value},
  }, context());
  const watch: WatchInput = {
    id: randomUUID(), type: '到期', title: '会员', url: '', note: '',
    category: '会员续费', due: '2027-01-01', days: 1,
  };
  try {
    monitor.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
    await change({kind: 'watch', watch, revision: ''});
    expect(vi.getTimerCount()).toBe(1);
    expect(r.all(owner, 'alert')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(r.all(owner, 'alert')).toHaveLength(1);
    expect(deliver).toHaveBeenCalledWith(owner);
    const revision = r.get<Watch>(owner, 'watch', watch.id)!.modified;
    await change({kind: 'remove', id: watch.id, revision});
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await monitor.close();
    vi.useRealTimers();
  }
});

it('deduplicates an active price check, drains the owned tab on shutdown and never reads the closed store', async () => {
  const {r} = setup();
  saveReminder(r, owner, {kind: 'watch', watch: product, revision: ''}, true);
  const tab = {tabId: randomUUID(), leaseId: randomUUID(), loading: true, url: 'about:blank'};
  const open = vi.fn(async () => tab);
  const closeTab = vi.fn(async () => {});
  const browser = {open, list: () => ({tabs: [tab]}), closeTab} as unknown as ChromeBrowserBackend;
  const current = vi.fn(() => owner), records = vi.fn(() => r);
  const monitor = new PersonalMonitor(records, current, browser);
  monitor.start();
  monitor.start();
  const pending = monitor.check(owner, product.id);
  const interrupted = expect(pending).rejects.toMatchObject({name: 'AbortError'});
  await Promise.resolve();
  await monitor.close();
  await interrupted;
  expect(open).toHaveBeenCalledTimes(1);
  expect(closeTab).toHaveBeenCalledExactlyOnceWith({kind: 'local'}, expect.objectContaining({tabId: tab.tabId}));
  expect(r.get<Watch>(owner, 'watch', product.id)?.issue).toBe('');
  records.mockClear();
  current.mockClear();
  monitor.start();
  monitor.reschedule();
  await monitor.close();
  await expect(monitor.check(owner, product.id)).rejects.toMatchObject({name: 'AbortError'});
  expect(records).not.toHaveBeenCalled();
  expect(current).not.toHaveBeenCalled();
});

it('notifies a due date once, preserves seen state and re-arms price alerts only after a confirmed exit', () => {
  const {r} = setup(),
    w: WatchInput = {
      type: '到期',
      id: randomUUID(),
      title: '会员',
      url: '',
      note: '',
      category: '会员续费',
      due: localDay(),
      days: 3,
    };
  saveReminder(r, owner, {kind: 'watch', watch: w, revision: ''}, false);
  checkDates(r, owner);
  const a = reminderPage(r, owner, {}).alerts[0];
  saveReminder(r, owner, {kind: 'read', id: a.id}, false);
  checkDates(r, owner);
  expect(reminderPage(r, owner, {})).toMatchObject({unread: 0});
  expect(() => saveReminder(r, owner, {kind: 'watch', watch: product, revision: ''}, false)).toThrow('主机账号');
  expect(() =>
    saveReminder(
      r,
      owner,
      {
        kind: 'watch',
        watch: {...product, sku: '111111', url: 'https://item.taobao.com/item.htm?id=111111'},
        revision: '',
      },
      true,
    ),
  ).toThrow();
  saveReminder(r, owner, {kind: 'watch', watch: product, revision: ''}, true);
  const put = (v: Partial<QuoteInput>) =>
    recordQuote(r, owner, r.get<Watch>(owner, 'watch', product.id)!, {...quote, ...v}, '网页');
  put({shipping: null});
  put({condition: '需领券'});
  expect(reminderPage(r, owner, {}).unread).toBe(0);
  put({});
  put({});
  expect(reminderPage(r, owner, {}).unread).toBe(1);
  put({price: 16000});
  put({});
  expect(reminderPage(r, owner, {id: product.id})).toMatchObject({unread: 2, quotes: expect.any(Array)});
  expect(() => put({sku: 'other'})).toThrow('规格');
});
it('reads only recognized on-page orders and exact product evidence, handles no next page, conditions and login', () => {
  const doc1 = doc(
    [
      {
        id: 1,
        tag: 'main',
        children: [
          {
            id: 2,
            tag: 'tbody',
            attrs: {id: 'tb-123456789'},
            children: [
              {id: 3, text: '订单号：123456789 2026-02-20'},
              {id: 4, tag: 'a', attrs: {class: 'p-name'}, text: '教材'},
              {id: 5, text: '实付 ￥198.50 已退款 30.50'},
              {id: 6, attrs: {class: 'recommend'}, text: '实付 1'},
            ],
          },
          {id: 7, tag: 'button', attrs: {disabled: ''}, text: '下一页'},
        ],
      },
    ],
    orderHomes.京东,
  );
  expect(parseOrders(doc1)).toMatchObject({
    end: true,
    items: [{reference: '123456789', paid: 19850, refunded: 3050, title: '教材'}],
  });
  expect(parseOrders({...doc1, url: 'https://passport.jd.com/login', title: '登录'}).blocked).toContain('登录');
  const p = doc(
    [{id: 1, tag: 'main', attrs: {class: 'product-info'}, text: '京东价 ￥18.80 运费 2.00 现货 需领券'}],
    product.url,
  );
  expect(readProduct(p, product.url, product.sku)).toMatchObject({
    price: 1880,
    shipping: 200,
    stock: '有货',
    condition: '需领券',
  });
  expect(() => readProduct({...p, url: 'https://item.jd.com/22345678.html'}, product.url, product.sku)).toThrow('规格');
  expect(officialProduct('https://item.jd.com.invalid/12345.html')).toBeUndefined();
});
it('paginates an entire year across mixed sources, keeps cancelled bookings factual and exports just selected fields', () => {
  const {store, r} = setup();
  const t = store.change(owner, {
    requestId: randomUUID(),
    change: {
      kind: 'import-ctrip',
      items: [
        {
          title: '已取消的行程',
          start: '2026-02-05',
          time: '',
          end: '',
          location: '',
          booking: {key: digest('t'), status: '已取消', sourceTitle: '原订单'},
        },
      ],
    },
  }).entries;
  const media = Array.from({length: 85}, (_, i) => ({
    kind: '音乐' as const,
    source: '播放器',
    reference: String(i),
    day: '2026-02-' + String((i % 28) + 1).padStart(2, '0'),
    title: '歌曲 ' + i,
    creator: '作者',
    time: '',
    url: '',
    duration: 60000,
  }));
  expect(saveMedia(r, owner, media).added).toBe(85);
  expect(saveMedia(r, owner, media).unchanged).toBe(85);
  saveLedger(r, owner, {
    kind: 'orders',
    items: [{...expense, day: '2026-02-05', url: 'https://example.test/order', title: '<script>标题</script>'}],
  });
  const pages = ['0', '40', '80'].map((offset) => yearPage(r, owner, {year: '2026', offset}, t)),
    items = pages.flatMap((p) => p.items);
  expect(new Set(items.map((i) => i.id)).size).toBe(87);
  expect(pages[0].months[1]).toMatchObject({counts: {音乐: 85, 行程: 1, 消费: 1}, listeningMs: 85 * 60000});
  expect(items.find((v) => v.kind === '行程')?.detail).toContain('已取消');
  const selected = items.filter((v) => v.kind === '消费');
  const html = yearHtml('2026', selected, false, false);
  expect(html).not.toContain('订单净额');
  expect(html).not.toContain('https://example');
  expect(html).not.toContain('<script>');
  expect(html).not.toContain('歌曲');
  expect(html).toContain('&lt;script&gt;');
  expect(yearHtml('2026', selected, true, true)).toContain('https://example.test/order');
});

it('persists a curated selection, rechecks quote evidence and prevents one device overwriting a newer edit', () => {
  const {r} = setup();
  saveLedger(r, owner, {kind: 'orders', items: [expense]});
  const event = yearPage(r, owner, {year: '2026'}, []).items[0],
    note = {id: event.id, text: '已记录差旅材料。', evidence: '差旅材料'};
  const change = {kind: 'selection' as const, year: '2026', ids: [event.id], captions: [note], revision: ''};
  saveYear(r, owner, change, []);
  const selection = yearPage(r, owner, {year: '2026', month: '2026-11'}, []).selection;
  expect(selection.items[0].id).toBe(event.id);
  expect(selection.captions).toEqual([note]);
  expect(yearHtml('2026', [event], false, false, [note])).not.toContain(note.text);
  expect(() => saveYear(r, owner, {...change, ids: []}, [])).toThrow('其他设备');
  expect(() =>
    saveYear(r, owner, {...change, revision: selection.modified, captions: [{...note, evidence: '无来源'}]}, []),
  ).toThrow('引用');
  expect(yearPage(r, 'guest', {year: '2026'}, []).selection.items).toHaveLength(0);
});
it('sends only selected text to the managed model, accepts traceable quotes and replays the same request', async () => {
  const {r, store} = setup();
  saveLedger(r, owner, {kind: 'orders', items: [expense, {...expense, reference: '2', title: '其他资料'}]});
  const send = vi.fn(async (_url: unknown, options?: RequestInit) => {
    const body = JSON.parse(String(options?.body)),
      input = JSON.parse(body.messages[0].content);
    expect(body.tools).toBeUndefined();
    expect(input.records).toHaveLength(2);
    expect(Object.keys(input.records[0]).sort()).toEqual(['detail', 'ref', 'title', 'type']);
    expect(JSON.stringify(input)).not.toContain(expense.reference);
    return Response.json({
      stop_reason: 'end_turn',
      content: [
        {
          type: 'text',
          text: JSON.stringify([
            {ref: 1, text: '列为购物', category: '购物', evidence: '差旅材料'},
            {ref: 2, text: '猜测', category: '其他', evidence: '没有这段原文'},
          ]),
        },
      ],
    });
  });
  const assistant = personalAssistant(
    {
      defaultModel: () => 'fixture',
      beginCopilotTextTurn: async () => ({
        connection: {baseUrl: 'https://fixture.example', model: 'fixture', apiKey: 'fixture', revision: 'fixture'},
        assertActive: async () => {},
        finish: async () => {},
      }),
    } as Parameters<typeof personalAssistant>[0],
    send,
  );
  const handlers = itineraryHandlers(
      () => store,
      () => undefined,
      undefined,
      undefined,
      undefined,
      {assistant},
    ),
    operation = 'personal.assist';
  const body = {
    requestId: randomUUID(),
    archive: digest(owner),
    year: '2026',
    area: 'ledger',
    ids: [id, orderId(expense.platform, '2')],
  };
  const call = () => handlers[operation]({params: {}, query: {}, operation, body}, context());
  expect(await call()).toMatchObject({body: [{id, evidence: '差旅材料', category: '购物'}]});
  await call();
  expect(send).toHaveBeenCalledTimes(1);
  expect(ledgerPage(r, owner, {id}).items[0].category).toBe('其他');
});
it('filters ambiguous price ranges, conditional shipping and mismatched currency symbols', () => {
  expect(parseMoney('USD 3.20', 'CNY')).toBeNull();
  const scoped = (text: string) => doc([{id: 1, tag: 'main', text}], product.url);
  expect(readProduct(scoped('京东价 20 至 95 运费 1 有货'), product.url, product.sku).price).toBeNull();
  expect(readProduct(scoped('京东价 25 满 99 包邮 有货'), product.url, product.sku)).toMatchObject({
    price: 2500,
    shipping: null,
  });
  expect(readProduct(scoped('现价 20 销售价 98 有货'), product.url, product.sku).price).toBeNull();
});

it('lets the user correct and remove a handwritten expense while preserving imported originals', () => {
  const {r} = setup(),
    item = {...expense, platform: '手记', reference: 'travel'},
    key = orderId(item.platform, item.reference);
  saveLedger(r, owner, {kind: 'manual', id: '', revision: '', item});
  const old = ledgerPage(r, owner, {id: key}).items[0];
  expect(old.manual).toBe(true);
  saveLedger(r, owner, {kind: 'manual', id: key, revision: old.modified, item: {...item, paid: 1000}});
  expect(ledgerPage(r, owner, {id: key}).items[0].net).toBe(1000);
  expect(() => saveLedger(r, owner, {kind: 'remove-manual', id: key, revision: old.modified})).toThrow('其他设备');
  saveLedger(r, owner, {kind: 'remove-manual', id: key, revision: ledgerPage(r, owner, {id: key}).items[0].modified});
  expect(ledgerPage(r, owner, {}).matches).toBe(0);
  saveLedger(r, owner, {kind: 'orders', items: [expense]});
  expect(() => saveLedger(r, owner, {kind: 'manual', id: '', revision: '', item: expense})).toThrow('订单号');
});
