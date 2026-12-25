import {afterAll, beforeAll, expect, it} from 'vitest';
import {chromium, type Browser, type BrowserContext, type Page} from 'playwright-core';
import {createServer, type Server} from 'node:http';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer as serveVite, type ViteDevServer} from 'vite';
import {unzipSync, strFromU8} from 'fflate';
import {Store} from '../src/server/store';
import {createApp} from '../src/server/app';
import {CodexAdapter} from '../src/server/adapters/codex';
import {OwnedBrowserSource} from '../src/server/browser/standalone/source-core';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
let scratch: string,
  origin: string,
  server: Server,
  vite: ViteDevServer,
  browser: Browser,
  web: BrowserContext,
  source: OwnedBrowserSource,
  backend: LocalBrowserBackend,
  store: Store,
  closeApp: () => Promise<void>;
const title = '差旅打印测试',
  second = '课程教材测试';
const invoice = Buffer.from('%PDF-1.7\nsynthetic-invoice\n%%EOF');
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'personal-app-'));
  browser = await chromium.launch({channel: 'chrome', headless: true});
  web = await browser.newContext();
  await web.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === 'item.jd.com')
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: '<main class="product-info">京东价 ￥80 运费 2 现货</main>',
      });
    if (u.hostname !== 'order.jd.com') return route.abort();
    const next = u.searchParams.has('page'),
      num = next ? '998877002' : '998877001';
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body:
        '<meta charset="utf-8"><title>订单列表</title><main><table><tbody id="tb-' +
        num +
        '"><tr><td>订单号：' +
        num +
        ' 2026-02-15</td><td class="p-name">' +
        (next ? second : title) +
        '</td><td>实付 ￥' +
        (next ? '120' : '300') +
        ' 已退款 ' +
        (next ? '0' : '30') +
        '</td><td class="shop-name">测试商户</td></tr></tbody></table>' +
        (next ? '<button disabled>下一页</button>' : '<a href="?page=2">下一页</a>') +
        '</main>',
    });
  });
  source = new OwnedBrowserSource({openContext: async () => web});
  await source.start();
  backend = new LocalBrowserBackend(
    new DailyChromeBrowserService(new DailyChromeHost(source), {source: 'native-browser'}),
  );
  store = new Store(join(scratch, 'state.sqlite'));
  const app = createApp({
    store,
    dataDir: scratch,
    projectRoot: scratch,
    chromeBrowser: backend,
    token: 'test-token',
    credentialConfigured: false,
    adapter: new CodexAdapter({codexHome: join(scratch, 'codex')}),
    runtime: {
      send: async () => {
        throw Error('No messages');
      },
      stop: async () => {},
      close: async () => {},
    },
  });
  closeApp = () => app.locals.closeUploadTransfers();
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const target = 'http://127.0.0.1:' + (server.address() as {port: number}).port;
  vite = await serveVite({
    cacheDir: join(scratch, 'vite'),
    server: {host: '127.0.0.1', port: 0, hmr: false, proxy: {'/api': {target, changeOrigin: false}}},
    logLevel: 'silent',
  });
  await vite.listen();
  origin = 'http://127.0.0.1:' + (vite.httpServer!.address() as {port: number}).port;
}, 60000);
afterAll(async () => {
  await closeApp?.();
  await vite?.close();
  server?.closeAllConnections();
  if (server) await new Promise<void>((done) => server.close(() => done()));
  await backend?.close();
  await source?.close();
  await browser?.close();
  store?.close();
  if (scratch) await rm(scratch, {recursive: true, force: true, maxRetries: 3});
}, 30000);
async function go(page: Page, key = '') {
  await page.goto(origin + '/?applications=1' + (key ? '&' + key + '=1' : ''), {waitUntil: 'domcontentloaded'});
}
async function prepare(page: Page) {
  page.setDefaultTimeout(18000);
  const welcome = page.getByRole('button', {name: '稍后设置', exact: true});
  await page.addLocatorHandler(welcome, () => welcome.click());
}
it('opens the six personal apps, syncs two leased order pages, imports refunds and exports two original invoices through the market', async () => {
  const page = await browser.newPage({viewport: {width: 1280, height: 920}});
  await prepare(page);
  await page.addInitScript(() => localStorage.setItem('mac-butler.interface-theme', 'classic'));
  try {
    await go(page);
    await page.getByRole('button', {name: '个人', exact: true}).click();
    const catalog = page.getByRole('region', {name: '更多应用', exact: true});
    for (const name of ['我的收藏', '我的行程', '消费账本', '到期与价格提醒', '报销夹', '个人年鉴'])
      expect(await catalog.getByRole('button', {name: '打开' + name, exact: true}).count()).toBe(1);
    await catalog.getByRole('button', {name: '打开消费账本'}).click();
    await page.getByRole('button', {name: '同步与导入', exact: true}).click();
    await page.getByRole('button', {name: '读取网页订单'}).click();
    await page.getByRole('button', {name: '确认导入 2 条'}).click();
    await page.getByText('新增 2 条，更新 0 条，已有 0 条。', {exact: true}).waitFor();
    const file = {
      name: '退款.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('平台,订单号,日期,标题,退款单号,退款金额\n京东,998877001,2026-02-20,退款,R-1,40.25'),
    };
    for (let i = 0; i < 2; i++) {
      await page.getByLabel('选择账单文件', {exact: true}).setInputFiles(file);
      await page.getByRole('button', {name: '确认导入 1 条'}).click();
      await page
        .getByText(i ? '新增 0 条，更新 0 条，已有 1 条。' : '新增 1 条，更新 0 条，已有 0 条。', {exact: true})
        .waitFor();
    }
    await page.getByRole('button', {name: new RegExp(title)}).click();
    await page.getByText(/退款.*R-1/).waitFor();
    await go(page, 'claims');
    await page.getByRole('button', {name: '新建报销夹', exact: true}).click();
    await page.getByLabel('报销夹名称').fill('测试报销夹');
    await page.getByRole('checkbox', {name: new RegExp(title)}).check();
    await page.getByRole('button', {name: '保存报销夹'}).click();
    for (let i = 1; i <= 2; i++) {
      await page.getByRole('button', {name: '添加票据', exact: true}).click();
      await page.getByLabel('选择票据原件').setInputFiles({
        name: '票据' + i + '.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.concat([invoice, Buffer.from(' ' + i)]),
      });
      await page.getByLabel('发票号码').fill('TEST-' + i);
      await page.getByLabel('票面金额').fill('50');
      await page.getByRole('button', {name: '保存票据'}).click();
      await page.getByText('TEST-' + i, {exact: true}).waitFor();
    }
    const saved = page.waitForEvent('download');
    await page.getByRole('button', {name: '导出材料包'}).click();
    const d = await saved,
      zip = unzipSync(await readFile((await d.path())!));
    expect(Object.keys(zip).filter((k) => k.startsWith('原始票据/')).length).toBe(2);
    expect(strFromU8(zip['费用明细.csv'])).toContain('259.75');
    for (const n of Object.keys(zip).filter((k) => k.startsWith('原始票据/')))
      expect(zip[n].length).toBe(invoice.length + 2);
    await go(page, 'yearbook');
    await page.getByRole('button', {name: '导入影音与阅读'}).click();
    await page.getByLabel('文件来源').selectOption('Netflix');
    await page.getByLabel('选择历史文件', {exact: true}).setInputFiles({
      name: 'ViewingActivity.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Title,Date\n观影导入测试,2/8/26'),
    });
    await page.getByRole('button', {name: '确认导入 1 条'}).click();
    const event = page.locator('.pa-event').filter({has: page.getByRole('heading', {name: '观影导入测试'})});
    await event.getByLabel('选入年鉴').check();
    await page.getByRole('button', {name: '保存选集', exact: true}).click();
    await page.getByText('选集已保存到这台主机。').waitFor();
    await page.reload();
    await page.getByRole('heading', {name: '我的年鉴选集'}).waitFor();
    const annual = page.waitForEvent('download');
    await page.getByRole('button', {name: '导出年鉴网页'}).click();
    const html = await readFile((await (await annual).path())!, 'utf8');
    expect(html).toContain('观影导入测试');
    expect(html).not.toContain(title);
  } finally {
    await page.close();
  }
}, 120000);
it('records a due alert and reads the exact product in the host browser, with no repeat for the same price', async () => {
  const page = await browser.newPage({viewport: {width: 390, height: 840}});
  await prepare(page);
  try {
    await go(page, 'reminders');
    await page.getByRole('button', {name: '新建提醒'}).click();
    await page.getByLabel('提醒名称').fill('今天续费');
    await page.getByRole('button', {name: '保存提醒'}).click();
    await page.getByRole('button', {name: '标为已读'}).click();
    await page.getByText('暂时没有未读提醒。').waitFor();
    await page.getByRole('button', {name: '新建提醒'}).click();
    await page.getByLabel('提醒类型').selectOption('商品');
    await page.getByLabel('提醒名称').fill('商品测试');
    await page.getByLabel('商品规格页').fill('https://item.jd.com/12345678.html');
    await page.getByLabel('含运费目标价').fill('89');
    await page.getByRole('button', {name: '保存提醒'}).click();
    await page.getByRole('button', {name: /商品测试.*12345678/}).click();
    for (let i = 0; i < 2; i++) {
      await page.getByRole('button', {name: '立即查价'}).click();
      await page.getByText('已从规格页核对报价。').waitFor();
    }
    expect(await page.getByRole('button', {name: '标为已读'}).count()).toBe(1);
    await page.getByText(/已确认含运费.*82.00/).waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally {
    await page.close();
  }
}, 90000);
