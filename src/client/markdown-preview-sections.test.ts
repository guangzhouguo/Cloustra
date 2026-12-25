import {expect,it} from 'vitest';
import {markdownPreviewSections} from './markdown-preview-sections';

it('keeps display math, tables and fenced code intact across reading sections',()=>{
 const math='$$\n'+String.raw`\sum_{n=1}^{\infty} n^{-2}`+'+x'.repeat(4500)+'\n$$',code='```tex\n'+String.raw`\[literal\]`+'\n```',table='| A | B |\n|---|---|\n| x | y |';
 const parts=markdownPreviewSections('# Paper\n\n'+'paragraph\n\n'.repeat(900)+math+'\n\n'+code+'\n\n'+table);
 expect(parts.length).toBeGreaterThan(1);expect(parts.filter(p=>p.text.includes(math))).toHaveLength(1);
 expect(parts.some(p=>p.text.includes(code))).toBe(true);expect(parts.some(p=>p.text.includes(table))).toBe(true);
});

it('keeps referenced links resolved when the definition is in an offscreen section',()=>{
 const parts=markdownPreviewSections('[Paper][source]\n\n'+'body\n\n'.repeat(2000)+'[source]: https://example.com/paper "Paper"');
 expect(parts[0].text).toContain('[source]: https://example.com/paper "Paper"');
 expect(parts.slice(1).every(part=>!part.text.includes('[source]:'))).toBe(true);
});

it('rebuilds an incomplete formula from a newly loaded tail without losing following prose',()=>{
 const prefix='# Paper\n\n$$\n\\frac{a}{',whole=prefix+'b}\n$$\n\nAfter';
 expect(markdownPreviewSections(prefix).map(p=>p.text).join('\n')).toContain('\\frac{a}{');
 expect(markdownPreviewSections(whole).map(p=>p.text).join('\n')).toContain('$$\n\\frac{a}{b}\n$$');
 expect(markdownPreviewSections(whole).at(-1)?.text).toContain('After');
});
