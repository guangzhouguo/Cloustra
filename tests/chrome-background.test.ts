import {expect,it} from 'vitest';import {parseChromeBackground,projectChromeBackground,validateChromeBackground} from '../src/shared/chrome-background';
it('keeps quoted commas and nested gradient stops in their original background layers',()=>{
 const parsed=parseChromeBackground('url("/image,a.png"), linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6)), url("/second.png")','https://source.example/page');
 expect(parsed).toEqual([{url:'https://source.example/image,a.png'},{css:'linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6))'},{url:'https://source.example/second.png'}]);
 expect(projectChromeBackground(parsed!,{'https://source.example/second.png':'second-id'})).toEqual([{css:'none'},{css:'linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6))'},{resourceId:'second-id'}]);
});
it('refuses active or malformed background sources and untrusted replica fields',()=>{
 for(const value of ['url("javascript:alert(1)")','url("https://user:password@source.example/a")','url("/a"),expression(alert(1))','url("/a"','image-set(url("/a") 1x)'])expect(parseChromeBackground(value,'https://source.example/')).toBeUndefined();
 for(const value of [[{css:'url(https://attacker.invalid/)'}],[{css:'linear-gradient(red,blue);background:url(https://attacker.invalid/)'}],[{resourceId:'x"url'}],[{resourceId:'ok',css:'none'}],Array.from({length:9},()=>({resourceId:'x'}))])expect(validateChromeBackground(value)).toBeUndefined();
 expect(validateChromeBackground([{resourceId:'trusted-resource'},{css:'linear-gradient(red, blue)'}])).toEqual([{resourceId:'trusted-resource'},{css:'linear-gradient(red, blue)'}]);
});
