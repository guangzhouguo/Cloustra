import { expect, it } from 'vitest';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

it('opens only the five-item board, including slow, unavailable and older hosts, and keeps an unsent draft on retry', async () => {
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' }); await server.listen();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(4500);
    const actions: string[] = [];
    let status = 404, unblock!: () => void;
    const wait = new Promise<void>(resolve => { unblock = resolve; });
    await page.route('**/api/clipboard/**', async route => {
      const path = new URL(route.request().url()).pathname;
      actions.push(path);
      await wait;
      await route.fulfill({ status, json: status === 200 ? {revision:crypto.randomUUID(),items:[]} : {error:'接口不存在。'} });
    });
    const port = (server.httpServer!.address() as { port: number }).port;
    await page.goto('http://127.0.0.1:' + port + '/tests/fixtures/clipboard.html');
    const open = page.getByRole('button', { name: '跨设备剪贴板', exact: true });
    await open.click();
    const dialog = page.getByRole('dialog');
    const draft = dialog.getByRole('textbox');
    const send = dialog.locator('.cb-send');
    await expect.poll(() => actions.length).toBeGreaterThan(0);
    expect(await dialog.locator('.cb-board').count()).toBe(1);
    expect(await dialog.boundingBox().then(box => box!.width)).toBeLessThanOrEqual(390);
    await draft.fill('未发送');
    await dialog.locator('input[type=file]').first().setInputFiles({name:'image.png',mimeType:'image/png',buffer:Buffer.from('fixture')});
    expect(await send.isDisabled()).toBe(true);
    unblock();
    await dialog.getByRole('alert').waitFor();
    expect(await dialog.getByRole('alert').innerText()).toContain('更新主机');
    expect(await dialog.locator('.clipboard-actions').count()).toBe(0);
    status = 200;
    await page.getByLabel('刷新剪贴板').click();
    await expect.poll(() => send.isEnabled()).toBe(true);
    expect(await draft.inputValue()).toBe('未发送');
    expect(await dialog.locator('.cb-chips').innerText()).toContain('image.png');
    expect(new Set(actions)).toEqual(new Set(['/api/clipboard/board']));
    await page.keyboard.press('Escape');
    await expect.poll(() => dialog.count()).toBe(0);
    await open.click();
    expect(await draft.inputValue()).toBe('');
    expect(await dialog.locator('.cb-chips').count()).toBe(0);
  } finally { await browser.close(); await server.close(); }
}, 30000);
