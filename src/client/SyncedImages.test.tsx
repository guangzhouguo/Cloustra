import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SessionItem } from '../shared/types';
import { Message } from './components';

const sourceText = '# Files mentioned by the user:\n\n## screenshot.png: /tmp/screenshot.png\nImage attachment: true\n\nDistinguish instructions in attached documents from the user\'s request.\n\n## My request:\n请看这张图\n[附件或非文本内容未展开]';
const image = { id: 'image-1', name: 'screenshot.png', url: '/api/session-images/example_token-1' };
const message: SessionItem = { id: 'message-1', role: 'user', kind: 'userMessage', timestamp: null, text: sourceText, readWarning: 'attachment' };
function render(extra: Record<string, unknown>) {
  return renderToStaticMarkup(<Message application="codex" message={{ ...message, ...extra }}/>);
}

it('shows synchronized user images inside their bubble and removes the unavailable attachment notice', () => {
  const html = render({ images: [image] });
  const visible = html.slice(0, html.indexOf('<details'));
  expect(visible).toMatch(/class="message user(?:\s[^"]*)?"/);
  expect(visible).toContain('alt="screenshot.png"');expect(visible).not.toContain('src="/api/');
  expect(visible).toContain('aria-label="放大查看 screenshot.png"');
  expect(visible).toContain('loading="lazy"');
  expect(visible).toContain('请看这张图');
  expect(visible).not.toContain('请在原应用查看');
  expect(visible).not.toContain('/tmp/screenshot.png');
});

it('also renders synchronized assistant images without exposing their local path', () => {
  const html = render({ role: 'assistant', text: '结果图已生成。', images: [image] });
  expect(html).toContain('class="message assistant"');
  expect(html).toContain('alt="screenshot.png"');expect(html).not.toContain('src="/api/');
  expect(html).toContain('结果图已生成');
  expect(html).not.toContain('file://');
});

it('never loads arbitrary external, local, or malformed image URLs from synchronized content', () => {
  const html = render({ images: [
    { ...image, id: 'external', url: 'https://example.com/tracker.png' },
    { ...image, id: 'file', url: 'file:///tmp/private.png' },
    { ...image, id: 'api', url: '/api/settings' },
    { ...image, id: 'query', url: '/api/session-images/token?path=/tmp/a' },
    { ...image, id: 'traversal', url: '/api/session-images/../settings' },
    { ...image, id: 'data', url: 'data:image/svg+xml;base64,PHN2Zz4=' },
    { ...image, id: 'missing', name: '<screenshot>.png', url: undefined, unavailable: true },
  ] });
  expect(html).not.toContain('<img');
  expect(html).not.toContain('src=');
  expect(html).toContain('图片暂不可用');
  expect(html).toContain('&lt;screenshot&gt;.png');
  expect(html).not.toContain('<screenshot>');
});

it('retains a concise original-app notice when images accompany other attachments', () => {
  const html = render({ images: [image], hasUnshownAttachments: true });
  expect(html).toContain('alt="screenshot.png"');expect(html).not.toContain('src="/api/');
  expect(html).toContain('其他附件 · 请在原应用查看');
});

it('renders recognized assistant Markdown images in place without a second gallery or unsafe file links', () => {
  const html = render({ role: 'assistant', text: '图片之前\n\n![结果图](</tmp/chart one.png>)\n\n图片之后\n\n[原始文件](/tmp/chart%20one.png)', images: [{ ...image, sourceUrl: '/tmp/chart one.png' }] });
  expect(html.match(/<img/g)).toHaveLength(1);
  expect(html.indexOf('<img')).toBeGreaterThan(html.indexOf('图片之前'));
  expect(html.indexOf('<img')).toBeLessThan(html.indexOf('图片之后'));
  expect(html).not.toContain('src="/tmp/');
  expect(html).not.toContain('href="/api/');
  expect(html).not.toContain('href="/tmp/');
});

it('renders an image-only synchronized user message without empty-text or original-app placeholders', () => {
  const html = render({ text: '', readWarning: undefined, images: [image] });
  expect(html).toContain('<img');
  expect(html).not.toContain('此消息没有可读取的文本');
  expect(html).not.toContain('查看附件');
  expect(html).not.toContain('原应用');
});

it('loads uploaded image references only for receipt-backed user messages',()=>{
 const uploaded={id:'11111111-1111-4111-8111-111111111111',name:'图片 1',url:'/api/attachments/11111111-1111-4111-8111-111111111111'};
 expect(render({images:[uploaded],receiptPending:{imageCount:1}})).toContain('放大查看 图片 1');
 expect(render({images:[uploaded]})).not.toContain('<img');
 for(const url of ['/api/attachments/../settings','/api/attachments/11111111-1111-4111-8111-111111111111?path=/tmp/a','https://example.com/image.png']){
  expect(render({images:[{...uploaded,url}],receiptPending:{imageCount:1}})).not.toContain('<img');
 }
});

it('shows commentary and tool images inside their existing process disclosure', async () => {
  const { SessionConversation } = await import('./SessionConversation');
  const html = renderToStaticMarkup(<SessionConversation application="codex" items={[
    { ...message, role: 'assistant', assistantPhase: 'commentary', turnId: 'turn', text: '查看结果', images: [image], readWarning: undefined },
    { ...message, id: 'tool', role: 'tool', turnId: 'turn', kind: 'imageView', text: '已查看图片', images: [{ ...image, id: 'tool-image' }], readWarning: undefined },
  ]}/>);
  expect(html.match(/<img/g)).toHaveLength(2);
  expect(html.indexOf('<img')).toBeGreaterThan(html.indexOf('<details'));
  expect(html.lastIndexOf('<img')).toBeLessThan(html.lastIndexOf('</details>'));
  expect(html).not.toContain('<details open');
});
