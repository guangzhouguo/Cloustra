import { expect, it } from 'vitest';
import { extractArtifactReferences, normalizeArtifactCitations } from '../src/shared/artifact-references.js';

it.each(['table.csv','archive.zip','source.py','README','data.future-format'])('keeps explicit %s outputs regardless of extension', name => {
  const directive=`:codex-file-citation{path="/tmp/${name}" purpose="output"}`;
  expect(normalizeArtifactCitations(directive)).toBe(`[${name}](</tmp/${name}>)`);
  expect(extractArtifactReferences(`${directive}\n[file](output/${name})`)).toEqual([
    {path:`/tmp/${name}`,name,kind:'file',syntax:'citation'},
    {path:`output/${name}`,name,kind:'file',syntax:'markdown'},
  ]);
});

it('recognizes text-file outputs without classifying them as page documents', () => {
  const text=':codex-file-citation{path="/tmp/接通说明.txt" purpose="output"}\n[说明](./notes.TXT)\n/tmp/readme.txt';
  expect(normalizeArtifactCitations(text)).toContain(`[接通说明.txt](<${encodeURI('/tmp/接通说明.txt')}>)`);
  expect(extractArtifactReferences(text)).toEqual([
    {path:'/tmp/接通说明.txt',name:'接通说明.txt',kind:'file',syntax:'citation'},
    {path:'./notes.TXT',name:'notes.TXT',kind:'file',syntax:'markdown'},
    {path:'/tmp/readme.txt',name:'readme.txt',kind:'file',syntax:'bare'},
  ]);
});

it('turns local output directives into readable links and extracts Office/PDF/image references', () => {
  const text = '说明书\n:codex-file-citation{path="/Users/me/详细说明 (新版).docx" purpose="output"}\n[演示](</Users/me/deck.pptx>)\n[PDF](./report.pdf)\n[图](file:///Users/me/image%202.png)';
  expect(normalizeArtifactCitations(text)).toContain(`[详细说明 (新版).docx](<${encodeURI('/Users/me/详细说明 (新版).docx')}>)`);
  expect(extractArtifactReferences(text)).toEqual([
    { path: '/Users/me/详细说明 (新版).docx', name: '详细说明 (新版).docx', kind: 'docx', syntax: 'citation' },
    { path: '/Users/me/deck.pptx', name: 'deck.pptx', kind: 'pptx', syntax: 'markdown' },
    { path: './report.pdf', name: 'report.pdf', kind: 'pdf', syntax: 'markdown' },
    { path: '/Users/me/image 2.png', name: 'image 2.png', kind: 'image', syntax: 'markdown' },
  ]);
});

it('preserves code examples, ignores fenced paths, and accepts an existing inline local-path reference', () => {
  const directive = ':codex-file-citation{path="/tmp/example.docx" purpose="output"}';
  const text = `\`\`\`markdown\n${directive}\n[PDF](/tmp/example.pdf)\n\`\`\`\n\`${directive}\`\n\`/tmp/real.pdf\``;
  expect(normalizeArtifactCitations(text)).toBe(text);
  expect(extractArtifactReferences(text)).toEqual([{ path: '/tmp/real.pdf', name: 'real.pdf', kind: 'pdf', syntax: 'bare' }]);
});

it('leaves indented and blockquoted code examples inert', () => {
  const directive = ':codex-file-citation{path="/tmp/example.docx" purpose="output"}';
  const text = `    ${directive}\n    [PDF](/tmp/example.pdf)\n\n> \`\`\`markdown\n> ${directive}\n> [sheet](/tmp/example.xlsx)\n> \`\`\``;
  expect(normalizeArtifactCitations(text)).toBe(text);
  expect(extractArtifactReferences(text)).toEqual([]);
});

it('does not turn remote URLs, malformed directives, scripts or control characters into local sources', () => {
  const text = '[remote](https://example.com/tmp/secrets.pdf)\n[file](file://host/tmp/secrets.pdf)\n[bad](//host/tmp/secrets.pdf)\n[bad](javascript:alert.pdf)\n:codex-file-citation{path="https://host/tmp/a.docx" purpose="output"}\n:codex-file-citation{path="/tmp/a%00.pdf" purpose="output"}\n:codex-file-citation{path="/tmp/not.pdf" purpose="input"}\n:codex-file-citation{path="/tmp/no-close.pdf"';
  expect(extractArtifactReferences(text)).toEqual([]);
  expect(normalizeArtifactCitations(text)).toBe(text);
});

it('supports balanced and escaped markdown destinations and maintains source order', () => {
  const text = '[first](/tmp/report (draft).pdf)\n:codex-file-citation{purpose="output" path="/tmp/演示.pptx"}\n`/tmp/notes.docx`\n/tmp/chart.png\n[escaped](</tmp/report\\(final\\).pdf>)';
  expect(extractArtifactReferences(text).map(item => item.path)).toEqual(['/tmp/report (draft).pdf', '/tmp/演示.pptx', '/tmp/notes.docx', '/tmp/chart.png', '/tmp/report(final).pdf']);
});

it('recognizes Excel outputs in directives, markdown and bare references', () => {
  const text = ':codex-file-citation{path="/tmp/预算.xlsx" purpose="output"}\n[工作簿](./sheet.xlsx)\n/tmp/measurements.xlsx';
  expect(extractArtifactReferences(text).map(({ path, kind }) => ({ path, kind }))).toEqual([
    { path: '/tmp/预算.xlsx', kind: 'xlsx' }, { path: './sheet.xlsx', kind: 'xlsx' }, { path: '/tmp/measurements.xlsx', kind: 'xlsx' },
  ]);
  expect(normalizeArtifactCitations(text)).toContain(`[预算.xlsx](<${encodeURI('/tmp/预算.xlsx')}>)`);
});


it.each([
 ['/tmp/service.ts:224','/tmp/service.ts'],
 ['./src/service.ts:224:8','./src/service.ts'],
 ['service.ts:224','service.ts'],
 ['file:///tmp/service.ts:224','/tmp/service.ts'],
 ['/tmp/service.ts#L224','/tmp/service.ts'],
 ['/tmp/service.ts#L224-L230','/tmp/service.ts'],
 ['/tmp/my%20file.ts:224','/tmp/my file.ts'],
 ['/tmp/literal.ts%3A224','/tmp/literal.ts:224'],
 ['/tmp/literal.ts%23L224','/tmp/literal.ts#L224'],
])('opens the file in a source location without losing encoded filename characters: %s', (target,path)=>{
 const refs=extractArtifactReferences(`[source](<${target}>)`);
 expect(refs).toHaveLength(1);expect(refs[0].path).toBe(path);
});
