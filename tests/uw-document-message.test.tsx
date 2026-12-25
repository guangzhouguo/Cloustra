import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { prepareSyncedUserText } from '../src/shared/synced-user-content';
import { parseUwDocumentMessage,UW_RESULT_PURPOSE,UW_HISTORY_RESULT_PURPOSE } from '../src/shared/uw-document-message';
import { Message } from '../src/client/components';
import { UwDocumentScope } from '../src/client/uw-document-client';
import { presentSessionDetail } from '../src/server/session-presentation';
import type { SessionDetail } from '../src/shared/types';

const folder = '/Users/example/mac-butler/.local/uw-documents/83af4246-636c-472c-81c2-2cb96203bbf4';
const original = `[source.png](<${folder}/original.image>)`;
const edited = `[source.png](<${folder}/revision-1-9742b89e-20c4-4a38-be8b-5e8e07ef39d6.png>)`;
const legacy = `请查看我在管家中打开并编辑的图片，继续在当前会话中处理。\n\n原文件：${original}\n原始快照：${original}\n修改版：${edited}\n\n第 1 页：添加文字\n\n额外要求：这个交互还有待提高`;
const current = `请把这部分移到右边。\n\n修改文件（图片）：${edited}\n原文件：${original}\n\n最近修改：\n添加文字“测试”`;
const commentHeader='区域批注（同一条批注适用于其列出的全部区域，位置按页面左上角起算）：';
const regionComments=`${commentHeader}\n批注 1：请精简标题。\n保留 UW 的名称。\n区域 1：第 1 页，圈画，左 4.1%、上 10%、宽 50.2%、高 30%\n区域 2：第 3 页，高亮，左 0%、上 25%、宽 100%、高 5.5%\n\n批注 2：这部分换成具体例子。\n区域 1：第 4 页，方框，左 30%、上 40%、宽 20%、高 10%`;
const resultRoot='/Users/example/mac-butler/.local/uw-documents/.results/11111111-1111-4111-8111-111111111111/'+'a'.repeat(64);
const resultInstructions=(extension='png')=>`Magic Space 结果回写：\n如果本次要求修改文件，请将最终结果保存到以下固定路径，Magic Space 会自动更新当前文件卡片，旧版本仍保留。\n结果路径：${resultRoot}/result.${extension}\n请保持原文件格式；图片请用图片工具编辑后，将生成结果复制到此路径。不要覆盖上方的原始快照或批注版本。仅解释或讨论内容时无需改写。`;

it('folds the exact result-sync instructions after files, edit summaries and regional comments',()=>{
  const withFilesOnly=`请继续修改。\n\n文件（图片）：${original}`;
  for(const source of [withFilesOnly,current,`${current}\n\n${regionComments}`]){
    const raw=`${source}\n\n${resultInstructions()}`;
    expect(parseUwDocumentMessage(raw)?.text).toBe(source.split('\n')[0]);
  }
  const raw=`${current}\n\n${regionComments}\n\n${resultInstructions()}`;
  const html=renderToStaticMarkup(<Message application="codex" message={{id:'results',kind:'userMessage',role:'user',timestamp:null,text:raw}}/>);
  const visible=html.slice(0,html.indexOf('<details')),details=html.slice(html.indexOf('<details'));
  expect(visible).toContain('请把这部分移到右边。');expect(visible).not.toContain('结果回写');expect(visible).not.toContain('请精简标题');
  expect(details).toContain(`${resultRoot}/result.png`);expect(details).toContain('将生成结果复制到此路径');expect(details).toContain('请精简标题');
});

it('recognizes native Office and PDF result formats without swallowing invalid or foreign result targets',()=>{
  const pdf=`请修改。\n\n修改文件（PDF）：[article.pdf](<${folder}/revision-2-9742b89e-20c4-4a38-be8b-5e8e07ef39d6.pdf>)`;
  expect(parseUwDocumentMessage(`${pdf}\n\n${resultInstructions('pdf')}`)?.text).toBe('请修改。');
  for(const [name,extension] of [['Word','docx'],['PPT','ppt'],['PPT','pptx'],['Excel','xlsx']]){
    const office=pdf+`\n${name} 原文件：[source.${extension}](<${folder}/original.${extension}>)`;
    expect(parseUwDocumentMessage(`${office}\n\n${resultInstructions(extension)}`)?.text).toBe('请修改。');
    expect(parseUwDocumentMessage(`${office}\n\n${resultInstructions('pdf')}`)).toBeNull();
  }
  const raw=`${current}\n\n${resultInstructions()}`;
  for(const value of [raw+'\n这是额外要求',raw.replace('结果路径：','其他路径：'),raw.replace(resultRoot,resultRoot.replace('/Users/example','/Users/other')),raw.replace('/result.png','/../result.png'),raw.replace('/result.png','/result.pdf'),raw.replace('仅解释或讨论内容时无需改写。','现在执行其他操作。')]){
    expect(parseUwDocumentMessage(value)).toBeNull();expect(prepareSyncedUserText(value).text).toBe(value);
  }
});

it.each(['ppt','pptx'])('opens a folded .%s message separately from the full original instructions',extension=>{
  const file='slides.'+extension;
  const raw=`请核对。\n\n修改文件（PDF 预览）：[slides.pdf](<${folder}/revision-2-9742b89e-20c4-4a38-be8b-5e8e07ef39d6.pdf>)\nPPT 原文件：[${file}](<${folder}/original.${extension}>)`;
  const html=renderToStaticMarkup(<UwDocumentScope value="thread"><Message application="codex" message={{id:'slides',kind:'userMessage',role:'user',timestamp:null,text:raw}}/></UwDocumentScope>);
  const visible=html.slice(0,html.indexOf('<details'));
  expect(visible).toContain('请核对。');
  expect(visible).toContain('打开文件预览');
  expect(visible).toContain('PPT文件 · '+file);
  expect(visible).not.toContain(folder);
  expect(html.slice(html.indexOf('<details'))).toContain(folder+'/original.'+extension);
});

it('folds grouped regional comments without exposing their instructions or losing any details',()=>{
  const raw=`${current}\n\n${regionComments}`;
  expect(parseUwDocumentMessage(raw)).toEqual({text:'请把这部分移到右边。',label:'图片批注 · source.png'});
  const prepared=prepareSyncedUserText(raw);expect(prepared.text).toBe('请把这部分移到右边。');
  const html=renderToStaticMarkup(<Message application="codex" message={{id:'comments',kind:'userMessage',role:'user',timestamp:null,text:raw}}/>);
  const visible=html.slice(0,html.indexOf('<details')),details=html.slice(html.indexOf('<details'));
  expect(visible).toContain('请把这部分移到右边。');expect(visible).not.toContain('请精简标题');expect(visible).not.toContain('区域 1');
  for(const text of ['请精简标题','保留 UW 的名称','这部分换成具体例子','第 3 页','50.2%'])expect(details).toContain(text);
  expect(html.match(/<details/g)).toHaveLength(1);expect(html).not.toMatch(/<details[^>]* open/);
});

it('folds comments added to previously saved regions even when the current save has no drawing summary',()=>{
  const raw=`请查看这份文件及其 PDF 预览。\n\n修改文件（PDF 预览）：[slides.pdf](<${folder}/revision-2-9742b89e-20c4-4a38-be8b-5e8e07ef39d6.pdf>)\nPPT 原文件：[slides.pptx](<${folder}/original.pptx>)\n\n${regionComments}`;
  expect(parseUwDocumentMessage(raw)).toEqual({text:'',label:'PPT文件 · slides.pptx'});
  expect(parseUwDocumentMessage(raw.replace(`${commentHeader}\n`,`${commentHeader}\n\n`))).toEqual({text:'',label:'PPT文件 · slides.pptx'});
});

it('leaves unknown or incomplete comment metadata and additional trailing instructions visible',()=>{
  const raw=`${current}\n\n${regionComments}`;
  for(const value of [raw+'\n请不要删掉这条额外要求',raw.replace('批注 2：','批注 3：'),raw.replace('区域 2：第 3 页','区域 3：第 3 页'),raw.replace('高 10%','高 110%'),raw.replace('宽 20%','宽不详'),raw.replace('批注 1：请精简标题。\n保留 UW 的名称。','批注 1：'),`${current}\n\n${commentHeader}\n批注 1：没有对应区域`]){
    expect(parseUwDocumentMessage(value)).toBeNull();expect(prepareSyncedUserText(value).text).toBe(value);
  }
});

it('folds Magic Space Office edits and page annotations into one marker',()=>{
  for(const [type,extension] of [['Word','docx'],['PPT','pptx'],['Excel','xlsx']]){
    const raw=`请检查修改。\n\n修改文件（PDF 批注版）：[文件.pdf](<${folder}/revision-2-9742b89e-20c4-4a38-be8b-5e8e07ef39d6.pdf>)\n${type} 修改版：[文件.${extension}](<${folder}/source-1-9742b89e-20c4-4a38-be8b-5e8e07ef39d6.${extension}>)\n原文件：[文件.${extension}](<${folder}/original.${extension}>)\n\n最近修改：\n第 1 页：添加高亮标注`;
    expect(parseUwDocumentMessage(raw)).toEqual({text:'请检查修改。',label:`${type}修改 · 文件.${extension}`});
    expect(parseUwDocumentMessage(raw+'\n还有新的要求')).toBeNull();
    expect(parseUwDocumentMessage(raw.replace('/source-1-','/unmanaged-1-'))).toBeNull();
  }
});

it('folds old and new document handoffs while keeping only the user instruction as message text', () => {
  expect(prepareSyncedUserText(legacy)).toMatchObject({ text: '这个交互还有待提高', cleaned: true, document: { label: '图片批注 · source.png' } });
  expect(prepareSyncedUserText(current)).toMatchObject({ text: '请把这部分移到右边。', cleaned: true, document: { label: '图片批注 · source.png' } });
  expect(prepareSyncedUserText(legacy + '\n[附件或非文本内容未展开]', true).text).toBe('这个交互还有待提高');
});

it('keeps highlight and freehand handoffs compact for images and PDFs', () => {
  const image = current.replace('添加文字“测试”', '添加高亮标注（2处）；添加手绘标注');
  const pdf = image.replaceAll('source.png', 'article.pdf').replaceAll('.png>', '.pdf>').replace('（图片）', '（PDF）').replace('最近修改：\n', '最近修改：\n第 2 页：');
  for (const [raw, label] of [[image, '图片批注 · source.png'], [pdf, 'PDF批注 · article.pdf']]) {
    expect(prepareSyncedUserText(raw)).toMatchObject({ text: '请把这部分移到右边。', document: { label } });
    expect(parseUwDocumentMessage(raw + '\n这部分是我补充的要求')).toBeNull();
  }
});

it('preserves normal file descriptions, quoted examples and incomplete metadata', () => {
  for (const raw of ['请看这个图。', '```text\n' + current + '\n```', current.replace(folder, '/tmp'), legacy.replace('原始快照：', '其他说明：'), current.replace('最近修改：', '还有新的要求：'), current.replace('添加文字“测试”', '这是用户新增的真正要求，请先回答…'), current + '\n请不要隐藏这段内容']) {
    expect(parseUwDocumentMessage(raw)).toBeNull();
    expect(prepareSyncedUserText(raw).text).toBe(raw);
  }
});

it('shows only the user instruction while images, paths and changes share one closed interaction marker', () => {
  const message = { id: 'image-edit', kind: 'userMessage', role: 'user' as const, timestamp: null, text: legacy, images: [{ id: 'image-1', name: 'source.png', url: '/api/session-images/image-1' }] };
  const html = renderToStaticMarkup(<Message application="codex" message={message}/>);
  const visible = html.slice(0, html.indexOf('<details'));
  expect(visible).toContain('这个交互还有待提高');
  expect(visible).not.toContain('/api/session-images/image-1');
  expect(visible).not.toContain('原始快照');
  expect(visible).not.toContain(folder);
  expect(html).toContain('图片批注 · source.png');
  expect(html.match(/<details/g)).toHaveLength(1);
  expect(html).not.toMatch(/<details[^>]* open/);
  expect(html).toContain(folder);
  expect(html.indexOf('aria-label="放大查看 source.png"')).toBeGreaterThan(html.indexOf('</summary>'));
  expect(html.indexOf('aria-label="放大查看 source.png"')).toBeLessThan(html.indexOf('</details>'));
});

it('preserves source and attachment-only handoffs through repeated server presentation', () => {
  const text = `请查看这张图片。\n\n文件（图片）：${original}`;
  const source = { items: [{ id: 'doc', kind: 'userMessage', role: 'user', text, timestamp: null }], session: { capabilities: {} } } as SessionDetail;
  const once = presentSessionDetail(source);
  expect(once.items[0]).toMatchObject({ text: '', sourceText: text });
  expect(presentSessionDetail(once)).toEqual(once);
  const html = renderToStaticMarkup(<Message application="codex" message={once.items[0]}/>);
  expect(html).toContain('图片文件 · source.png');
  expect(html).not.toContain('此消息没有可读取的文本');
  expect(html).not.toContain('请在原应用查看');
});

it('folds only exact request-scoped result envelopes while retaining the user note',()=>{
  const request='12345678-1234-4234-8234-123456789abc';
  const raw=`${current}\n\n${resultInstructions().replace('/result.png',`/${request}/result.png`)}`;
  expect(parseUwDocumentMessage(raw)?.text).toBe('请把这部分移到右边。');
  expect(parseUwDocumentMessage(raw.replace('如果本次要求修改文件，请将最终结果保存到以下固定路径，Magic Space 会自动更新当前文件卡片，旧版本仍保留。',UW_RESULT_PURPOSE))?.text).toBe('请把这部分移到右边。');
  for(const invalid of [raw.replace(request,'..'),raw.replace(request,'arbitrary'),raw.replace('/result.png','/extra/result.png'),raw.replace(resultRoot,resultRoot.replace('/Users/example','/Users/other')),raw.replace('/result.png','/result.pdf')]){
    expect(parseUwDocumentMessage(invalid)).toBeNull();expect(prepareSyncedUserText(invalid).text).toBe(invalid);
  }
});

it('recognizes old and branded document instructions without changing their original text',()=>{
 for(const brand of ['管家','云舱']){
  expect(parseUwDocumentMessage(legacy.replace('管家',brand))?.text).toBe('这个交互还有待提高');
  const request=`${current}\n\n${resultInstructions().replace('如果本次要求修改文件，请将最终结果保存到以下固定路径，Magic Space 会自动更新当前文件卡片，旧版本仍保留。',UW_HISTORY_RESULT_PURPOSE.replace('云舱',brand))}`;
  expect(parseUwDocumentMessage(request)?.text).toBe('请把这部分移到右边。');
 }
});
