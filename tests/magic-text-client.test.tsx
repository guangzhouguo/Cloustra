import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {TextFilePreview} from '../src/client/TextFileEditor';
import {TextContentDraft,validateTextContent} from '../src/client/text-content-client';
import type {UwDocument,UwTextContent} from '../src/shared/uw-documents';
const doc:UwDocument={id:'doc',threadId:'thread',name:'note.md',kind:'file',textKind:'md',revision:0,pageCount:0,sourcePath:'',downloadUrl:''};
const content:UwTextContent={documentId:'doc',threadId:'thread',revision:0,kind:'md',text:'# Before',encoding:'UTF-8'};
it('renders Markdown formatting and tables without raw HTML, external image requests or local API links',()=>{
 const html=renderToStaticMarkup(<TextFilePreview markdown text={'# Heading\n\n**bold**\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n![remote](https://example.com/track.png)\n\n[local](/api/private) [external](https://example.com) [bad](javascript:alert(1))\n\n<script>alert(1)</script>'}/>);
 expect(html).toContain('<h1>Heading</h1>');expect(html).toContain('<strong>bold</strong>');expect(html).toContain('<table>');expect(html).not.toContain('<img');expect(html).not.toContain('<script');expect(html).not.toContain('/api/private');expect(html).not.toContain('javascript:');expect(html).toContain('rel="noopener noreferrer"');
});
it('escapes TXT as literal text and keeps long Markdown formatted',()=>{
 const html=renderToStaticMarkup(<TextFilePreview markdown={false} text={'<script>bad</script>\n# literal'}/>);expect(html).toContain('&lt;script&gt;');expect(html).not.toContain('<h1>');
 const long=renderToStaticMarkup(<TextFilePreview markdown text={'# '.repeat(66000)}/>);expect(long).not.toContain('长文档使用纯文本预览');expect(long).toContain('<h1>');
});
it('rejects wrong scope, revision, type or oversized cached content',()=>{
 expect(validateTextContent(content,doc)).toEqual(content);
 for(const change of [{threadId:'other'},{documentId:'other'},{revision:1},{kind:'txt'},{text:'中'.repeat(300000)}])expect(()=>validateTextContent({...content,...change} as UwTextContent,doc)).toThrow();
});
it('keeps the same save identity for a retry and creates one for new edits',()=>{
 const draft=new TextContentDraft(content);expect(draft.dirty).toBe(false);draft.text='# After';expect(draft.dirty).toBe(true);
 const first=draft.request('one');expect(draft.request('retry')).toBe(first);draft.text='next';expect(draft.request('two').requestId).toBe('two');draft.text=content.text;expect(draft.dirty).toBe(false);
 draft.text='中'.repeat(50000);expect(draft.request('large').text).toBe(draft.text);
});
