import { describe, expect, it } from 'vitest';
import { normalizeMessageMath } from './normalize-message-math';

describe('normalizeMessageMath', () => {
  it('normalizes complete LaTeX inline and display delimiters', () => {
    expect(normalizeMessageMath(String.raw`系数 \(a_\phi\) 与 \(\frac{x}{y}\)。`))
      .toBe(String.raw`系数 $a_\phi$ 与 $\frac{x}{y}$。`);
    expect(normalizeMessageMath(String.raw`结果：\[a_\phi = \frac{x}{y}\]后文`))
      .toBe('结果：\n$$\na_\\phi = \\frac{x}{y}\n$$\n后文');
    expect(normalizeMessageMath('\\[\na_\\phi = 1\n\\]'))
      .toBe('$$\na_\\phi = 1\n$$');
  });

  it('recognizes only single-letter Greek subscript or superscript shorthand', () => {
    expect(normalizeMessageMath(String.raw`系数 a_/phi，a_\phi；x^/theta 与 B^\Gamma。`))
      .toBe(String.raw`系数 $a_{\phi}$，$a_{\phi}$；$x^{\theta}$ 与 $B^{\Gamma}$。`);
    expect(normalizeMessageMath(String.raw`a_\varphi + x_/alpha + y^/omega`))
      .toBe(String.raw`$a_{\varphi}$ + $x_{\alpha}$ + $y^{\omega}$`);
  });

  it.each([
    String.raw`路径 /Users/a_/phi 与 ./a_/phi 以及 ../x_/alpha`,
    String.raw`https://example.test/a_/phi https://example.test/?q=a_/phi`,
    String.raw`/a_\phi C:\files\a_\phi ./a_\phi`,
    String.raw`snake_case long_name_/phi alpha_\phi a_/physics a_/phix`,
    String.raw`a_/phi.txt a_/phi/path a_/phi_suffix a_/phi2`,
    String.raw`\$5 和 \$10；\\(a_\phi\\)；\\[x_/alpha\\]`,
    String.raw`未写完 \(x + a_\phi`,
    String.raw`未写完 \[x + a_/phi`,
    String.raw`只收到 \) 或 \]`,
  ])('preserves non-math, escaped and incomplete input: %s', text => {
    expect(normalizeMessageMath(text)).toBe(text);
  });

  it.each([
    '`a_/phi \\(x\\)`',
    '``a_\\phi ` \\[x\\]``',
    '```tex\na_/phi \\(x\\)\n```',
    '~~~text\na_\\phi \\[x\\]\n~~~',
    '```\na_/phi \\(x\\)',
    '    a_/phi \\(x\\)\n\n\ta_\\phi',
    '[a_/phi](https://example.test/a_/phi "\\(x\\)")',
    '![a_/phi](https://example.test/a_/phi.png)',
    '[ref]: https://example.test/a_/phi "\\(x\\)"',
    '<span title="a_/phi">a_\\phi \\(x\\)</span>',
    '<div>\na_/phi \\(x\\)\n</div>',
    '<!-- a_/phi \\(x\\) -->',
    '$a_\\phi + x_/alpha + \\(y\\)$',
    '$$\na_\\phi + x_/alpha + \\[y\\]\n$$',
  ])('leaves protected Markdown source unchanged: %s', text => {
    expect(normalizeMessageMath(text)).toBe(text);
  });

  it('normalizes prose around protected content without rewriting its source', () => {
    const text = 'a_/phi 与 \\(x^2\\)，代码 `a_/phi`，已有 $b_\\phi$，链接 [原文](https://x.test/a_/phi)，最后 z^/theta。';
    const expected = '$a_{\\phi}$ 与 $x^2$，代码 `a_/phi`，已有 $b_\\phi$，链接 [原文](https://x.test/a_/phi)，最后 $z^{\\theta}$。';
    expect(normalizeMessageMath(text)).toBe(expected);
  });

  it('is stable when already normalized text is rendered again', () => {
    const normalized = normalizeMessageMath(String.raw`\(a_\phi\) 与 x_/alpha；\[E=mc^2\]`);
    expect(normalizeMessageMath(normalized)).toBe(normalized);
  });

  it('separates display math from neighboring protected inline content', () => {
    expect(normalizeMessageMath('$x$\\[a_\\phi\\]`code`'))
      .toBe('$x$\n$$\na_\\phi\n$$\n`code`');
  });

  it('keeps an unfinished dollar formula literal while a reply is streaming', () => {
    const text = String.raw`前文 $x+a_\phi`;
    expect(normalizeMessageMath(text)).toBe(text);
  });

  it.each([
    ['> \\[\n> E=mc^2\n> \\]', '> $$\n> E=mc^2\n> $$'],
    ['> \\[E=mc^2\\]', '> $$\n> E=mc^2\n> $$'],
    ['> 公式：\\[E=mc^2\\]后文', '> 公式：\n> $$\n> E=mc^2\n> $$\n> 后文'],
    ['- 公式：\n  \\[\n  E=mc^2\n  \\]\n- 第二项', '- 公式：\n  $$\n  E=mc^2\n  $$\n- 第二项'],
    ['- \\[E=mc^2\\]', '- $$\n  E=mc^2\n  $$'],
    ['1. 公式：\\[E=mc^2\\]', '1. 公式：\n   $$\n   E=mc^2\n   $$'],
    ['> - \\[\n>   E=mc^2\n>   \\]', '> - $$\n>   E=mc^2\n>   $$'],
  ])('retains Markdown containers around display formulas: %s', (text, expected) => {
    expect(normalizeMessageMath(text)).toBe(expected);
  });

  it('leaves ambiguous container boundaries literal', () => {
    const text = '> \\[\nE=mc^2\n> \\]';
    expect(normalizeMessageMath(text)).toBe(text);
  });

  it('preserves GFM autolink URLs containing alternate delimiter text', () => {
    const text = String.raw`https://example.test/?q=\(abc\) www.example.test/\(abc\)`;
    expect(normalizeMessageMath(text)).toBe(text);
  });
});
