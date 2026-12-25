import {expect,it} from 'vitest';
import {UploadedImagePreviews} from '../src/client/uploaded-image-previews';
const first='/api/attachments/11111111-1111-4111-8111-111111111111',second='/api/attachments/22222222-2222-4222-8222-222222222222';
it('reuses one local image through prepared and native paths only within its computer and live access',()=>{
 const cache=new UploadedImagePreviews(),access=new AbortController(),other=new AbortController(),blob=new Blob(['pixels'],{type:'image/png'});
 cache.remember('computer-a',access.signal,first,blob);cache.link('computer-a',access.signal,first,second);cache.link('computer-a',access.signal,second,'/api/session-images/native');
 expect(cache.get('computer-a',access.signal,'/api/session-images/native')).toBe(blob);
 expect(cache.get('computer-b',access.signal,second)).toBeUndefined();expect(cache.get('computer-a',other.signal,second)).toBeUndefined();
 access.abort();expect(cache.get('computer-a',access.signal,first)).toBeUndefined();cache.remember('computer-a',access.signal,first,blob);expect(cache.get('computer-a',access.signal,first)).toBeUndefined();
});
it('bounds retained bytes and aliases without treating a shared blob as another upload',()=>{
 const cache=new UploadedImagePreviews(6,3),access=new AbortController(),a=new Blob(['aaaa'],{type:'image/png'}),b=new Blob(['bbbb'],{type:'image/png'});
 cache.remember('one',access.signal,first,a);cache.link('one',access.signal,first,second);expect(cache.get('one',access.signal,first)).toBe(a);
 cache.remember('one',access.signal,'/api/session-images/other',b);expect(cache.get('one',access.signal,first)).toBeUndefined();expect(cache.get('one',access.signal,second)).toBeUndefined();expect(cache.get('one',access.signal,'/api/session-images/other')).toBe(b);
});
it('does not retain unrenderable uploads, external URLs or over-budget pictures',()=>{
 const cache=new UploadedImagePreviews(6),access=new AbortController();
 cache.remember('one',access.signal,first,new Blob(['heic'],{type:'image/heic'}));expect(cache.get('one',access.signal,first)).toBeUndefined();
 cache.remember('one',access.signal,first,new Blob(['oversized'],{type:'image/png'}));expect(cache.get('one',access.signal,first)).toBeUndefined();
 cache.remember('one',access.signal,'https://example.com/image',new Blob(['png'],{type:'image/png'}));expect(cache.get('one',access.signal,'https://example.com/image')).toBeUndefined();
});
