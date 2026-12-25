import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { CodexDraftImages, DraftImagePreview } from './CodexDraftImages';

it('uses the server-converted image when an uploaded HEIC becomes ready', () => {
  const image = { id: 'local', name: 'photo.heic', previewUrl: 'blob:original-heic' };
  const uploading = renderToStaticMarkup(<CodexDraftImages images={[{ ...image, state: 'uploading' }]} onRemove={() => {}}/>);
  expect(uploading).toContain('src="blob:original-heic"');
  const ready = renderToStaticMarkup(<CodexDraftImages images={[{ ...image, state: 'ready', attachment: { id: 'uploaded', name: 'photo.jpg', mimeType: 'image/jpeg', size: 128, url: '/api/codex-images/uploaded' } }]} onRemove={() => {}}/>);
  expect(ready).toContain('alt="photo.heic"');expect(ready).not.toContain('src="/api/');
  expect(ready).not.toContain('blob:original-heic');
});

it('offers separate preview and remove controls for uploading and ready drafts',()=>{
  for(const state of ['uploading','ready','failed'] as const){
    const html=renderToStaticMarkup(<CodexDraftImages images={[{id:'photo',name:'截图.png',previewUrl:'blob:screenshot',state}]} onRemove={()=>{}}/>);
    expect(html).toContain('aria-label="放大查看 截图.png"');expect(html).toContain('aria-label="移除图片 截图.png"');
    expect(html).toMatch(/<button[^>]*codex-draft-image-open[^>]*><img[^>]*src="blob:screenshot"[^>]*\/><\/button><button[^>]*codex-draft-image-remove/);
    expect(html.match(/<button/g)).toHaveLength(2);
  }
});

it('previews local uploading images and their converted server image without a destructive close control',()=>{
  const uploading={id:'photo',name:'手机截图.heic',previewUrl:'blob:phone-shot',state:'uploading' as const};
  const initial=renderToStaticMarkup(<DraftImagePreview image={uploading} onClose={()=>{}}/>);
  expect(initial).toContain('src="blob:phone-shot"');expect(initial).toContain('aria-label="关闭图片预览"');expect(initial).toContain('synced-image-preview');expect(initial).not.toContain('移除图片');
  const ready={...uploading,state:'ready' as const,attachment:{id:'converted',name:'手机截图.jpg',mimeType:'image/jpeg',size:100,url:'/api/attachments/converted'}};
  const uploaded=renderToStaticMarkup(<DraftImagePreview image={ready} onClose={()=>{}}/>);
  expect(uploaded).toContain('alt="手机截图.heic"');expect(uploaded).not.toContain('src="/api/');expect(uploaded).not.toContain('blob:phone-shot');
  expect(uploading.previewUrl).toBe('blob:phone-shot');expect(ready.attachment.url).toBe('/api/attachments/converted');
});

it('shows measured byte progress and holds at 99% before an image is ready',()=>{
  const base={id:'photo',name:'照片.png',previewUrl:'blob:photo',state:'uploading' as const};
  const uploading=renderToStaticMarkup(<CodexDraftImages images={[{...base,progress:{phase:'uploading',loaded:512,total:1024}}]} onRemove={()=>{}}/>);
  expect(uploading).toContain('上传 50%');expect(uploading).toContain('role="progressbar"');expect(uploading).toContain('aria-valuenow="50"');
  const processing=renderToStaticMarkup(<CodexDraftImages images={[{...base,progress:{phase:'processing',loaded:1024,total:1024}}]} onRemove={()=>{}}/>);
  expect(processing).toContain('上传 99%');expect(processing).not.toContain('上传 100%');
  for(const phase of ['queued','reading','uploading'] as const){
    const html=renderToStaticMarkup(<CodexDraftImages images={[{...base,progress:{phase,loaded:0,total:1024}}]} onRemove={()=>{}}/>);
    expect(html).toContain('上传 0%');expect(html).toContain('aria-valuenow="0"');expect(html).not.toMatch(/等待连接|等待上传|读取中|张已就绪/);
  }
});

it('offers Magic Space membership only once a draft image is uploaded and the target session is known',()=>{
  const image={id:'local',name:'photo.png',previewUrl:'blob:photo',state:'ready' as const,attachment:{id:'uploaded',name:'photo.png',mimeType:'image/png',size:100,url:'/api/codex-images/uploaded'}};
  expect(renderToStaticMarkup(<DraftImagePreview image={image} threadId="thread-a" onClose={()=>{}}/>)).toContain('检查 M');
  expect(renderToStaticMarkup(<DraftImagePreview image={{...image,state:'uploading'}} threadId="thread-a" onClose={()=>{}}/>)).not.toContain('检查 M');
  expect(renderToStaticMarkup(<DraftImagePreview image={image} onClose={()=>{}}/>)).not.toContain('检查 M');
});
