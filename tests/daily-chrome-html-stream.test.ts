import {it,expect} from 'vitest';
import {DailyHtmlStream} from '../src/server/browser/daily-chrome/html-stream';
import {safeDailyCss} from '../src/shared/daily-chrome-css';
import type {DailyPreviewToken} from '../src/shared/daily-chrome-preview';
it('publishes text before the closing tag arrives and preserves partial entities without duplication',()=>{
 const tokens:DailyPreviewToken[]=[],stream=new DailyHtmlStream('https://example.com/',t=>tokens.push(...t));stream.write(Buffer.from('<body><p>first-prefix &am'));expect(tokens.filter(t=>t.kind==='text').map(t=>t.kind==='text'?t.text:'').join('')).toBe('first-prefix ');stream.write(Buffer.from('p; 中文'));stream.end();expect(tokens.filter(t=>t.kind==='text').map(t=>t.kind==='text'?t.text:'').join('')).toBe('first-prefix & 中文');
});
it('emits a usable prefix before end, retaining cross-chunk tags, entities and UTF-8',()=>{
 const tokens:DailyPreviewToken[]=[],stream=new DailyHtmlStream('https://example.com/page',t=>tokens.push(...t));const bytes=Buffer.from('<body><p id="first">中文 &amp; first</p><im');for(let n=0;n<bytes.length;n+=2)stream.write(bytes.subarray(n,n+2));
 expect(tokens.some(t=>t.kind==='start'&&t.tag==='p')).toBe(true);stream.write(Buffer.from('g src="/a.png"><p>tail</p>'));stream.end();expect(tokens.filter(t=>t.kind==='text').map(t=>t.kind==='text'?t.text:'').join('')).toContain('中文 & first');expect(tokens.find(t=>t.kind==='start'&&t.tag==='img')).toMatchObject({resources:{src:'https://example.com/a.png'}});
});
it('removes website execution, redirect, embedded documents and unsafe resource URLs',()=>{
 const tokens:DailyPreviewToken[]=[],stream=new DailyHtmlStream('https://example.com/',t=>tokens.push(...t));stream.write(Buffer.from('<base href="https://bad/"><meta http-equiv="refresh" content="0;url=https://bad/"><script>secret();</script><iframe srcdoc="<script>bad()</script>"></iframe><p onclick="bad()">safe</p><img src="javascript:bad()"><form action="https://bad/"><input type="hidden" value="secret"><input onfocus="bad()"></form>'));stream.end();const text=JSON.stringify(tokens);expect(text).not.toMatch(/secret|onclick|onfocus|srcdoc|javascript|https:\/\/bad/);expect(tokens.filter(t=>t.kind==='start').map(t=>t.kind==='start'?t.tag:'')).not.toEqual(expect.arrayContaining(['script','base','meta','iframe']));
});
it('keeps ordinary CSS/media queries and rewrites decoded URL tokens to owned local resources',()=>{
 const urls:string[]=[],css=safeDailyCss('@import "https://bad/import"; @media(max-width:600px){body{color:red;background:url("../a.png")}} .x{src:url(https\\3a //example.com/font.woff2)}','https://example.com/css/main.css',url=>{urls.push(url);return 'blob:owned';});expect(css).not.toContain('@import');expect(css).toContain('@media');expect(css).toContain('blob:owned');expect(urls).toContain('https://example.com/a.png');expect(urls).toContain('https://example.com/font.woff2');
});
it('batches available tokens without waiting for the response end',()=>{
 const batches:DailyPreviewToken[][]=[],stream=new DailyHtmlStream('https://example.com/',tokens=>batches.push(tokens));stream.write(Buffer.from('<body>'+Array.from({length:1000},(_v,i)=>`<p>row ${i}</p>`).join('')));
 expect(batches.length).toBeLessThan(20);expect(batches.flat().filter(t=>t.kind==='text').map(t=>t.kind==='text'?t.text:'').join('')).toBe(Array.from({length:1000},(_v,i)=>`row ${i}`).join(''));stream.end();
});
it('retains passive custom HTML and safe SVG namespaces in the raw prefix',()=>{
 const tokens:DailyPreviewToken[]=[],stream=new DailyHtmlStream('https://example.com/',batch=>tokens.push(...batch));stream.write(Buffer.from('<body><x-card>kept<svg viewBox="0 0 10 10"><defs><linearGradient id="g"><stop offset="0" stop-color="blue"/></linearGradient></defs><path fill="url(#g)" d="M0 0h10v10z" onclick="bad()"/></svg></x-card>'));
 expect(tokens.find(t=>t.kind==='start'&&t.tag==='x-card')).toBeTruthy();expect(tokens.find(t=>t.kind==='start'&&t.tag==='svg')).toMatchObject({namespace:'svg',attrs:{viewBox:'0 0 10 10'}});expect(tokens.find(t=>t.kind==='start'&&t.tag==='linearGradient')).toMatchObject({namespace:'svg'});expect(JSON.stringify(tokens)).not.toContain('onclick');stream.end();
});
