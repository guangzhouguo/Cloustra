import {test} from 'node:test';
import assert from 'node:assert/strict';
import {looksLikeRemoteFile,remoteFileUrl} from '../../src/shared/remote-file-links.ts';

// Fixed literal expectations: URLSearchParams has already decoded query values.
for(const [url,expected] of [
  ['https://example.com/download?filename=100%25.pdf',true],
  ['https://example.com/download?filename=report%2520final.pdf',true],
  ['https://example.com/download?filename=bad%ZZ.pdf',true],
  ['https://example.com/download?filename=literal%252Epdf',false],
  ['https://example.com/download?filename=two+words.pdf',true],
  ['https://example.com/download?filename=%E6%8A%A5%E5%91%8A.pdf',true],
  ['https://example.com/100%25.pdf',true],
  ['https://example.com/report%2520final.pdf',true],
  ['https://example.com/report%2Epdf',true],
  ['https://example.com/report%252Epdf',false],
  ['https://example.com/bad%ZZ.pdf',false],
  ['https://example.com/download?filename=page.html',false],
  ['https://example.com/download?filename=page.PHP',false],
  ['https://example.com/download?file=100%25.pdf',true],
  ['https://example.com/download?name=100%25.pdf',true],
  ['https://example.com/download?filename=page.html&file=report.pdf',false],
  ['https://example.com/download',false],
])test(`remote file recognition: ${url}`,()=>assert.equal(looksLikeRemoteFile(url),expected));

test('URL safety and normalization stay unchanged',()=>{
  for(const value of ['file:///tmp/a.pdf','https://user:pass@example.com/a.pdf','https://example.com/\na.pdf','https://example.com/'+ 'a'.repeat(8193)]){
    assert.equal(remoteFileUrl(value),null);assert.equal(looksLikeRemoteFile(value),false);
  }
  assert.equal(remoteFileUrl('HTTPS://EXAMPLE.COM/a.pdf#page=2'),'https://example.com/a.pdf');
});
