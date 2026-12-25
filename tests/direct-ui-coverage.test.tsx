import {describe,it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {FilePreviewCard} from '../src/client/FilePreviewCard';
import {CodexDraftImages} from '../src/client/CodexDraftImages';
import {CachedImage} from '../src/client/CachedImage';
const source=(name:string)=>readFileSync(new URL(`../src/client/${name}`,import.meta.url),'utf8');
describe('native API file entry coverage',()=>{
 it('PDF thumbnails and original open/download do not expose native HTTP API URLs',()=>{
  const html=renderToStaticMarkup(<FilePreviewCard item={{id:'pdf',name:'原稿.pdf',kind:'pdf',pageCount:1,originalUrl:'/api/uw/pdf/source/original',pages:[{page:1,url:'/api/uw/pdf/source/page/1'}]} as any}/>);
  expect(html).not.toMatch(/(?:src|href)="\/api\//);expect(html).toContain('阅读 原稿.pdf');expect(html).toContain('下载原 PDF：原稿.pdf');
 });
 it('uploaded Codex image uses authenticated bytes but local draft blob stays local',()=>{
  const render=(url:string)=>renderToStaticMarkup(<CodexDraftImages images={[{id:'one',name:'图.png',state:'ready',previewUrl:url,attachment:{url}} as any]} onRemove={()=>{}}/>);
  expect(render('/api/attachments/image')).not.toContain('src="/api/');expect(render('blob:synthetic')).toContain('src="blob:synthetic"');
 });
 it('a server-rendered cached image never leaks a private API source',()=>{expect(renderToStaticMarkup(<CachedImage src="/api/session-images/example"/>)).not.toContain('src="/api/');});
 it.each(['components.tsx','CodexDraftFiles.tsx','FilePreview.tsx','FilePreviewCard.tsx','MagicSpace.tsx','UwDocumentEditor.tsx','PaintHostProject.tsx','BrowserWorkspace.tsx'])('%s routes original/versioned file actions through RemoteDownload',name=>{
  const text=source(name);expect(text).toContain('RemoteDownload');expect(text).not.toMatch(/<a[^>]*href=\{computerUrl\(/);
 });
 it('the shared workspace shell exposes the selector outside every workspace',()=>{const text=source('App.tsx');expect(text).toContain('<DirectConnection');expect(text).toContain('<VisitedWorkspace ');expect(text.indexOf('<DirectConnection')).toBeLessThan(text.indexOf('<VisitedWorkspace '));});
});
it('only a ready v2 host with every negotiated capability advertises full business direct',async()=>{
 const module=await import('../src/client/DirectConnection') as any;
 expect(typeof module.directConnectionScope).toBe('function');
 const base={preference:'direct',state:'ready',generation:1,reason:''};
 expect(module.directConnectionScope(base)).toContain('主机');
 const capabilities={version:'direct-business-v2',json:true,files:true,events:true,access:true,verification:true};
 expect(module.directConnectionScope({...base,version:'direct-business-v2',capabilities})).toContain('文件');
 expect(module.directConnectionScope({...base,state:'disconnected',version:'direct-business-v2',capabilities})).not.toContain('消息、文件、M、绘画与网页助手使用直连');
 expect(module.directConnectionScope({...base,version:'direct-business-v2',capabilities:{...capabilities,verification:false}})).toContain('缺少');
});
it('pending operations retain original receipts and observe them in the background without resending',()=>{
 const text=source('DirectConnection.tsx'),observer=source('remote-pending-reconciliation.ts');expect(text).toContain('observeRemoteReceipts');expect(observer).toContain('lookupRemoteMutation(row.requestId,signal)');expect(observer).toContain('pendingRemoteMutations');expect(text).toContain('不会自动重发操作');
});
