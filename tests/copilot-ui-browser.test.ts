import { beforeAll, afterAll, it, expect } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, webkit, type Browser, type Page } from 'playwright-core';

let server: ViteDevServer, browser: Browser, origin: string;
const control = `export function runCopilotTurn(input,preview){return new Promise((resolve,reject)=>{window.copilotTest.turns.push({input,preview,resolve,reject});});}`;
const voice = `export function createCopilotVoice(callbacks){const item={callbacks,starts:0,stops:0,speaks:[],interrupts:0};window.copilotTest.voices.push(item);return{setMuted(value){item.muted=value;},pauseInput(){},resumeInput(){callbacks.onState('listening');},start(){item.starts++;callbacks.onState('listening');return Promise.resolve();},stop(){item.stops++;callbacks.onState('idle');},interrupt(){item.interrupts++;callbacks.onState('listening');},speak(text,done){item.speaks.push(text);callbacks.onState('speaking');return new Promise(resolve=>{item.finishSpeech=()=>{callbacks.onState('listening');done?.();resolve();};});}};}`;
beforeAll(async () => {
  server = await createServer({
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [
      {
        name: 'copilot-ui-boundaries',
        enforce: 'pre',
        resolveId(source, importer) {
          if (importer?.endsWith('/copilot/Copilot.tsx') && source === './control')
            return '\0copilot-control';
          if (importer?.endsWith('/copilot/Copilot.tsx') && source === './voice')
            return '\0copilot-voice';
        },
        load(id) {
          if (id === '\0copilot-control') return control;
          if (id === '\0copilot-voice') return voice;
        },
      },
    ],
  });
  await server.listen();
  origin = 'http://127.0.0.1:' + (server.httpServer!.address() as { port: number }).port;
  browser = await chromium.launch({ channel: 'chrome' });
}, 15000);
afterAll(async () => {
  await browser?.close();
  await server?.close();
});
async function open(client: Browser = browser) {
  const page = await client.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: client.browserType().name() === 'webkit',
  });
  page.setDefaultTimeout(3000);
  await page.goto(origin + '/tests/fixtures/copilot-ui.html');
  await page.getByRole('dialog', { name: '小舱' }).waitFor();
  return page;
}
const turns = (page: Page) => page.evaluate(() => (window as any).copilotTest.turns.length);
const finish = (page: Page, index: number, text: string, links?: unknown[]) =>
  page.evaluate(
    ({ index, text, links }) => (window as any).copilotTest.turns[index].resolve({ text, links }),
    { index, text, links },
  );
const say = (page: Page, text: string) =>
  page.evaluate((text) => (window as any).copilotTest.voices.at(-1).callbacks.onText(text), text);

it('shares text history across session context changes and closing without starting the microphone', async () => {
  const page = await open();
  try {
    expect(
      await page.evaluate(() =>
        (window as any).copilotTest.voices.reduce((n: number, v: any) => n + v.starts, 0),
      ),
    ).toBe(0);
    expect(
      await page
        .getByRole('textbox', { name: '给小舱发消息' })
        .evaluate((n) => document.activeElement === n),
    ).toBe(true);
    await page.getByRole('textbox', { name: '给小舱发消息' }).fill('看看工作进度');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => turns(page)).toBe(1);
    await finish(page, 0, '两项任务正在进行', [{ label: '设计会话', sessionId: 'linked-session' }]);
    await page.getByText('两项任务正在进行', { exact: true }).waitFor();
    await page.getByRole('button', { name: '设计会话', exact: true }).click();
    expect(await page.evaluate(() => (window as any).copilotTest.opened)).toEqual([
      'linked-session',
    ]);
    await page.getByRole('button', { name: '关闭小舱', exact: true }).click();
    await page.getByRole('button', { name: '重开面板' }).click();
    await page.getByText('两项任务正在进行', { exact: true }).waitFor();
    await page.evaluate(() => (window as any).copilotTest.setSession('session-two'));
    await page.getByRole('textbox', { name: '给小舱发消息' }).fill('继续');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => turns(page)).toBe(2);
    expect(
      await page.evaluate(() => {
        const p = (window as any).copilotTest.turns[1].input;
        return { sessionId: p.sessionId, history: p.history };
      }),
    ).toEqual({
      sessionId: 'session-two',
      history: [
        { role: 'user', text: '看看工作进度' },
        { role: 'assistant', text: '两项任务正在进行' },
      ],
    });
  } finally {
    await page.close();
  }
}, 15000);
it('aborts on close or scope change and rejects late results without sharing another account history', async () => {
  const page = await open();
  try {
    await page.getByRole('textbox', { name: '给小舱发消息' }).fill('账号A私有问题');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => turns(page)).toBe(1);
    await page.getByRole('button', { name: '关闭小舱', exact: true }).click();
    expect(
      await page.evaluate(() => (window as any).copilotTest.turns[0].input.signal.aborted),
    ).toBe(true);
    await finish(page, 0, '不应出现的晚到回复');
    await page.getByRole('button', { name: '重开面板' }).click();
    expect(await page.getByText('不应出现的晚到回复', { exact: true }).count()).toBe(0);
    await page.evaluate(() => (window as any).copilotTest.setScope('account-b'));
    await page.getByText('你好，我是小舱', { exact: true }).waitFor();
    expect(await page.getByText('账号A私有问题', { exact: true }).count()).toBe(0);
    expect(await page.getByRole('textbox', { name: '给小舱发消息' }).inputValue()).toBe('');
    await page.getByRole('textbox', { name: '给小舱发消息' }).fill('账号B问题');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => turns(page)).toBe(2);
    expect(await page.evaluate(() => (window as any).copilotTest.turns[1].input.history)).toEqual(
      [],
    );
    await page.evaluate(() => (window as any).copilotTest.setScope('account-a'));
    await page.getByRole('log').getByText('账号A私有问题', { exact: true }).waitFor();
    expect(
      await page.evaluate(() => (window as any).copilotTest.turns[1].input.signal.aborted),
    ).toBe(true);
    await finish(page, 1, '账号B晚到回复');
    expect(await page.getByText('账号B晚到回复', { exact: true }).count()).toBe(0);
  } finally {
    await page.close();
  }
}, 15000);
it('deduplicates final speech, reads replies, and ignores recognition and responses after hanging up', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: '开始语音通话', exact: true }).click();
    await say(page, '语音检查');
    await say(page, '语音检查');
    await expect.poll(() => turns(page)).toBe(1);
    await finish(page, 0, '任务已准备好');
    await page.getByText('任务已准备好', { exact: true }).waitFor();
    await expect
      .poll(() => page.evaluate(() => (window as any).copilotTest.voices.at(-1).speaks))
      .toEqual(['任务已准备好']);
    await say(page, '换一个问题');
    await expect.poll(() => turns(page)).toBe(2);
    await page.getByRole('button', { name: '结束语音', exact: true }).click();
    expect(
      await page.evaluate(() => (window as any).copilotTest.turns[1].input.signal.aborted),
    ).toBe(true);
    await finish(page, 1, '挂断后的回复');
    await say(page, '挂断后识别');
    expect(await turns(page)).toBe(2);
    expect(await page.getByText('挂断后的回复', { exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: '开始语音通话', exact: true }).click();
    await say(page, '换一个问题');
    await expect.poll(() => turns(page)).toBe(3);
  } finally {
    await page.close();
  }
}, 15000);
it('keeps a pending reply when background speech arrives and filters unaddressed room conversation in noisy mode', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: '开始语音通话', exact: true }).click();
    await say(page, '打开我的办公室');
    await expect.poll(() => turns(page)).toBe(1);
    await say(page, '欢迎收看');
    expect(await turns(page)).toBe(1);
    expect(
      await page.evaluate(() => (window as any).copilotTest.turns[0].input.signal.aborted),
    ).toBe(false);
    await finish(page, 0, '办公室已打开');
    await page.getByText('办公室已打开', { exact: true }).waitFor();
    await page.evaluate(() => (window as any).copilotTest.voices.at(-1).finishSpeech());
    await page.getByRole('checkbox', { name: '只接收以“小舱”开头的话' }).check();
    await say(page, '下面是体育新闻');
    await say(page, '小舱，今天有什么事');
    await expect.poll(() => turns(page)).toBe(2);
    expect(await page.evaluate(() => (window as any).copilotTest.turns[1].input.text)).toBe(
      '今天有什么事',
    );
    expect(await page.getByRole('log').getByText('下面是体育新闻', { exact: true }).count()).toBe(
      0,
    );
  } finally {
    await page.close();
  }
}, 15000);
it('continues through the composer without a verification prompt or duplicated task', async () => {
  const page = await open();
  try {
    await page.getByRole('textbox', { name: '给小舱发消息' }).fill('安排工作');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => turns(page)).toBe(1);
    await page.evaluate(() => (window as any).copilotTest.turns[0].reject(Error('结果待核对')));
    await page.getByRole('alert').waitFor();
    expect(await page.getByRole('textbox', { name: '给小舱发消息' }).inputValue()).toBe('安排工作');
    expect(await page.getByRole('button', { name: '核对上次结果', exact: true }).count()).toBe(0);
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => turns(page)).toBe(2);
    expect(
      await page.evaluate(() => {
        const t = (window as any).copilotTest.turns;
        return ['text', 'history', 'sessionId', 'requestId'].every(
          (k) => JSON.stringify(t[0].input[k]) === JSON.stringify(t[1].input[k]),
        );
      }),
    ).toBe(true);
    await finish(page, 1, '已核对原结果');
    await page.getByText('已核对原结果', { exact: true }).waitFor();
    expect(await page.getByText('安排工作', { exact: true }).count()).toBe(1);
  } finally {
    await page.close();
  }
}, 15000);
it('opens the resolved session during a voice call and uses it for a spoken follow-up without hanging up', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: '开始语音通话', exact: true }).click();
    await say(page, '打开设计会话');
    await expect.poll(() => turns(page)).toBe(1);
    await page.evaluate(() =>
      (window as any).copilotTest.turns[0].resolve({
        text: '已经打开设计会话',
        openSessionId: 'design-session',
      }),
    );
    await expect
      .poll(() => page.evaluate(() => (window as any).copilotTest.opened))
      .toEqual(['design-session']);
    expect(await page.getByRole('button', { name: '结束语音', exact: true }).isVisible()).toBe(
      true,
    );
    await say(page, '解释这个会话的下一步');
    await expect.poll(() => turns(page)).toBe(2);
    expect(await page.evaluate(() => (window as any).copilotTest.turns[1].input.sessionId)).toBe(
      'design-session',
    );
    expect(await page.evaluate(() => (window as any).copilotTest.voices.at(-1).stops)).toBe(0);
  } finally {
    await page.close();
  }
}, 15000);
it('keeps a session-free voice call listening across three replies and shares its text conversation', async () => {
  const page = await open();
  try {
    await page.evaluate(() => (window as any).copilotTest.setSession(undefined));
    await page.getByRole('textbox', { name: '给小舱发消息' }).fill('今天想聊聊');
    await page.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => turns(page)).toBe(1);
    await finish(page, 0, '我在，随时聊');
    await page.getByText('我在，随时聊', { exact: true }).waitFor();
    await page.getByRole('button', { name: '开始语音通话', exact: true }).click();
    for (let n = 1; n <= 3; n++) {
      await say(page, '继续聊第' + n + '轮');
      await expect.poll(() => turns(page)).toBe(n + 1);
      await finish(page, n, '第' + n + '轮回复');
      await page.getByText('第' + n + '轮回复', { exact: true }).waitFor();
      await page.evaluate(() => (window as any).copilotTest.voices.at(-1).finishSpeech());
      await page.getByText('正在听，你可以直接说', { exact: true }).waitFor();
    }
    expect(
      await page.evaluate(() => {
        const all = (window as any).copilotTest.turns;
        return (
          all.slice(1).every((t: any) => t.input.sessionId === undefined) &&
          all[3].input.history.length === 6 &&
          all[1].input.history[0].text === '今天想聊聊'
        );
      }),
    ).toBe(true);
    expect(await page.evaluate(() => (window as any).copilotTest.voices.at(-1).starts)).toBe(1);
    await say(page, '结束语音通话。');
    await say(page, '不应被发送');
    expect(await turns(page)).toBe(4);
    expect(await page.getByRole('button', { name: '开始语音通话', exact: true }).isVisible()).toBe(
      true,
    );
  } finally {
    await page.close();
  }
}, 15000);
it('bounds long conversation history to the control contract without losing the visible answer', async () => {
  const page = await open();
  try {
    for (let n = 0; n < 9; n++) {
      await page.getByRole('textbox', { name: '给小舱发消息' }).fill('第' + n + '条消息');
      await page.getByRole('button', { name: '发送消息', exact: true }).click();
      await expect.poll(() => turns(page)).toBe(n + 1);
      await finish(page, n, n === 0 ? '长'.repeat(5000) : '回复' + n);
      await page.getByRole('button', { name: '发送消息', exact: true }).waitFor();
    }
    expect(
      await page.evaluate(() =>
        (window as any).copilotTest.turns.every(
          (t: any) =>
            t.input.history.length <= 16 &&
            t.input.history.every((m: any) => m.text.length <= 4000),
        ),
      ),
    ).toBe(true);
    expect(await page.getByText('长'.repeat(5000), { exact: true }).count()).toBe(1);
  } finally {
    await page.close();
  }
}, 20000);
it('sends on Enter but preserves Shift+Enter and Chinese composition', async () => {
  const page = await open();
  try {
    const input = page.getByRole('textbox', { name: '给小舱发消息' });
    await input.fill('第一行');
    await input.press('Shift+Enter');
    expect(await input.inputValue()).toBe('第一行\n');
    expect(await turns(page)).toBe(0);
    await input.evaluate((n) => {
      n.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
      );
      n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, keyCode: 229 }));
    });
    expect(await turns(page)).toBe(0);
    await input.fill('中文输入完成');
    await input.press('Enter');
    await expect.poll(() => turns(page)).toBe(1);
    expect(await page.evaluate(() => (window as any).copilotTest.turns[0].input.text)).toBe(
      '中文输入完成',
    );
  } finally {
    await page.close();
  }
}, 10000);
it('keeps long Chinese turns within the UTF-8 request budget by removing oldest context only', async () => {
  const page = await open();
  try {
    for (let n = 0; n < 7; n++) {
      await page
        .getByRole('textbox', { name: '给小舱发消息' })
        .fill('第' + n + '轮' + '中'.repeat(5000));
      await page.getByRole('button', { name: '发送消息', exact: true }).click();
      await expect.poll(() => turns(page)).toBe(n + 1);
      await finish(page, n, '回答' + n + '文'.repeat(4000));
      await page.getByRole('button', { name: '发送消息', exact: true }).waitFor();
    }
    expect(
      await page.evaluate(() =>
        (window as any).copilotTest.turns.every((t: any) => {
          const { signal, ...body } = t.input;
          return (
            new TextEncoder().encode(JSON.stringify(body)).length <= 96 * 1024 &&
            body.text.length === 5003
          );
        }),
      ),
    ).toBe(true);
    expect(
      await page
        .getByRole('log')
        .getByText('第0轮' + '中'.repeat(5000), { exact: true })
        .count(),
    ).toBe(1);
  } finally {
    await page.close();
  }
}, 20000);
it('fits a short phone viewport with readable input and reachable touch controls', async () => {
  const page = await open();
  try {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--mobile-viewport-height', '330px'),
    );
    const dialog = page.getByRole('dialog', { name: '小舱' });
    expect(
      await dialog.evaluate((n) => {
        const r = n.getBoundingClientRect();
        return r.width <= 320 && r.height <= 330 && r.left >= 0 && r.bottom <= 330;
      }),
    ).toBe(true);
    expect(
      await page
        .getByRole('textbox', { name: '给小舱发消息' })
        .evaluate((n) => parseFloat(getComputedStyle(n).fontSize)),
    ).toBeGreaterThanOrEqual(16);
    for (const name of ['关闭小舱', '开始语音通话'])
      expect(
        await page.getByRole('button', { name, exact: true }).evaluate((n) => {
          const r = n.getBoundingClientRect();
          return r.width >= 44 && r.height >= 44;
        }),
      ).toBe(true);
  } finally {
    await page.close();
  }
}, 10000);
it('keeps the hangup and text composer inside the visible phone area while a keyboard is open', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: '开始语音通话', exact: true }).click();
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--mobile-viewport-height', '330px');
      document.documentElement.dataset.mobileKeyboard = 'true';
    });
    for (const name of ['结束语音', '关闭小舱'])
      expect(
        await page.getByRole('button', { name, exact: true }).evaluate((n) => {
          const r = n.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= 330;
        }),
      ).toBe(true);
    expect(
      await page
        .getByRole('textbox', { name: '给小舱发消息' })
        .evaluate((n) => n.getBoundingClientRect().bottom <= 330),
    ).toBe(true);
  } finally {
    await page.close();
  }
}, 10000);
it('supports a continuous session-free call and short keyboard layout in mobile WebKit', async () => {
  const client = await webkit.launch(),
    page = await open(client);
  try {
    await page.evaluate(() => (window as any).copilotTest.setSession(undefined));
    await page.getByRole('button', { name: '开始语音通话', exact: true }).click();
    for (let n = 0; n < 3; n++) {
      await say(page, '手机聊天' + n);
      await expect.poll(() => turns(page)).toBe(n + 1);
      await finish(page, n, '手机回复' + n);
      await page.getByText('手机回复' + n, { exact: true }).waitFor();
      await page.evaluate(() => (window as any).copilotTest.voices.at(-1).finishSpeech());
      await page.getByText('正在听，你可以直接说', { exact: true }).waitFor();
    }
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--mobile-viewport-height', '330px'),
    );
    expect(
      await page
        .getByRole('button', { name: '结束语音', exact: true })
        .evaluate((n) => n.getBoundingClientRect().bottom <= 330),
    ).toBe(true);
    await page.getByRole('button', { name: '结束语音', exact: true }).click();
    expect(await page.getByRole('button', { name: '开始语音通话', exact: true }).isVisible()).toBe(
      true,
    );
  } finally {
    await client.close();
  }
}, 15000);

it('explains an unsupported account gateway in both languages and retains the draft', async () => {
  const page = await open();
  try {
    const input = page.getByRole('textbox', { name: '给小舱发消息' });
    await input.fill('Hi');
    await input.press('Enter');
    await expect.poll(() => turns(page)).toBe(1);
    const notice = '当前账号网关未提供云舱模型转发，请联系管理员更新网关。无需重新填写 API 密钥。';
    await page.evaluate((message) => window.copilotTest.turns[0].reject(
      Object.assign(Error(message), { code: 'COPILOT_NOT_DISPATCHED' }),
    ), notice);
    const alert = page.getByRole('alert');
    await alert.waitFor();
    expect(await alert.innerText()).toBe(notice);
    await page.evaluate(() => window.copilotTest.changeInterfaceLanguage('en'));
    await expect.poll(() => alert.innerText()).toBe(
      'This account gateway does not support model requests from other devices. Ask your administrator to update the gateway. You don’t need to enter your API key again.',
    );
    expect(await page.getByRole('textbox').inputValue()).toBe('Hi');
    expect(await turns(page)).toBe(1);
  } finally {
    await page.close();
  }
});

it('lets the user send the same words again after a confirmed model failure', async () => {
  const page = await open();
  try {
    const input = page.getByRole('textbox', { name: '给小舱发消息' });
    await input.fill('你好');
    await input.press('Enter');
    await expect.poll(() => turns(page)).toBe(1);
    await page.evaluate(() =>
      (window as any).copilotTest.turns[0].reject(
        Object.assign(Error('暂时没有收到回复。'), { code: 'COPILOT_NOT_DISPATCHED' }),
      ),
    );
    await page.getByRole('alert').waitFor();
    await input.press('Enter');
    await expect.poll(() => turns(page)).toBe(2);
    expect(
      await page.evaluate(
        () => new Set((window as any).copilotTest.turns.map((t: any) => t.input.requestId)).size,
      ),
    ).toBe(2);
    await finish(page, 1, '你好呀');
    await page.getByText('你好呀', { exact: true }).waitFor();
  } finally {
    await page.close();
  }
}, 15000);

it('speaks a simple greeting on the phone immediately, then sends the whole follow-up to the model', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: '开始语音通话' }).click();
    await say(page, '嘿，你好！');
    expect(await page.evaluate(() => window.copilotTest.voices.at(-1).speaks)).toEqual([
      '你好，我在听。',
    ]);
    expect(await turns(page)).toBe(0);
    await say(page, '你好，潮汐是怎么形成的？');
    expect(await turns(page)).toBe(1);
    expect(await page.evaluate(() => window.copilotTest.turns[0].input.history.at(-1).text)).toBe(
      '你好，我在听。',
    );
  } finally {
    await page.close();
  }
});

it.each(['continue', 'interrupt'])(
  'starts the first real sentence before the final response and handles %s',
  async (mode) => {
    const page = await open();
    try {
      await page.getByRole('button', { name: '开始语音通话' }).click();
      await say(page, '解释潮汐。');
      await page.evaluate(() => window.copilotTest.turns[0].preview('月球会吸引海水。'));
      await page.getByText('月球会吸引海水。', { exact: true }).waitFor();
      expect(await page.evaluate(() => window.copilotTest.voices.at(-1).speaks)).toEqual([
        '月球会吸引海水。',
      ]);
      if (mode === 'interrupt') {
        await say(page, '换个话题。');
        expect(await turns(page)).toBe(2);
      }
      await finish(page, 0, '月球会吸引海水。太阳也有影响。');
      await page.evaluate(() => window.copilotTest.voices.at(-1).finishSpeech());
      const spoken = await page.evaluate(() => window.copilotTest.voices.at(-1).speaks);
      expect(spoken).toEqual(
        mode === 'continue' ? ['月球会吸引海水。', '太阳也有影响。'] : ['月球会吸引海水。'],
      );
    } finally {
      await page.close();
    }
  },
);


it('keeps an explicit bold call indicator through a turn and removes it on hangup', async () => {
  const page = await open();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: '开始语音通话' }).click();
    const active = page.getByText('语音通话中', { exact: true });
    await active.waitFor({ timeout: 1500 });
    const end = page.getByRole('button', { name: '结束语音' });
    expect(await end.evaluate(el => Number(getComputedStyle(el).fontWeight))).toBeGreaterThanOrEqual(600);
    expect(await end.locator('path[d="m3 3 18 18"]').count()).toBe(0);
    await say(page, '告诉我一个故事');
    await active.waitFor();
    await finish(page, 0, '这是一个故事。');
    await active.waitFor();
    await end.click();
    expect(await active.count()).toBe(0);
  } finally { await page.close(); }
});


it('replays the existing reply from a tap after silent playback without sending a second model turn', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: '开始语音通话' }).click();
    await say(page, '告诉我一个故事');
    await finish(page, 0, '这是一个故事。');
    await page.getByText('这是一个故事。', { exact: true }).waitFor();
    await page.evaluate(() => {
      const v = (window as any).copilotTest.voices.at(-1);
      v.callbacks.onState('listening', '系统没有开始播放，回复已保留。');
      v.callbacks.onPlaybackBlocked();
    });
    await page.getByRole('button', { name: '播放这条回复' }).click();
    expect(await turns(page)).toBe(1);
    expect(await page.evaluate(() => (window as any).copilotTest.voices.at(-1).speaks)).toEqual(
      ['这是一个故事。', '这是一个故事。'],
    );
  } finally { await page.close(); }
});

it('fits the lightweight welcome and switches palette in place without starting a call or sending a draft', async () => {
  const page = await open();
  try {
    await page.setViewportSize({ width: 1100, height: 880 });
    const panel = page.getByRole('dialog');
    const input = panel.getByRole('textbox');
    const box = (await panel.boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(490);
    const close = (await panel.getByRole('button', { name: '关闭小舱' }).boundingBox())!;
    expect(box.x + box.width - close.x - close.width).toBeLessThanOrEqual(20);
    const colors = new Set<string>();
    for (const theme of ['light', 'dark']) {
      for (const palette of ['square', 'river', 'forest']) {
        await page.evaluate(([t, p]) => window.copilotTest.applyTheme(t, p), [theme, palette]);
        const styles = await panel.evaluate(n => {
          const el = (selector: string) => getComputedStyle(n.querySelector(selector)!);
          const sample = document.createElement('span');
          sample.style.cssText = 'background:var(--white);color:var(--accent)';
          document.body.append(sample);
          const { color, backgroundColor } = getComputedStyle(sample);
          sample.remove();
          return {
            panel: getComputedStyle(n).backgroundColor,
            surface: backgroundColor,
            accent: color,
            icon: el('.copilot-mark').color,
            voice: el('.copilot-call').color,
            outline: el('textarea').outlineStyle,
          };
        });
        expect(styles.panel).toEqual(styles.surface);
        expect(styles.icon).toEqual(styles.accent);
        expect(styles.voice).toEqual(styles.icon);
        expect(styles.outline).toBe('none');
        colors.add(styles.icon);
      }
    }
    expect(colors.size).toBe(6);
    await page.getByRole('button', { name: '帮我理理思路' }).click();
    expect(await input.inputValue()).toBe('帮我理理思路');
    expect(await input.evaluate(n => document.activeElement === n)).toBe(true);
    expect(await turns(page)).toBe(0);
    expect(await page.evaluate(() => window.copilotTest.voices.at(-1).starts)).toBe(0);
    const small = (await input.boundingBox())!.height;
    await input.fill('一行\n'.repeat(30));
    expect((await input.boundingBox())!.height).toBeGreaterThan(small);
    expect(await input.evaluate(n => n.scrollHeight > n.clientHeight)).toBe(true);
    await input.fill('');
    expect((await input.boundingBox())!.height).toBe(small);
  } finally {
    await page.close();
  }
}, 15000);

it('starts fresh without losing the draft and can undo before the first new message', async () => {
  const page = await open();
  try {
    const input = page.getByRole('textbox');
    const start = page.getByRole('button', { name: '新对话' });
    await input.fill('第一段');
    await input.press('Enter');
    await expect.poll(() => turns(page)).toBe(1);
    expect(await start.isDisabled()).toBe(true);
    await finish(page, 0, '第一条回复');
    await input.fill('我还没写完');
    await start.click();
    expect(await input.inputValue()).toBe('我还没写完');
    expect(await page.getByText('第一条回复').count()).toBe(0);
    await page.getByRole('button', { name: '返回上一段' }).click();
    await page.getByText('第一条回复').waitFor();
    await start.click();
    await input.press('Enter');
    await expect.poll(() => turns(page)).toBe(2);
    expect(await page.evaluate(() => window.copilotTest.turns[1].input.history)).toEqual([]);
    expect(await page.getByRole('button', { name: '返回上一段' }).count()).toBe(0);
  } finally {
    await page.close();
  }
});

it('mutes input without ending the call and switches to typing without aborting a pending reply', async () => {
  const page = await open();
  try {
    const input = page.getByRole('textbox');
    await input.fill('未发送的草稿');
    await page.getByRole('button', { name: '开始语音通话' }).click();
    await page.getByRole('button', { name: '静音', exact: true }).click();
    await page.getByText('麦克风已静音').waitFor();
    expect(await page.evaluate(() => window.copilotTest.voices.at(-1).muted)).toBe(true);
    await say(page, '未解除静音');
    expect(await turns(page)).toBe(0);
    await page.getByRole('button', { name: '取消静音' }).click();
    await say(page, '请继续');
    await expect.poll(() => turns(page)).toBe(1);
    await page.getByRole('button', { name: '转为打字' }).click();
    expect(await input.evaluate(n => document.activeElement === n)).toBe(true);
    expect(await input.inputValue()).toBe('未发送的草稿');
    expect(await page.evaluate(() => window.copilotTest.voices.at(-1).stops)).toBe(1);
    expect(await page.evaluate(() => window.copilotTest.turns[0].input.signal.aborted)).toBe(false);
    await say(page, '已经停止识别');
    await finish(page, 0, '已转到文字。');
    await page.getByText('已转到文字。').waitFor();
    expect(await turns(page)).toBe(1);
    expect(await page.evaluate(() => window.copilotTest.voices.at(-1).speaks)).toEqual([]);
  } finally {
    await page.close();
  }
});

it('switches the name on the open panel without editing a draft mentioning another assistant', async () => {
  const page = await open();
  try {
    const draft = 'Compare Microsoft Copilot with 小舱';
    await page.getByRole('textbox', { name: '给小舱发消息' }).fill(draft);
    await page.evaluate(() => window.copilotTest.changeInterfaceLanguage('en'));
    const panel = page.getByRole('dialog', { name: 'Clouie', exact: true });
    await panel.getByRole('heading', { name: 'Hi, I’m Clouie' }).waitFor();
    await panel.getByRole('button', { name: 'Close Clouie' }).waitFor();
    expect(await panel.getByRole('textbox', { name: 'Send a message to Clouie' }).inputValue()).toBe(draft);
    await page.evaluate(() => window.copilotTest.changeInterfaceLanguage('zh-CN'));
    expect(await page.getByRole('textbox', { name: '给小舱发消息' }).inputValue()).toBe(draft);
    expect(await turns(page)).toBe(0);
  } finally {
    await page.close();
  }
});

it('keeps translated voice controls usable and honors their spoken instructions', async () => {
  const page = await open();
  try {
    await page.evaluate(() => window.copilotTest.changeInterfaceLanguage('en'));
    await page.getByRole('button', { name: 'Start a voice call' }).click();
    await page.getByRole('checkbox', { name: /Clouie/ }).check();
    await say(page, 'End the voice call.');
    await say(page, 'Copilot, end the voice call.');
    await say(page, 'ClouieX, start a chat.');
    await page.getByRole('button', { name: 'Switch to text' }).waitFor();
    expect(await turns(page)).toBe(0);
    await say(page, 'clouie, what is next?');
    await expect.poll(() => turns(page)).toBe(1);
    expect(await page.evaluate(() => window.copilotTest.turns[0].input.text)).toBe('what is next?');
    await say(page, 'Clouie, end the voice call.');
    await page.getByRole('button', { name: 'Start a voice call' }).waitFor();
    expect(await turns(page)).toBe(1);
  } finally {
    await page.close();
  }
});
