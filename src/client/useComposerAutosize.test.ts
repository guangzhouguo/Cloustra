import { afterEach, expect, it, vi } from 'vitest';
import { resizeComposerInput } from './useComposerAutosize';

afterEach(() => vi.unstubAllGlobals());

function textareaFixture(overrides: Partial<CSSStyleDeclaration> = {}) {
  const computed = {
    boxSizing: 'border-box', minHeight: '44px', maxHeight: '100px',
    paddingTop: '10px', paddingBottom: '10px', borderTopWidth: '0px', borderBottomWidth: '0px',
    ...overrides,
  };
  let contentHeight = 44;
  const input = {
    style: { height: '100px' },
    // scrollHeight cannot fall below the current box until height is reset.
    get scrollHeight() { return Math.max(contentHeight, parseFloat(this.style.height) || 0); },
  } as HTMLTextAreaElement;
  vi.stubGlobal('getComputedStyle', () => computed);
  return { input, content: (height: number) => { contentHeight = height; }, computed };
}

it('shrinks a cleared draft to one line after a multiline draft reaches its cap', () => {
  const f = textareaFixture();
  f.content(164);
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('100px');
  f.content(44);
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('44px');
});

it('includes borders without counting padding twice for border-box inputs', () => {
  const f = textareaFixture({ borderTopWidth: '1px', borderBottomWidth: '2px' });
  f.content(68);
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('71px');
});

it('removes padding from the CSS height of content-box inputs', () => {
  const f = textareaFixture({ boxSizing: 'content-box', minHeight: '24px', borderTopWidth: '1px', borderBottomWidth: '1px' });
  f.content(68);
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('48px');
});

it('uses updated CSS bounds after the layout changes', () => {
  const f = textareaFixture();
  f.content(160);
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('100px');
  f.computed.maxHeight = '180px';
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('160px');
  f.content(20);
  f.computed.minHeight = '58px';
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('58px');
});

it('respects an uncapped input and lets the CSS minimum win over a smaller maximum', () => {
  const f = textareaFixture({ maxHeight: 'none' });
  f.content(220);
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('220px');
  f.computed.minHeight = '60px';
  f.computed.maxHeight = '40px';
  resizeComposerInput(f.input);
  expect(f.input.style.height).toBe('60px');
});
