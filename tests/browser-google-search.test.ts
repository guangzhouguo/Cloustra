import {expect,it} from 'vitest';
import {verificationPageKind} from '../src/server/browser/engine';
import {searchResults} from '../src/server/browser/search';
import type {BrowserSnapshot} from '../src/shared/browser';

const result=(url:string):BrowserSnapshot=>({id:'regional-result',url,title:'Results',text:'Reference',observedAt:'2026-10-14',truncated:false,elements:[
  {id:'internal',kind:'link',label:'Next page',href:'https://www.google.com.hk/search?q=test&start=10'},
  {id:'ref',kind:'link',label:'Reference',href:'https://www.google.com.hk/url?q=https%3A%2F%2Fexample.com%2Freference%3Futm_source%3Dgoogle'},
]});
it('retains observed opaque Google goto results without guessing the destination or treating them as navigation chrome',()=>{
  const page=result('https://www.google.com.hk/search?q=fixture');
  page.elements=[
    {id:'result',kind:'link',label:'Public reference',href:'https://www.google.com.hk/goto?url=opaque-fixture%2B%2F%3D%26'},
    {id:'empty',kind:'link',label:'Invalid redirect',href:'https://www.google.com.hk/goto?url='},
    {id:'nav',kind:'link',label:'Images',href:'https://www.google.com.hk/search?q=fixture&udm=2'},
  ];
  expect(searchResults('google',page)).toEqual([{title:'Public reference',url:'https://www.google.com.hk/goto?url=opaque-fixture%2B%2F%3D%26',providers:['google']}]);
});

it.each(['google.com','www.google.com.hk','google.co.jp','www.google.co.uk','www.google.de'])('keeps a legitimate search redirect on %s connected and reads results',host=>{
  expect(verificationPageKind(`https://${host}/sorry/index`)).toBe('challenge');
  expect(verificationPageKind(`https://${host}/search?q=test`)).toBe('results');
  expect(searchResults('google',result(`https://${host}/search?q=test`))).toEqual([
    {title:'Reference',url:'https://example.com/reference',providers:['google']},
  ]);
});
it.each(['https://www.google.com.hk.evil.example/search','https://google.fake/search','https://accounts.google.com.hk/search','https://www.google.com.hk:444/search','http://www.google.com.hk/search','https://user:pass@www.google.com.hk/search','https://www.google.com.hk/search/other'])('does not accept lookalike or unrelated result pages: %s',url=>{
  expect(verificationPageKind(url)).toBeNull();
  expect(searchResults('google',result(url))).toEqual([]);
});
