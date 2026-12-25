import {afterAll,beforeAll,expect,it} from 'vitest';
import {createServer,type ViteDevServer} from 'vite';
import {chromium,type Browser} from 'playwright-core';

let server: ViteDevServer;
let browser: Browser;
let origin: string;
beforeAll(async () => {
  server = await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});
  await server.listen();
  origin = 'http://127.0.0.1:' + (server.httpServer!.address() as {port:number}).port;
  browser = await chromium.launch({channel:'chrome',headless:true});
}, 30000);
afterAll(async () => { await browser?.close(); await server?.close(); });

it('preserves the workspace appearance across public child pages, tabs and system changes', async () => {
  const context = await browser.newContext({colorScheme:'dark',viewport:{width:320,height:720}});
  try {
    const home = await context.newPage();
    const guest = await context.newPage();
    await home.goto(origin+'/spaces/');
    await home.evaluate(() => localStorage.setItem('mac-butler.theme','light'));
    for (const path of ['/mspace/','/agent-share/','/spaces/']) {
      await guest.goto(origin+path);
      expect(await guest.locator('html').getAttribute('data-theme')).toBe('light');
      expect(await guest.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('light');
      expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    }
    const button = guest.getByRole('button',{name:'刷新空间'});
    const background = () => button.evaluate(el => getComputedStyle(el).backgroundColor);
    expect(await background()).toBe('rgb(255, 255, 255)');
    await home.evaluate(() => localStorage.setItem('mac-butler.theme','dark'));
    await expect.poll(background).toBe('rgb(36, 41, 49)');
    await guest.emulateMedia({colorScheme:'light'});
    expect(await background()).toBe('rgb(36, 41, 49)');
    await home.evaluate(() => localStorage.removeItem('mac-butler.theme'));
    await expect.poll(background).toBe('rgb(255, 255, 255)');
    await home.evaluate(() => localStorage.setItem('mac-butler.interface-theme','navigator'));
    await home.evaluate(() => localStorage.setItem('mac-butler.town-scenery','forest'));
    await expect.poll(() => guest.locator('html').getAttribute('data-town-scenery')).toBe('forest');
    expect(await guest.locator('html').getAttribute('data-interface-theme')).toBe('classic');
    await guest.emulateMedia({colorScheme:'dark'});
    await expect.poll(background).toBe('rgb(36, 41, 49)');
  } finally { await context.close(); }
});

it('keeps social agent styles isolated when the account chat stylesheet is also loaded', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin+'/tests/fixtures/account-social.html');
    await page.locator('.social-app').waitFor();
    await page.evaluate(() => {
      const space = document.createElement('section');
      space.className = 'social-space';
      space.innerHTML = '<div class="social-avatar">A</div>';
      document.body.append(space);
      const accountAvatar = document.createElement('span');
      accountAvatar.className = 'social-avatar';
      document.querySelector('.social-app')!.append(accountAvatar);
    });
    const chat = page.locator('.social-app .social-avatar').last();
    const radius = () => chat.evaluate(el => getComputedStyle(el).borderTopLeftRadius);
    const original = await radius();
    await page.addStyleTag({url:origin+'/src/client/social-agent.css?direct'});
    const agent = page.locator('.social-space .social-avatar');
    expect(await agent.evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('50%');
    expect(await radius()).toBe(original);
    await page.addStyleTag({url:origin+'/src/client/account-social/styles.css?direct'});
    expect(await agent.evaluate(el => getComputedStyle(el).borderTopLeftRadius)).toBe('50%');
  } finally { await page.close(); }
});
