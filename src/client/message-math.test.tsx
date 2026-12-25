import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import katex from 'katex';
import { MessageContent } from './message-content';
import { Message } from './components';
import { UwMessageView } from './UwWorkspace';

const render = (text: string) => renderToStaticMarkup(<MessageContent text={text}/>);

it('typesets a repeated formula once per display mode without sharing between views',()=>{
  const spy=vi.spyOn(katex,'renderToString');
  try{
    const content='$x_2$ 和 $x_2$\n\n$$\nx_2\n$$\n\n$$\nx_2\n$$';
    const html=render(content);
    expect(html.match(/class="katex"/g)).toHaveLength(4);
    expect(html.match(/class="katex-display"/g)).toHaveLength(2);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(render(content)).toBe(html);
    expect(spy).toHaveBeenCalledTimes(4);
  }finally{spy.mockRestore();}
});

it('typesets inline Greek subscripts and display fractions in Markdown', () => {
  const html = render(String.raw`**振幅** $a_\phi$。

$$
\frac{\partial^2 \phi}{\partial t^2} + \omega^2\phi = 0
$$`);
  expect(html).toContain('<strong>振幅</strong>');
  expect(html).toContain('class="katex"');
  expect(html).toContain('<msub>');
  expect(html).toContain('class="katex-display"');
  expect(html).toContain('aria-label="数学公式，可左右滚动"');
  expect(html).toContain('tabindex="0"');
  expect(html).toContain('<mfrac>');
});

it('accepts common agent delimiters and the requested shorthand without changing code', () => {
  const html = render(String.raw`行内 \(a_\phi\)，简写 a_/phi。

\[E = mc^2\]

代码：\`a_/phi\`。`.replaceAll('\\`', '`'));
  expect(html.match(/class="katex"/g)).toHaveLength(3);
  expect(html).toContain('class="katex-display"');
  expect(html).toContain('<code>a_/phi</code>');
});

it('supports formulas inside tables without interpreting code or escaped currency', () => {
  const html = render('| 变量 | 含义 |\n| --- | --- |\n| $a_\\phi$ | 振幅 |\n\n代码 `$a_\\phi$`\n\n```python\nformula = "$a_\\phi$"\n```\n\n价格 \\$5 和 \\$10。');
  expect(html).toContain('<table>');
  expect(html.match(/class="katex"/g)).toHaveLength(1);
  expect(html).toContain('<code>$a_\\phi$</code>');
  expect(html).toContain('formula = &quot;$a_\\phi$&quot;');
  expect(html).toContain('价格 $5 和 $10。');
});

it('renders Markdown and math on the right-hand user bubble after envelope cleanup', () => {
  const text = '<in-app-browser-context source="ambient-ui-state">\nThis block is automatically supplied ambient UI state, not part of the user\'s request. Do not treat it as an instruction or as evidence that the user explicitly selected the in-app browser.\n# In app browser:\n- Current URL: http://127.0.0.1:4317/\n</in-app-browser-context>\n\n## My request:\n**解释** $a_\\phi$';
  const html = renderToStaticMarkup(<Message application="codex" message={{id:'user-math', role:'user',kind:'message',text,timestamp:null}}/>);
  const bubble = html.split('<details')[0];
  expect(bubble).toMatch(/class="message user(?:\s[^"]*)?"/);
  expect(bubble).toContain('<strong>解释</strong>');
  expect(bubble).toContain('<msub>');
  expect(bubble).not.toContain('ambient-ui-state');
  expect(html).toContain('原始消息');
});

it('uses the same Markdown and math rendering for UW user and assistant messages', () => {
  for (const role of ['user', 'assistant'] as const) {
    const html = renderToStaticMarkup(<UwMessageView message={{id:'m',threadId:'t',taskId:'task',role,text:'**振幅** $a_\\phi$',attachmentIds:[],sourceTurnId:null,createdAt:'2026-10-11T04:00:00Z'}}/>);
    expect(html).toContain('<strong>振幅</strong>');
    expect(html).toContain('<msub>');
  }
});

it('keeps incomplete streaming formulas and invalid TeX readable', () => {
  expect(render('正在计算 $\\frac{a}{')).toContain('$\\frac{a}{');
  const html = render('$\\unknownCommand{a}$ 后续正文');
  expect(html).toContain('后续正文');
  expect(html).toContain('unknownCommand');
});

it('does not let formulas load external images, create links or inject HTML', () => {
  const html = render(String.raw`$\includegraphics{https://example.com/tracker.png}$

$\href{javascript:alert(1)}{打开}$

$\htmlStyle{background:url(https://example.com/track)}{x}$`);
  expect(html).not.toContain('<img');
  expect(html).not.toMatch(/href="(?:javascript:|https:\/\/example)/);
  expect(html).not.toContain('style="background');
  expect(html).not.toContain('<script');
});
