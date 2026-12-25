import {it,expect} from 'vitest';
import {chromeAddressTarget} from '../src/client/chrome-browser/address';
it.each([
 [' 广州 天气 & 空气 ','https://www.baidu.com/s?wd='+encodeURIComponent('广州 天气 & 空气')],
 ['ONLYOFFICE','https://www.baidu.com/s?wd=ONLYOFFICE'],
 ['hello@example.com','https://www.baidu.com/s?wd=hello%40example.com'],
 ['example.com','https://example.com/'],
 ['example.com/path?q=word#top','https://example.com/path?q=word#top'],
 ['example.com?q=word','https://example.com/?q=word'],
 ['https://example.com/a?q=1','https://example.com/a?q=1'],
 ['http://localhost:3000/a','http://localhost:3000/a'],
 ['127.0.0.1:3000/a','https://127.0.0.1:3000/a'],
 ['[::1]:3000/a','https://[::1]:3000/a'],
 ['  ',undefined],
])('resolves %s as a URL or a single encoded search query',(input,expected)=>expect(chromeAddressTarget(input)).toBe(expected));
