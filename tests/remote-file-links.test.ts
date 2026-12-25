import {expect,it} from 'vitest';
import {looksLikeRemoteFile} from '../src/shared/remote-file-links';

it.each([
  'https://github.com/example/project/releases/tag/v1.0.0',
  'https://github.com/example/project/releases/tag/release.pdf',
  'https://github.com/example/project/blob/main/report.pdf?raw=1',
  'https://github.com/example/project/tree/docs.pdf',
  'https://example.com/docs/v2.3.4',
  'https://example.com/article.html?filename=report.pdf',
  'https://example.com/download?filename=page.php',
  'https://example.com/docs#page=19',
  'https://arxiv.org/abs/2401.01234#page=19',
  'https://example.com/docs',
  'https://example.com/search?name=example.com',
  'https://example.com/archive.custom',
  'https://example.com/file%ZZ.pdf',
])('does not infer a file preview from the webpage or ambiguous URL %s',url=>{
  expect(looksLikeRemoteFile(url)).toBe(false);
});

it.each([
  'https://example.com/report.pdf',
  'https://arxiv.org/pdf/2401.01234',
  'https://arxiv.org/pdf/gr-qc/9901001v2#page=19',
  'https://example.com/journal/pdf/absent-extension#page=19',
  'https://example.com/%E6%8A%A5%E5%91%8A.PDF?token=opaque#page=2',
  'https://example.com/chart.png',
  'https://example.com/report.docx',
  'https://example.com/slides.PPT',
  'https://example.com/notes.note',
  'https://example.com/download?filename=journal.ntb',
  'https://example.com/scan.heif',
  'https://example.com/main.swift',
  'https://example.com/paper.tex',
  'https://example.com/download?filename=report.csv',
  'https://example.com/download?file=archive.zip',
  'https://raw.githubusercontent.com/example/project/main/README.md',
  'https://github.com/example/project/raw/refs/heads/main/report.pdf',
  'https://github.com/example/project/releases/download/v1.0.0/app.dmg',
  'https://github.com/example/project/releases/latest/download/app.zip',
])('offers a preview for a recognizable file download %s',url=>{
  expect(looksLikeRemoteFile(url)).toBe(true);
});
