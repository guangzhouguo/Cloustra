import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import {TextFilePreview} from './TextFileEditor';

it('typesets document formulas with all four delimiters instead of showing raw TeX',()=>{
 const text=String.raw`# 恒星振荡

行内 $a_\phi$ 与 \(\omega_a\)。

$$
\boldsymbol\xi(x,t)=\sum_a c_a(t)\boldsymbol\xi_a(x)
$$

\[\text{完整响应}=\text{直接部分}+\text{离散 QNM}+\text{连续谱尾波}.\]`;
 const html=renderToStaticMarkup(<TextFilePreview text={text} markdown/>);
 expect(html.match(/class="katex"/g)).toHaveLength(4);
 expect(html.match(/class="katex-display"/g)).toHaveLength(2);
 expect(html).toContain('<h1>恒星振荡</h1>');expect(html).toContain('<msub>');expect(html).toContain('完整响应');
});

it('keeps code literal and blocks active content and external images in Markdown files',()=>{
 const text=String.raw`公式 \(x^2\)，代码：\`\(literal\)\`。

\`\`\`tex
\[not\ math\]
\`\`\`

<script>alert(1)</script>

![外部图片](https://example.com/tracker.png)

$\href{javascript:alert(1)}{bad}$`.replaceAll('\\`','`');
 const html=renderToStaticMarkup(<TextFilePreview text={text} markdown/>);
 expect(html).toContain('<code>\\(literal\\)</code>');
 expect(html).toContain('\\[not\\ math\\]');
 expect(html).not.toContain('<script');expect(html).not.toContain('<img');expect(html).not.toContain('href="javascript:');
 expect(html.match(/class="katex"/g)).toHaveLength(2);
});

it('keeps unfinished math and invalid TeX readable without hiding the rest of a document',()=>{
 const html=renderToStaticMarkup(<TextFilePreview text={String.raw`\[unfinished

$\unknownCommand{x}$ 后续正文`} markdown/>);
 expect(html).toContain('unfinished');expect(html).toContain('unknownCommand');expect(html).toContain('后续正文');
});
