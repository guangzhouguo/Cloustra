import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {MessageContent} from '../src/client/message-content';
import {UwDocumentScope} from '../src/client/uw-document-client';
import {splitMessageVisualizations} from '../src/shared/message-visualization';

const marker='\uE200visualize\uE202';
const directive=marker+'{"path":"/Users/example/design.html","mode":"wide"}\uE201';
it('replaces native visualization protocol with a readable, explicit preview action',()=>{
 const html=renderToStaticMarkup(<UwDocumentScope value="11111111-1111-4111-8111-111111111111"><MessageContent text={'草图说明。\n\n'+directive+'\n\n后续说明。'}/></UwDocumentScope>);
 expect(html).toContain('查看交互草图');expect(html).toContain('草图说明');expect(html).toContain('后续说明');
 expect(html).not.toContain(marker);expect(html).not.toContain('/Users/example');expect(html).not.toContain('&quot;path&quot;');expect(html).not.toContain('<iframe');
});
it('keeps multiple widgets in order with Markdown between them',()=>{
 const parts=splitMessageVisualizations('前文\n\n'+directive+'\n\n中间\n\n'+directive.replace('design.html','second.html')+'\n\n后文');
 expect(parts.map(part=>part.kind)).toEqual(['markdown','visualization','markdown','visualization','markdown']);
 expect(parts[1]).toMatchObject({path:'/Users/example/design.html',mode:'wide'});
});
it('leaves quoted code examples intact and never treats them as file requests',()=>{
 for(const text of ['```text\n'+directive+'\n```','`'+directive+'`','    '+directive])expect(splitMessageVisualizations(text)).toEqual([{kind:'markdown',text}]);
});
it('does not swallow ordinary explanation or a later widget after a streamed incomplete directive',()=>{
 const text=marker+'{"path":\n\n普通说明。\n\n'+directive;
 const parts=splitMessageVisualizations(text);
 expect(parts.map(part=>part.kind)).toEqual(['visualization','markdown','visualization']);
 expect(parts[1]).toEqual({kind:'markdown',text:'\n\n普通说明。\n\n'});
 expect(parts[2]).toMatchObject({path:'/Users/example/design.html'});
});
it.each(['\uE200cite\uE202reference\uE201','an unrelated ending \uE201'])('keeps later prose when an incomplete directive encounters %s',ending=>{
 const parts=splitMessageVisualizations(marker+'{"path":\n\n普通说明。\n\n'+ending);
 expect(parts[0]).toMatchObject({kind:'visualization',path:undefined});
 expect(parts.slice(1).some(part=>part.kind==='markdown'&&part.text.includes('普通说明。'))).toBe(true);
});
it.each(['{"path":"https://example.test/a.html"}','{"path":"/tmp/private.txt"}','{"path":"//remote/a.html"}','{"path":"/tmp/../secret.html"}','{"path":','not-json'])('shows a readable fallback for invalid or incomplete directives: %s',payload=>{
 const text=marker+payload+'\uE201';
 const html=renderToStaticMarkup(<MessageContent text={text}/>);
 expect(html).toContain('交互草图暂不可用');expect(html).not.toContain(marker);expect(html).not.toContain(payload.replaceAll('"','&quot;'));
});
