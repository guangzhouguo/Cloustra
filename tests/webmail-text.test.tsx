import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {WebmailText} from '../src/client/mail/WebmailText';
import type {ChromeNode} from '../src/shared/chrome-browser';
import {readWebmailDocument} from '../src/client/mail/webmail-document';

let id=0;
function element(tag:string,...children:(string|ChromeNode)[]):ChromeNode{
 return {id:++id,tag,children:children.map(child=>typeof child==='string'?{id:++id,text:child}:child)};
}
function message(...children:(string|ChromeNode)[]){
 return readWebmailDocument('gmail',{
  documentId:'fixture',revision:0,title:'',url:'https://mail.google.com/mail/u/0/#inbox',
  nodes:[{...element('h2','Report'),attrs:{class:'hP'}},{...element('div',...children),attrs:{class:'a3s'}}]
 }).message?.text;
}

const filler='\u00a0\u200b\u200c\u200d\u2060\u034f\u00ad\ufeff';
it('ignores source indentation and empty email spacers while retaining paragraphs, breaks and inline text',()=>{
 expect(message('\n    ',element('div',filler.repeat(20)),element('p','Build\n    ',element('b','completed'),'.'),
  '\n    ',element('div','\u00a0',element('br'),filler),element('p','Run ',element('a','#42'),element('br'),'Line two'),
  element('div',{...element('span','hidden'),style:{display:'none'}},element('form','ignored'))))
  .toBe('Build completed.\n\nRun #42\nLine two');
});

it('keeps table columns distinct, including wrapped cells and layout tables',()=>{
 expect(message(element('table',element('tr',element('td',
  element('table',element('tr',element('th','Check'),'\n   ',element('th','Status')),
   element('tr',element('td',element('div','Unit tests')),element('td',element('div','Passed'))),
   element('tr',element('td','Docs'),element('td','Pending'))))))))
  .toBe('Check\tStatus\nUnit tests\tPassed\nDocs\tPending');
});

it('keeps list markers separate from surrounding blocks and preformatted content indented',()=>{
 expect(message(element('ol',element('li',element('p','One')),element('li','Two')),
  element('ul',element('li','Three')),element('pre','  if (ready)\n',element('code','    run();\n\treturn;'))))
  .toMatch(/1\. One\n2\. Two\n• Three\n+  if \(ready\)\n    run\(\);\n\treturn;$/);
 expect(message({...element('div','    hello\n  ',element('span','  there')),style:{'white-space':'pre-wrap'}}))
  .toBe('    hello\n    there');
});

it('renders archived letters as compact text paragraphs without activating sender markup',()=>{
 const text=['',filler,'First line','    code\t👩‍💻','',...Array(20).fill(filler),'','<img src="https://example.test/pixel">',''].join('\r\n');
 const markup=renderToStaticMarkup(<WebmailText text={text}/>);
 expect(markup).toContain('class="mail-plain"');
 expect(markup.match(/<p\b/g)).toHaveLength(2);
 expect(markup).toContain('First line\n    code\t👩‍💻');
 expect(markup).toContain('&lt;img src=');
 expect(markup).not.toMatch(/<img|[\r\u200b\u200c\u2060]/);
});

it('removes repeated preheader padding attached to real text but keeps spaces, emoji and word joiners in content',()=>{
 const line='👩‍💻   ✈️   می‌خواهم';
 const padded=line+'\u200c\u00a0'.repeat(300);
 expect(message(padded)).toBe(line.replace(/ +/g,' '));
 const markup=renderToStaticMarkup(<WebmailText text={padded}/>);
 expect(markup).toContain(line+'</p>');
});

it('links only explicit HTTPS text and leaves mail buttons, unsafe URLs and literal markup inert',()=>{
 const markup=renderToStaticMarkup(<WebmailText text={[
  'View workflow run','详情：https://example.test/jobs/42?step=4&mode=full。',
  'http://plain.test https://user:pass@private.test https://bad.test/%0d%0a',
  'https:///bad.test https://bad.test\\other https://bad.test/\u202egpj',
  '<img src="https://tracker.test/pixel">','javascript:alert(1)',
 ].join('\n')}/>);
 expect(markup.match(/<a\b/g)).toHaveLength(1);
 expect(markup).toContain('href="https://example.test/jobs/42?step=4&amp;mode=full"');
 expect(markup).toContain('target="_blank"');
 expect(markup).toContain('rel="noopener noreferrer"');
 expect(markup).toContain('full</a>。');
 expect(markup).toContain('View workflow run');
 expect(markup).toContain('&lt;img src=');
});

it('restores consistent tabular rows between paragraphs but preserves indentation and irregular tabs',()=>{
 const text='Status\nJob\tResult\nDocs\tPending\nTests\thttps://example.test/check\nComplete\n\n    const a\t= 1;\n    const b\t= 2;\n\nA\tB\n1\t2\t3';
 const markup=renderToStaticMarkup(<WebmailText text={text}/>);
 expect(markup.match(/<table\b/g)).toHaveLength(1);
 expect(markup.match(/<tr\b/g)).toHaveLength(3);
 expect(markup.match(/<td\b/g)).toHaveLength(6);
 expect(markup).toContain('href="https://example.test/check"');
 expect(markup).toContain('Status</p>');
 expect(markup).toContain('Complete</p>');
 expect(markup).toContain('    const a\t= 1;\n    const b\t= 2;');
 expect(markup).toContain('A\tB\n1\t2\t3');
});
