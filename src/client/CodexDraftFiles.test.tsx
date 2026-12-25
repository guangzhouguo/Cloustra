import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import * as draftFiles from './CodexDraftFiles';
import type {CodexDraftFile} from './codex-sync';

const file:CodexDraftFile={id:'draft-file',name:'notes.txt',state:'ready',document:{id:'doc',threadId:'thread',name:'notes.txt',kind:'file',pageCount:0,revision:0,sourcePath:'/private/notes.txt',downloadUrl:'/api/uw/codex/sessions/thread/documents/doc/download?revision=0'}};
it('opens ready attachments separately from removing them and keeps M out of the draft row',()=>{
 const html=renderToStaticMarkup(<draftFiles.CodexDraftFiles files={[file]} onRemove={()=>{}}/>);
 expect(html).toContain('aria-label="预览文件 notes.txt"');expect(html).toContain('aria-label="移除文件 notes.txt"');expect(html).toContain('随消息发送');expect(html).not.toContain('加入 M');
 expect(html).not.toContain('/private/notes.txt');
});
it('offers optional M membership inside the file preview without a send or remove action',()=>{
 const Preview=(draftFiles as typeof draftFiles&{DraftFilePreview:React.ComponentType<{file:CodexDraftFile;onClose:()=>void}>}).DraftFilePreview;
 expect(Preview).toBeTypeOf('function');
 const html=renderToStaticMarkup(<Preview file={file} onClose={()=>{}}/>);
 expect(html).toContain('aria-label="文件预览：notes.txt"');expect(html).toContain('关闭文件预览');expect(html).toContain('检查 M');expect(html).toContain('下载原文件');
 expect(html).not.toContain('移除文件');expect(html).not.toContain('type="submit"');expect(html).not.toContain('/private/notes.txt');
});
