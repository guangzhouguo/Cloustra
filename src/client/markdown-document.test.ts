import {expect,it} from 'vitest';
import {parseMarkdownDocument} from './markdown-document';

it('keeps math coordinates in the original UTF-16 Markdown including Chinese text',()=>{
 const value=parseMarkdownDocument(String.raw`前 \(x^2\) 后 $y$`);
 expect(value.math).toEqual([
  {from:2,to:9,contentFrom:4,contentTo:7,tex:'x^2',display:false},
  {from:12,to:15,contentFrom:13,contentTo:14,tex:'y',display:false},
 ]);
});

it('recognizes bracket display math and dollar blocks without rewriting the source',()=>{
 const text=String.raw`\[\sum_a c_a\]

$$
\frac{a}{b}
$$`;
 const value=parseMarkdownDocument(text);
 expect(value.math.map(x=>({tex:x.tex,display:x.display}))).toEqual([{tex:String.raw`\sum_a c_a`,display:true},{tex:String.raw`\frac{a}{b}`,display:true}]);
 expect(value.math.map(x=>text.slice(x.from,x.to))).toEqual([String.raw`\[\sum_a c_a\]`,'$$\n\\frac{a}{b}\n$$']);
});

it('never converts code, escaped delimiters, links or inline HTML into live formulas',()=>{
 const text=String.raw`\`\(code\) $literal$\`

\`\`\`tex
\[code\]
\`\`\`

[\(link\)](https://example.com/$path$)

\\(escaped\\)

<span>\(html\)</span>

\(real\)`.replaceAll('\\`','`');
 expect(parseMarkdownDocument(text).math.map(x=>x.tex)).toEqual(['real']);
});

it('does not hide Markdown emphasis inside the TeX body',()=>{
 const text=String.raw`\[\boldsymbol\xi=\sum_a c_a\boldsymbol\xi_a.\]`;
 const parsed=parseMarkdownDocument(text),math=parsed.math[0];
 expect(math.tex).toBe(String.raw`\boldsymbol\xi=\sum_a c_a\boldsymbol\xi_a.`);
 expect(parsed.hidden.filter(x=>x.from>=math.from&&x.to<=math.to)).toEqual([]);
});

it('falls back to source for text beyond the edit rendering budget',()=>{
 expect(parseMarkdownDocument('中'.repeat(50000))).toMatchObject({limited:true,math:[],hidden:[]});
 expect(parseMarkdownDocument('just text')).toMatchObject({limited:false,math:[]});
});

it('keeps table structure when a cell includes math and avoids treating TeX underscores as emphasis',()=>{
 const parsed=parseMarkdownDocument('| 名称 | 值 |\n| --- | --- |\n| 振幅 | $a_\\phi$ |');
 expect(parsed.math.map(x=>x.tex)).toEqual(['a_\\phi']);
 expect(parsed.lines.filter(x=>x.className.includes('cm-md-table-row'))).toHaveLength(2);
 expect(parsed.marks.filter(x=>x.className==='cm-md-table-cell')).toHaveLength(4);
 const text='| 名称 | 值 |\n| --- | --- |\n| 振幅 | $a_\\phi$ |';
 expect(parsed.marks.filter(x=>x.className==='cm-md-table-cell').map(x=>text.slice(x.from,x.to))).toEqual(['名称','值','振幅','$a_\\phi$']);
});

it('recognizes TeX containing an URL without interpreting dollar text inside an actual Markdown link',()=>{
 const text=String.raw`\[\includegraphics{https://example.com/a.png}\]

[literal $x$](https://example.com/)`;
 expect(parseMarkdownDocument(text).math.map(x=>x.tex)).toEqual([String.raw`\includegraphics{https://example.com/a.png}`]);
});
