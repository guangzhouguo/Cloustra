import {afterAll, beforeAll, expect, it} from 'vitest';
import {createServer, type ViteDevServer} from 'vite';
import {chromium, type Browser} from 'playwright-core';

let vite: ViteDevServer;
let browser: Browser;
let origin: string;

beforeAll(async () => {
  vite = await createServer({server: {host: '127.0.0.1', port: 0, hmr: false}, logLevel: 'silent'});
  await vite.listen();
  origin = 'http://127.0.0.1:' + (vite.httpServer!.address() as {port: number}).port;
  browser = await chromium.launch({channel: 'chrome', headless: true});
}, 30000);
afterAll(async () => { await browser?.close(); await vite?.close(); });

it('checks the account at workspace startup when WebView lacks AbortSignal.any', async () => {
  const page = await browser.newPage({isMobile: true, viewport: {width: 960, height: 540}});
  try {
    await page.addInitScript(() => { Reflect.deleteProperty(AbortSignal, 'any'); });
    const base = '/computers/00000000-0000-4000-8000-000000000001';
    let requests = 0;
    await page.route(origin + base + '/api/account/session', route => {
      requests++;
      return route.fulfill({status: 403, json: {code: 'ACCOUNT_TARGET_DENIED'}});
    });
    await page.goto(origin + base + '/');
    const alert = page.locator('.account-access-state [role=alert]');
    await alert.waitFor({timeout: 20000});
    expect(await alert.innerText()).toBe('此帐号无法访问这台电脑，请从帐号入口重新选择。');
    expect(requests).toBeGreaterThan(0);
  } finally { await page.close(); }
}, 30000);

it('propagates the first abort reason and timeouts in the standalone editor realm', async () => {
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      Reflect.deleteProperty(AbortSignal, 'any');
      Reflect.deleteProperty(AbortSignal, 'timeout');
      Reflect.deleteProperty(AbortSignal.prototype, 'throwIfAborted');
    });
    await page.goto(origin + '/office.html');
    await page.locator('.word-frame').waitFor({timeout: 20000});
    const result = await page.evaluate(async () => {
      const first = new AbortController(), second = new AbortController();
      const reason = new Error('account changed');
      const combined = AbortSignal.any([first.signal, second.signal, first.signal]);
      combined.throwIfAborted();
      let events = 0;
      combined.addEventListener('abort', () => { events++; });
      second.abort(reason);
      first.abort(new Error('later'));
      const already = AbortSignal.any([second.signal, first.signal]);
      let thrown: unknown;
      try { already.throwIfAborted(); } catch (error) { thrown = error; }
      const timeout = AbortSignal.any([AbortSignal.timeout(10)]);
      await new Promise<void>(resolve => timeout.addEventListener('abort', () => resolve(), {once: true}));
      return {events, firstReason: combined.reason === reason, preAborted: already.aborted,
        thrownReason: thrown === reason, timeout: timeout.reason.name};
    });
    expect(result).toEqual({events: 1, firstReason: true, preAborted: true, thrownReason: true, timeout: 'TimeoutError'});
  } finally { await page.close(); }
}, 30000);
