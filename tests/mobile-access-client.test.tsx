import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { isPairingCodeValid, MobileAccessGate, safeMobileUrl } from '../src/client/MobileAccess';
import { shouldSendOnEnter } from '../src/client/mobile';

it('does not mount private workspace content before access is checked', () => {
  const html = renderToStaticMarkup(<MobileAccessGate><section>PRIVATE_SESSION_CONTENT</section></MobileAccessGate>);
  expect(html).not.toContain('PRIVATE_SESSION_CONTENT');
  expect(html).toContain('正在连接云舱');
});

it('allows only clean HTTPS pairing addresses', () => {
  expect(safeMobileUrl('https://my-mac.tailnet.ts.net/')).toBe('https://my-mac.tailnet.ts.net/');
  for (const value of ['javascript:alert(1)', 'http://example.com', 'https://user:secret@example.com', 'https://example.com/?token=secret', 'https://example.com/#secret', undefined]) expect(safeMobileUrl(value)).toBeNull();
});

it('preserves newline and composition on a touch keyboard while keeping desktop Enter send', () => {
  const enter = { key: 'Enter', shiftKey: false, isComposing: false };
  expect(shouldSendOnEnter(enter, true)).toBe(false);
  expect(shouldSendOnEnter(enter, false)).toBe(true);
  expect(shouldSendOnEnter({ ...enter, isComposing: true }, false)).toBe(false);
  expect(shouldSendOnEnter({ ...enter, shiftKey: true }, false)).toBe(false);
});

it('does not send while Safari confirms an IME candidate or while Enter is held down', () => {
  const enter = { key: 'Enter', shiftKey: false, isComposing: false };
  // Safari can end composition before keydown; 229 still identifies the IME key.
  expect(shouldSendOnEnter({ ...enter, keyCode: 229 }, false)).toBe(false);
  expect(shouldSendOnEnter({ ...enter, repeat: true }, false)).toBe(false);
});


it('accepts a six-digit fixed code or an eight-digit pairing code, preserving leading zeroes', () => {
  for (const value of ['123456', '000007', '12345678', '00000001']) {
    expect(isPairingCodeValid(value)).toBe(true);
  }
});

it('rejects seven-digit codes and malformed codes before submitting either pairing form', () => {
  for (const value of ['', '12345', '1234567', '123456789', ' 123456', '123456 ', '123 456', '123abc', '１２３４５６', '123456\n']) {
    expect(isPairingCodeValid(value)).toBe(false);
  }
});
