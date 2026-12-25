import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {SessionConversation} from '../src/client/SessionConversation';
import {UwConversation} from '../src/client/UwWorkspace';
import {UwDocumentScope} from '../src/client/uw-document-client';
import type {SessionDetail,SessionItem} from '../src/shared/types';
import type {UwPdfPreview} from '../src/shared/uw';

const item=(text:string,id='answer'):SessionItem=>({id,role:'assistant',kind:'agentMessage',assistantPhase:'final',timestamp:null,text});
const preview:UwPdfPreview={id:'preview',sourceItemId:'answer',name:'report.pdf',sourceLabel:'PDF',pageCount:35,pages:[{page:1,url:'/api/uw/pdf/token/page/1'}],originalUrl:'/api/uw/pdf/token/original'};
const render=(text:string,files:UwPdfPreview[]=[preview])=>renderToStaticMarkup(<UwDocumentScope.Provider value="thread"><SessionConversation application="codex" items={[item(text)]} filePreviews={files}/></UwDocumentScope.Provider>);

it('replaces the native file link with exactly one preview inside its original reply',()=>{
  const html=render('已修改。\n\n[report.pdf](/tmp/report.pdf)\n\n下一步继续核对。');
  expect(html.match(/class="[^"]*uw-pdf-card/g)).toHaveLength(1);
  expect(html).toContain('PDF · 35 页');
  expect(html).not.toContain('message-artifact-link');
  expect(html).not.toContain('加入 Magic Space');
  expect(html.indexOf('uw-pdf-card')).toBeGreaterThan(html.indexOf('已修改。'));
  expect(html.indexOf('uw-pdf-card')).toBeLessThan(html.indexOf('下一步继续核对。'));
  expect(html.indexOf('uw-pdf-card')).toBeLessThan(html.indexOf('</article>'));
});
it('renders the file card before metadata arrives, including an older host without thumbnail support',()=>{
  const detail={session:{id:'thread',provider:'codex'},items:[item('[report.pdf](/tmp/report.pdf)')]} as SessionDetail;
  const html=renderToStaticMarkup(<UwConversation detail={detail} active={false}/>);
  expect(html.match(/class="[^"]*uw-pdf-card/g)).toHaveLength(1);
  expect(html).toContain('阅读 report.pdf');
  expect(html).not.toContain('message-artifact-link');
});
it.each([':codex-file-citation{path="/tmp/report.pdf" purpose="output"}','文件：`/tmp/report.pdf`','文件：/tmp/report.pdf'])('uses the same preview for a native output reference: %s',text=>{
  const html=render(text);
  expect(html.match(/class="[^"]*uw-pdf-card/g)).toHaveLength(1);
  expect(html).not.toContain('/tmp/report.pdf');
});
it('does not assign the thumbnail of one file to a different file with the same name',()=>{
  const html=render('[一](/tmp/a/report.pdf) [二](/tmp/b/report.pdf)');
  expect(html.match(/class="[^"]*uw-pdf-card/g)).toHaveLength(2);
  expect(html).not.toContain('PDF · 35 页');
  expect(html).not.toContain('/api/uw/pdf/token/page/1');
});
it('keeps examples literal and never creates a file card from a fenced code sample',()=>{
  const html=render('```text\n[report.pdf](/tmp/report.pdf)\n```');
  expect(html).not.toContain('uw-pdf-card');
  expect(html).toContain('<pre><code');
});

it('preserves percent characters in an encoded filename',()=>{
  const html=render('[结果](/tmp/progress%20100%25.pdf)',[]);
  expect(html).toContain('progress 100%.pdf');
  expect(html.match(/class="[^"]*uw-pdf-card/g)).toHaveLength(1);
});

it.each([
  '[first][id]\n\n[id]: /tmp/report.pdf',
  '[报告 /tmp/report.pdf](/tmp/report.pdf)',
  '[an output `/tmp/report.pdf`](/tmp/report.pdf)',
])('preserves existing Markdown link structures: %s',text=>{
  const html=render(text,[]);
  expect(html.match(/class="[^"]*uw-pdf-card/g)).toHaveLength(1);
  expect(html).not.toContain('/tmp/report.pdf');
  expect(html).not.toContain('[first]');
  expect(html).not.toContain('[报告');
  expect(html).not.toContain('[an output');
});
it.each(['/tmp/a%2520.pdf','`/tmp/a%2520.pdf`',':codex-file-citation{path="/tmp/a%2520.pdf" purpose="output"}'])('preserves the identity of a percent-encoded output: %s',text=>{
  const html=render(text,[]);
  expect(html).toContain('阅读 a%20.pdf');
  expect(html).not.toContain('阅读 a .pdf');
});

it.each(['/tmp/a%26amp%3B.pdf','`/tmp/a%26amp%3B.pdf`',':codex-file-citation{path="/tmp/a%26amp%3B.pdf" purpose="output"}'])('preserves entity-like characters in output filenames: %s',text=>{
  expect(render(text,[])).toContain('阅读 a&amp;amp;.pdf');
});

it('retains the exact file target on cards and page links for the location action',()=>{
  const html=render('[一](/tmp/a/report.pdf) 和 [二](/tmp/b/report.pdf#page=2)');
  expect(html.match(/data-session-file=""/g)).toHaveLength(2);
});

it.each([
  ['报告.PPT','PowerPoint'],['会议.pptx','PowerPoint'],['旧稿.doc','Word'],['说明.docx','Word'],['预算.xlsx','Excel'],
  ['笔记.note','Notability'],['记录.ntb','Notability'],['图.png','图片'],['报告.pdf','PDF'],
])('opens a bare %s from a message without needing thumbnail metadata', (name,label)=>{
  const html=render('文件：/tmp/'+name+'。',[]);
  expect(html).toContain('阅读 '+name);
  expect(html).toContain(label+' 文件：'+name);
  expect(html).not.toContain('加入 Magic Space');
});

it.each(['md','html','py','tex','csv','tsx','json','yml','swift'])('offers a bare .%s text path as a single preview action',ext=>{
  const html=render('（./说明.'+ext+'）',[]);
  expect(html.match(/class="[^"]*uw-pdf-card/g)).toHaveLength(1);
  expect(html).toContain('阅读 说明.'+ext);
});

it('keeps the full PowerPoint filename when a local Markdown destination contains spaces',()=>{
  const html=render('[阅读报告](/tmp/项目 讲解 (新版).pptx)',[]);
  expect(html).toContain('阅读 项目 讲解 (新版).pptx');
  expect(html.match(/class="[^"]*uw-pdf-card/g)).toHaveLength(1);
  expect(html).not.toContain('/tmp/');
});

it('keeps unknown bare paths, unsafe destinations and fenced examples inert',()=>{
  const html=render('/tmp/sample.unknown\n/api/settings.ppt\njavascript:/tmp/unsafe.ppt\n\n```text\n./report.ppt\n```',[]);
  expect(html).not.toContain('uw-pdf-card');
});
