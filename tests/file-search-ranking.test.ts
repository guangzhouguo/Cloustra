import {expect, it} from 'vitest';

import type {SearchHit} from '../src/shared/unified-search.js';
import {fileLeaderQualifierProbes, fileQualifierRetryProbes, fileSearchTerms, imageSearchPersonMatch, isGroundedFileRefinement,
  planFileDiscoveryAfterLeaderCheck, planFileRetryClues, planSignatureImageRetry, preferredFileSearchTopics, rankFileSearchHits,
  rankSignatureImages, requestedSignatureLanguages, signatureImageLanguages, signatureLanguageRetryTerms, selectFileRetryClues, selectFileSearchClues, signatureAliasMatch, signaturePersonAliases, signatureImageEvidence, supportedFileSearchSubject,
  summarizeFileEvidence, summarizeSignatureImages, wantsSearchDocument, wantsSignatureImage} from '../src/server/file-search-ranking.js';

function file(id: string, overrides: Partial<SearchHit> = {}): SearchHit {
  return {id, kind: 'file', source: '云舱', path: '/fixtures/' + id, name: id,
    mtime: 0, status: '', label: '', snippet: '', reasons: [], ...overrides};
}

it('routes an explicit signature picture search without turning documents and signing operations into image searches', () => {
  for (const query of ['帮我找到一张沈岚的电子签名', '找张李玲的签名图', '尋找林先生的簽名圖片',
    "Find a PNG of Nora Lee's handwritten signature", '找沈岚的签字图片，不要文档','苏暮禾的中英文电子签名','沈岚 电子签名',
    'Find the English and Chinese signatures of Nora Lee', '請找林志的中文電子簽名', "Find Alex English's signature"]) expect(wantsSignatureImage(query)).toBe(true);
  for (const query of ['查看有沈岚签名的合同', '生成一张沈岚的电子签名', '找一张带沈岚签字的申请表', '找附有签字图片的 PDF', '一张数字签名证书',
    'verify the code signing signature with an image', 'an unsigned image', '帮我找一张沈岚的照片', '电子签名', '帮我查找电子签名', '找电子签名格式','电子签名的法律效力',
    '公司的电子签名政策', '签署沈岚的文件','如何验证电子签名','find an electronic signature','Nora Lee digital signature certificate',
    'Nora Lee electronic signature laws', 'Alex English API signature']) expect(wantsSignatureImage(query),query).toBe(false);
});

it('uses literal person-name boundaries in filenames and directory components', () => {
  for (const component of ['沈岚', '签名沈岚', '附件_沈岚电子签名.png', '沈岚的资料', '沈岚（签字）'])
    expect(imageSearchPersonMatch(component, '沈岚')).toBe(true);
  for (const component of ['沈岚舟', '沈岚舟签名.png', '小沈岚', '李沈岚签字', '沈.岚'])
    expect(imageSearchPersonMatch(component, '沈岚')).toBe(false);
  expect(imageSearchPersonMatch('Celine_Wang-signature', 'Céline Wang')).toBe(true);
  expect(imageSearchPersonMatch('ShenLan签名', 'Shen Lan')).toBe(true);
  expect(imageSearchPersonMatch('CeLINE_Wangson', 'Céline Wang')).toBe(false);
  expect(imageSearchPersonMatch('Nora+Lee_signature', 'Nora+Lee')).toBe(true);
  expect(signatureImageEvidence({name:'签名.png', path:'/Users/沈岚/Documents/签名.png'}, '沈岚'))
    .toEqual({filenamePerson:false, directoryPerson:false, signatureHint:true});
  expect(signatureImageEvidence({name:'沈岚_未签名.png', path:'/资料/签名/沈岚_未签名.png'}, '沈岚').signatureHint).toBe(false);
});

it('ranks images by co-occurring name and purpose, allowing unowned signature images only after widening', () => {
  const paths = ['/fixtures/签名.png', '/fixtures/沈岚/scan.jpg', '/fixtures/沈岚.png', '/fixtures/沈岚/手写签名.tiff',
    '/fixtures/电子签名/沈岚.webp', '/fixtures/沈岚的签字.png', '/fixtures/沈岚的签字.docx', '/fixtures/沈岚舟.png',
    '/fixtures/电子签名.txt', '/fixtures/签字模板.jpg', '/fixtures/png'];
  const hits=paths.map((path,i)=>file(String(i),{path, name:path.split('/').at(-1)!}));
  const first = rankSignatureImages('沈岚', [hits, [hits[4]]], 'person');
  expect(first.map(h=>h.id)).toEqual(['5','4','3','2','1']);
  expect(summarizeSignatureImages('沈岚',first)).toEqual({filenamePerson:3,directoryPerson:2,signatureHint:3,paired:3});
  expect(rankSignatureImages('沈岚',[hits],'widen').map(h=>h.id)).toEqual(['5','4','3','2','1','0']);
  const misleading=file('label',{path:'/fixtures/form.doc',name:'沈岚签名.png',snippet:'沈岚 电子签名'});
  expect(rankSignatureImages('沈岚',[[misleading]],'person')).toEqual([]);
});

it('generates bounded complete honorifics for simple and compound Chinese surnames', () => {
  expect(signaturePersonAliases('林渊')).toEqual(['林老师','林老師','林教授','林先生','林女士']);
  expect(signaturePersonAliases('歐陽瀾')).toContain('欧阳老师');
  expect(signaturePersonAliases('欧阳澜')).toContain('歐陽教授');
  expect(signaturePersonAliases('張嵐')).toContain('张老師');
  expect(signaturePersonAliases('张岚')).toHaveLength(10);
  for (const person of ['林','欧阳','林老师','Nora Lee','沈/岚','张三；删除']) expect(signaturePersonAliases(person)).toEqual([]);
  for (const component of ['签名：欧阳老师.png','歐陽教授的簽名','欧阳先生.jpg'])
    expect(signatureAliasMatch(component,'歐陽瀾')).toBe(true);
  for (const component of ['欧老师.jpg','阳教授','欧阳钧老师','欧阳澜平','林老师','欧阳','黄欧阳老师','欧阳老师傅','欧阳老师Alice','BOB欧阳教授'])
    expect(signatureAliasMatch(component,'欧阳澜')).toBe(false);
});

it('surfaces only grounded title-and-ink candidates in the first round and keeps exact, paired and title evidence disjoint', () => {
  const image = (id:string, path:string, alias:boolean, appearance:'ink_like'|'other'|'unavailable') =>
    file(id,{path,name:path.split('/').at(-1)!,signature_image:{alias,appearance}});
  const paired=image('paired','/fixtures/林渊签名.png',false,'ink_like');
  const exact=image('exact','/fixtures/林渊/笔记.jpg',false,'ink_like');
  const alias=image('alias','/fixtures/林老師/确认.jpeg',true,'ink_like');
  const photo=image('photo','/fixtures/林渊/照片.jpg',false,'other');
  const sameFamily=image('same-family','/fixtures/林教授/合影.jpg',true,'other');
  const otherSigner=image('other-signer','/fixtures/林老师/林嘉_签字.png',true,'ink_like');
  const otherInNamedFolder=image('other-named','/fixtures/林渊/签名：陈海.png',false,'ink_like');
  const otherPerson=image('longer','/fixtures/林渊明/扫描.png',true,'ink_like');
  const bare=image('bare','/fixtures/林.png',true,'ink_like');
  const generic=image('generic','/fixtures/电子签名.jpg',true,'ink_like');
  const atHome=image('home','/Users/林老师/Documents/scan.jpg',true,'ink_like');
  const before = image('before','/fixtures/林老師/确认.jpeg',true,'unavailable');
  const hits=[generic,otherSigner,otherInNamedFolder,otherPerson,photo,bare,sameFamily,before,alias,atHome,exact,paired];
  const first = rankSignatureImages('林渊',[hits,[before]],'person');
  expect(first.map(hit=>hit.id)).toEqual(['paired','exact','alias','photo']);
  expect(summarizeSignatureImages('林渊',first)).toEqual({filenamePerson:1,directoryPerson:2,signatureHint:1,paired:1,alias:1,aliasInk:1,exactInk:1});
  expect(summarizeSignatureImages('林渊',[alias])).toEqual({filenamePerson:0,directoryPerson:0,signatureHint:0,paired:0,alias:1,aliasInk:1});
  expect(rankSignatureImages('林渊',[hits],'widen').map(hit=>hit.id)).toEqual(['paired','exact','alias','photo','generic']);
});

it('only widens using new standalone signature probes actually proposed by the reviewer', () => {
  const offered = ['一张', '沈岚', '沈岚 签名', '签名', '手写签名', '签字', '电子签章', '合同', 'signature', '坏\n词'];
  const plan=planSignatureImageRetry('沈岚',offered,['沈岚','签名']);
  expect(plan.terms).toEqual(['签字','电子签章','signature']);
  expect(plan.rejected.map(({term,reason})=>[term,reason])).toContainEqual(['手写签名','equivalent']);
  expect(planSignatureImageRetry('李鸣',['手写签名','沈岚的签字','签名图片'],['李鸣']).terms).toEqual(['手写签名']);
  expect(planSignatureImageRetry('Nora Lee',['signature','digital-signature','autograph','signed document'],['Signature']).terms).toEqual(['autograph']);
});

it('reads explicitly requested signature languages independently of the owner or an unrelated label', () => {
  for(const query of ['苏暮禾的中英文电子签名','林渊的中英雙語簽名','Find Chinese and English signatures of Nora Lee',
    'both signatures in English & Chinese','找英文和中文两个版本的电子签名']) {
    expect(requestedSignatureLanguages(query),query).toEqual(['zh','en']);
  }
  expect(requestedSignatureLanguages('林渊的英文签名，不要中文')).toEqual(['en']);
  expect(requestedSignatureLanguages('请找中文老师任岚的英文签名')).toEqual(['en']);
  for(const [query,owner] of [["Find Alex English's signature",'Alex English'],['沈英文的电子签名','沈英文']]) {
    expect(requestedSignatureLanguages(query)).toEqual([]);
    expect(requestedSignatureLanguages(query,owner)).toEqual([]);
  }
  expect(requestedSignatureLanguages('Alex English 的中文签名','Alex English')).toEqual(['zh']);
  expect(requestedSignatureLanguages("Li's English signature",'Li')).toEqual(['en']);
  expect(requestedSignatureLanguages('林渊的双语签名','林渊')).toEqual([]);
});

it('grounds language labels in the named image or an adjacent signature directory', () => {
  const person='林渊';
  const check=(path:string,owner=person)=>signatureImageLanguages(file(path,{path,name:path.split('/').at(-1)!}),owner);
  for(const path of ['/s/林渊_中文签名.png','/s/林渊中文签名.png','/s/林渊/汉语签字.png','/s/林渊的签名/中文版.png',
    '/s/林渊/中文签名/scan.png','/s/中文签名/林渊.png','/s/林渊_中文/签字.png','/s/林渊签名/中文/scan.png'])
    expect(check(path),path).toEqual(['zh']);
  for(const path of ['/s/林渊/signature_English.png','/s/林渊/English_signature/scan.png','/s/林渊的签名/English.png'])
    expect(check(path),path).toEqual(['en']);
  expect(check('/s/林渊的中英文电子签名.png')).toEqual(['zh','en']);
  expect(check('/s/林渊/English and Chinese signature.png')).toEqual(['zh','en']);
  for(const path of ['/s/English/林渊签名.png','/s/英文资料/林渊的签名.png','/s/English signature/other/nested/林渊.png',
    '/s/林渊_签名_en.png','/s/林渊/签名.zh.png','/s/林渊/签名/River.png','/s/林渊的签名/英文课表.png',
    '/s/林渊/签名/林英文.png','/s/林渊_英文论文_签名.png','/s/林渊/英文签名模板/签字.png',
    '/s/林渊的签名/林渊_中文签名样例.png', '/s/林渊-非英文签名.png','/s/林渊-不要中文签名.png',
    '/s/林渊/陈海_英文签名.png','/s/林老师/英文签名.png','/s/其它人/英文签名.png','/s/林渊/英文照片.png'])
    expect(check(path),path).toEqual([]);
  expect(check('/s/沈英文签名.png','沈英文')).toEqual([]);
  expect(check('/s/Alex English signature.png','Alex English')).toEqual([]);
  expect(check('/s/Li/English signature.png','Li')).toEqual(['en']);
  expect(check('/s/林渊的英文签名.pdf')).toEqual([]);
  expect(check('/s/Nora Lee - not English signature.png','Nora Lee')).toEqual([]);
  const sample=file('sample',{path:'/s/林渊的签名/林渊-中文签名样例.png',name:'林渊-中文签名样例.png'});
  const negative=file('negative',{path:'/s/林渊-非英文签名.png',name:'林渊-非英文签名.png'});
  expect(summarizeSignatureImages(person,[sample,negative],['zh','en'])).toMatchObject({paired:1,languages:{zh:0,en:0}});
  expect(summarizeSignatureImages(person,[sample],['zh'])).toMatchObject({paired:0,languages:{zh:0}});
});

it('retains representatives for each requested label and counts only paired, attributed evidence', () => {
  const path=(p:string)=>file(p,{path:p,name:p.split('/').at(-1)!});
  const zh=Array.from({length:14},(_,i)=>path('/s/林渊_中文签名_'+i+'.png'));
  const en=path('/s/林渊/English_signature.png'), unknown=path('/s/林渊_签名.jpg');
  const weak=file('weak',{path:'/s/林老师/英文签名.png',name:'英文签名.png',signature_image:{alias:true,appearance:'ink_like'}});
  const hits=rankSignatureImages('林渊',[[unknown,...zh,weak,en]],'person',['zh','en']);
  expect(hits).toHaveLength(12);
  expect(hits.slice(0,2).map(hit=>hit.path)).toEqual([zh[0].path,en.path]);
  expect(hits[0].reasons[0]).toBe('文件名或目录标注：中文签名');
  expect(hits[1].reasons[0]).toBe('文件名或目录标注：英文签名');
  expect(summarizeSignatureImages('林渊',[unknown,zh[0],en,weak],['zh','en']).languages)
    .toEqual({requested:['zh','en'],zh:1,en:1});
  expect(summarizeSignatureImages('林渊',[unknown,weak],['zh','en']).languages)
    .toEqual({requested:['zh','en'],zh:0,en:0});
  expect(summarizeSignatureImages('林渊',[zh[0],en]).languages).toBeUndefined();
});

it('keeps language retry probes bounded, new and representative of the missing requests', () => {
  expect(signatureLanguageRetryTerms(['zh','en'])).toEqual(['中文签名','英文签名','Chinese signature','English signature']);
  const offered=['中文签名','Chinese signature','签字','English signature','英文签名','English','林渊'];
  expect(planSignatureImageRetry('林渊',offered,['signature'],['zh','en']).terms)
    .toEqual(['中文签名','English signature','Chinese signature']);
  expect(planSignatureImageRetry('林渊',offered,['signature','中文签名'],['en']).terms)
    .toEqual(['English signature','签字','英文签名']);
  expect(planSignatureImageRetry('林渊',['英文签名','其他签名'],['林渊']).terms).toEqual([]);
});

it('extracts bounded literal topic and author clues from normal requests', () => {
  expect(fileSearchTerms('请帮我在这台电脑上找去年读过的一篇关于量子纠错的论文，可能是王晓明写的')).toEqual(
    expect.arrayContaining(['量子纠错', '王晓明']));
  expect(fileSearchTerms('Could you find the paper on cloud formation by Céline Wang?')).toEqual(
    expect.arrayContaining(['cloud formation', 'Céline Wang', 'formation']));
  expect(fileSearchTerms('请帮我找一下关于 Ｃ＋＋ 的笔记')).toEqual(['C++']);
  expect(fileSearchTerms('关于普通涂层、多模态对齐、木管乐器、松散地层、黏土、岩层、触觉的论文').length).toBeLessThanOrEqual(6);
  expect(fileSearchTerms('我想找一些论文')).toContain('论文');
  expect(fileSearchTerms('please find it')).toEqual([]);
});

it.each([
  {query: 'C++', match: 'Ｃ＋＋', decoys: ['C', 'C#', 'C+++', 'AC++']},
  {query: 'C#', match: 'c#', decoys: ['C++', 'C', 'C##']},
  {query: '.NET', match: '.Net', decoys: ['NET', 'INTERNET', 'foo.net']},
  {query: '57%', match: '５７％', decoys: ['57', '157%', '57%%']},
  {query: 'Q7+[draft]', match: 'Q7+[DRAFT]', decoys: ['Q7 draft', 'Q7+draft', 'Q7[draft]']},
  {query: 'foo*bar?', match: 'foo*bar?', decoys: ['foobar', 'foo-bar', 'foo*bar', 'foo*bar??']},
  {query: '“foo?”', match: 'foo?', decoys: ['foo', 'foobar?', 'foo??']},
  {query: 'O’Connor', match: "O'Connor", decoys: ['OConnor', 'O Connor', 'Connor']},
  {query: 'R&D', match: 'R&D', decoys: ['R notes', 'D notes', 'RD', 'A&R&D']},
  {query: '[v3]', match: 'version[v3]', decoys: ['version-v3', 'v3', '[v30]']},
])('preserves literal technical spelling for $query', ({query, match, decoys}) => {
  const hits = [file('found', {name: match + ' 说明.md'}), ...decoys.map((name, i) =>
    file('noise' + i, {name: name + ' 说明.md', reasons: ['正文含义相近，需结合片段确认']}))];
  const description = '关于 ' + query + ' 的文档';
  expect(rankFileSearchHits(description, fileSearchTerms(description), [hits]).map(hit => hit.id)).toEqual(['found']);
});

it('ranks exact topics, metadata, and partial matches while excluding directory names and generic notes', () => {
  const query = 'Find the paper on cloud formation by Céline Wang';
  const hits = [
    file('generic', {name: '论文摘记.md', path: '/fixtures/cloud formation/generic', snippet: 'Another paper.', mtime: 900}),
    file('author', {name: 'scan-061.pdf', reasons: ['作者：Celine Wang'], mtime: 40}),
    file('partial', {name: 'record-5.pdf', snippet: 'Photograph of a cloud above a lake.'}),
    file('best', {name: 'CLOUD Formation.pdf', snippet: 'Observations by Ce\u0301line Wang.'}),
    file('non-file', {name: 'Cloud formation and Céline Wang', kind: 'conversation'}),
  ];
  expect(rankFileSearchHits(query, fileSearchTerms(query), [hits]).map(hit => hit.id))
    .toEqual(['best', 'author', 'partial']);
});

it('keeps confirmed translations, semantic candidates and native content-index evidence', () => {
  const query = '请帮我找一篇关于城市热岛效应的论文';
  const hits = [
    file('weak', {name: '论文写作.md', snippet: '论文提交日期'}),
    file('translated', {name: 'Urban heat island effects.pdf'}),
    file('semantic', {name: 'Comparative thermography.pdf', snippet: 'The downtown area stayed warmer after sunset.',
      reasons: ['正文含义相近，需结合片段确认']}),
    file('indexed', {name: 'scan.pdf', reasons: ['Spotlight 正文索引命中：城市热岛效应']}),
    file('vague', {name: 'scan2.pdf', reasons: ['Spotlight 正文索引命中：论文']}),
    file('alt-index', {name: 'scan3.pdf', reasons: ['Spotlight 正文索引命中：heat/island']}),
  ];
  expect(rankFileSearchHits(query, ['urban heat island', '论文', 'heat/island'], [hits]).map(hit => hit.id))
    .toEqual(['translated', 'indexed', 'alt-index', 'semantic']);
});

it('retains a Chinese partial topic even when ICU splits that compound into individual characters', () => {
  const query = '多模态对齐';
  const hits = [file('weak', {name: '委员会对策.txt'}), file('partial', {name: '多模态实验记录.md'})];
  expect(rankFileSearchHits(query, [], [hits]).map(hit => hit.id)).toEqual(['partial']);
});

it('deduplicates the same file, preserving the worker actions and the best supported preview', () => {
  const worker = file('worker-id', {path: '/fixtures/Café/a.txt', name: 'Café notes', snippet: 'Introduction.'});
  const native = file('spot-1', {path: worker.path, name: 'a.txt', source: 'Spotlight',
    label: '正文', snippet: 'Le cafe\u0301 est chaud.', reasons: ['正文片段']});
  const other = file('spot-2', {path: '/fixtures/café/a.txt', name: 'Cafe', source: 'Spotlight'});
  const results = rankFileSearchHits('cafe', [], [[native, other], [worker, worker]]);
  expect(results.map(hit => hit.id)).toEqual(['worker-id', 'spot-2']);
  expect(results[0]).toMatchObject({path: worker.path, source: worker.source, snippet: native.snippet, label: native.label, reasons: expect.arrayContaining(['正文片段', '片段来自 Spotlight', '匹配来源：Spotlight、云舱'])});
});

it('keeps relative provider identities separate and caps a crowded result list at twelve files', () => {
  const a = file('same', {path: 'relative/file', name: 'radish', source: 'one'});
  const b = {...a, source: 'two'};
  expect(rankFileSearchHits('radish', [], [[a, b]])).toHaveLength(2);
  const many = Array.from({length: 25}, (_, i) => file(String(i), {name: 'Radish observations.md'}));
  expect(rankFileSearchHits('radish', [], [many]).map(hit => hit.id)).toEqual(many.slice(0, 12).map(hit => hit.id));
});


it('prefers the original accent and case while retaining typographic variations', () => {
  const hits = [file('near', {name: "O'NEILL-resume.pdf"}), file('exact', {name: 'O’Neill–résumé.pdf'}), file('other', {name: 'Neill summary.pdf'})];
  expect(rankFileSearchHits("O'Neill-résumé", [], [hits]).map(hit => hit.id)).toEqual(['exact', 'near']);
});

it('combines independent clues from two providers without counting duplicate hits as new evidence', () => {
  const query = 'paper on fog by Li';
  const a = file('a', {name: 'Fog statistics.txt'});
  const b = file('b', {name: 'Fog frequency.pdf', path: '/fixtures/001'});
  const author = file('spot-match', {source: 'Spotlight', path: b.path, reasons: ['作者：Li']});
  expect(rankFileSearchHits(query, [], [[a, a, a, b], [author]]).map(hit => hit.id)).toEqual(['b', 'a']);
});


it('retains longer fragments inside Latin titles below whole-word matches without broadening short terms', () => {
  const hits = [file('partial', {name: 'Spectrometer.txt'}), file('exact', {name: 'Observations.txt', snippet: 'record: SPECTROMET.'}),
    file('unrelated', {name: 'Mapping spectral observations.txt'})];
  const ordered = rankFileSearchHits('请找关于 spectromet 的文档', [], [hits]);
  expect(ordered.map(hit => hit.id)).toEqual(['exact', 'partial']);
  expect(ordered[1].reasons).toContain('文件名部分命中：spectromet');
  expect(rankFileSearchHits('met', [], [hits])).toEqual([]);
});

it.each(['🏮', '👩🏽‍💻', '++', '%#'])('passes the standalone literal %s to search sources and requires visible literal evidence', marker => {
  expect(fileSearchTerms(marker)).toEqual([marker]);
  const hits = [
    file('neighbors', {name: 'Archive' + marker + '灯会.md'}),
    file('basename', {name: '旧索引名称', path: '/Synthetic/' + marker + '.txt'}),
    file('snippet', {name: '调研.txt', snippet: '正文标识' + marker + 'archive'}),
    file('semantic', {name: 'lantern.md', reasons: ['正文含义相近，需结合片段确认']}),
    file('directory', {path: '/Synthetic/' + marker + '/普通文件.txt'}),
    ...(/^[+#%]+$/u.test(marker) ? [file('different-operator', {name: marker + marker.at(-1) + '标记.md'})] : []),
  ];
  const result = rankFileSearchHits(marker, [marker, 'lantern'], [hits]);
  expect(result.map(hit => hit.id).sort()).toEqual(['basename', 'neighbors', 'snippet']);
});

it('keeps standalone IT as an acronym without admitting English pronouns or unrelated semantic hits', () => {
  expect(fileSearchTerms('ＩＴ')).toEqual(['IT']);
  const hits = [file('title', {name: 'IT预算.txt'}), file('stem', {name: 'Other title', path: '/Synthetic/it.txt'}),
    file('passage', {name: 'costs.pdf', snippet: 'The IT team owns this work.'}),
    file('pronoun', {name: 'Memo', snippet: 'It was great. Change it today.'}),
    file('word', {name: 'DIGITAL ITINERARY.txt'}),
    file('related', {name: 'information technology.pdf', reasons: ['正文含义相近，需结合片段确认']}),
    file('insensitive-index', {reasons: ['Spotlight 正文索引命中：IT']})];
  expect(rankFileSearchHits('IT', ['IT', 'information technology'], [hits]).map(hit => hit.id).sort()).toEqual(['passage', 'stem', 'title']);
  expect(fileSearchTerms('please find it')).toEqual([]);
  expect(rankFileSearchHits('please find it', ['information technology'], [hits])).toEqual([]);
});


it('reserves retrieval slots for distinctive original, translated and alternate topic clues', () => {
  const query = '想找关于海岸格网结点的论文，记不太清，似乎是 ETH 的。';
  const terms = selectFileSearchClues(query, ['ETH', 'paper', 'research study', '海岸格网结点', 'coastal lattice vertices',
    'vertices of the coastal lattice', 'coastal lattice vertex configuration', 'coastal lattice vertex', 'coastal mesh junctions', '文章'], 8);
  expect(terms[0]).toBe('海岸格网结点');
  expect(terms.slice(0, 3)).toEqual(expect.arrayContaining(['coastal lattice vertices', 'coastal mesh junctions']));
  expect(terms.some(term => ['coastal', 'lattice', 'vertices', 'junctions'].includes(term))).toBe(true);
  expect(terms).not.toContain('ETH');
  expect(terms).not.toContain('research study');
  expect(terms.join(' ')).not.toMatch(/似乎是|记不太清|(^| )paper( |$)/u);
  expect(terms.length).toBeLessThanOrEqual(8);
  expect(selectFileSearchClues(query, [], 1)).toEqual(['海岸格网结点']);
  expect(selectFileSearchClues('请找 ETH 的论文')).toContain('ETH');
  expect(selectFileSearchClues('O’Connor C++ [draft] 50%', ['generic'], 8)).toEqual(
    expect.arrayContaining(["O'Connor", 'C++', '[draft]', '50%']));
});

it('requires topic evidence for an academic query even when retrieval is crowded with institutional, conversational and article matches', () => {
  const query = '请帮我找关于海岸格网结点的论文，似乎是 ETH 的。';
  const noise = Array.from({length: 22}, (_, i) => file('license' + i, {path: '/fixture/node_modules/p' + i + '/LICENSE',
    name: 'LICENSE', snippet: 'ETH. Another paper. 似乎是', reasons: ['正文含义相近，需结合片段确认']}));
  const document = file('publication', {path: '/fixture/docs/study.pdf', name: 'Coastal Lattice Vertices.pdf',
    snippet: 'Samples were tested at a field station.'});
  const typo = file('spelling', {path: '/fixture/docs/old.pdf', name: 'Coastel Lattice Vertices.pdf'});
  const partial = file('related', {name: 'Field observations.pdf', snippet: 'Coastal dynamics and sediment transport.'});
  const artifact = file('package', {path: '/fixture/Library/Caches/pkg/node_modules/a/src/coastal.ts', name: 'coastal.ts',
    snippet: 'const coastal_lattice_vertex = 3;'});
  const generic = file('minutes', {name: '读书会纪要.md', snippet: 'ETH 论文推荐；似乎是上周。'});
  const boilerplate = file('boilerplate', {name: 'paper.pdf', snippet: 'Another paper.', reasons: ['正文含义相近，需结合片段确认']});
  const codeWord = file('single', {name: 'lattice.ts', path: '/fixture/node_modules/pkg/lattice.ts'});
  const hints = ['coastal lattice vertex', 'ETH', 'paper', '论文'];
  const results = rankFileSearchHits(query, hints, [[...noise, generic, boilerplate, codeWord, artifact, partial, typo, document]]);
  expect(results.slice(0, 2).map(hit => hit.id)).toEqual(['publication', 'spelling']);
  expect(results.some(hit => hit.id === 'related')).toBe(true);
  expect(results.some(hit => hit.id.startsWith('license') || hit.id === 'minutes')).toBe(false);
  expect(results[0].reasons.join(' ')).toMatch(/vert(?:ex|ices)/i);
  expect(rankFileSearchHits(query, hints, [[...noise, generic, boilerplate, codeWord]])).toEqual([]);
});

it('allows institutional-only paper requests, weights type only when requested, and preserves identifier boundaries', () => {
  expect(wantsSearchDocument('paper on coastal strata')).toBe(true);
  expect(wantsSearchDocument('找一下上周的走访文件')).toBe(false);
  const paper = file('paper', {name: 'ETH 讲义.pdf', path: '/fixture/docs/ETH 讲义.pdf'});
  const source = file('code', {name: 'ETH.ts', path: '/fixture/pkg/ETH.ts', snippet: 'ETH license'});
  expect(rankFileSearchHits('请找 ETH 的论文', [], [[source, paper]]).map(hit => hit.id)).toEqual(['paper']);
  const ordinary = rankFileSearchHits('ETH.ts', [], [[source, paper]]);
  expect(ordinary.map(hit => hit.id)).toEqual(['code']);
  expect(selectFileSearchClues('🏮', ['lantern'])).toEqual(['🏮']);
  expect(selectFileSearchClues('C++', ['C', 'programming'])).toEqual(['C++']);
  expect(rankFileSearchHits('C++', ['programming'], [[file('other', {name: 'programming handbook.pdf'})]])).toEqual([]);
  expect(rankFileSearchHits('C++', ['C++'], [[file('other', {name: 'C#.pdf'})]])).toEqual([]);
});

it('matches independent word forms across title and body and marks approximate evidence', () => {
  const source = file('paper', {name: 'Tessellated matrices.pdf', snippet: 'Deformed contour vertices appeared in each replicate.'});
  const other = file('weak', {name: 'A contour.pdf'});
  const query = 'A paper on tessellated matrix and deformed contour vertex';
  const result = rankFileSearchHits(query, [], [[other, source]]);
  expect(result[0].id).toBe('paper');
  expect(result[0].reasons.join(' ')).toMatch(/词形|近似/);
  const misspelt = rankFileSearchHits('find a paper on tesselalted matrices', [], [[source]]);
  expect(misspelt[0]?.reasons.join(' ')).toMatch(/拼写|近似/);
});


it('keeps candidate titles from competing interpretations even when one translated probe uses another noun', () => {
  const query = '查找水汽输送交点的论文，也可能来自一所大学。';
  const forms = ['moisture transport vertex', 'moisture transport junctions'];
  const a = file('a', {name: 'Moisture-transport vertices.pdf'});
  const b = file('b', {name: 'Moisture Transport Junctions.docx'});
  const offTopic = file('c', {name: 'college essay.pdf', snippet: '一所大学推荐的论文'});
  expect(rankFileSearchHits(query, forms, [[offTopic, a, b]]).map(hit => hit.id).sort()).toEqual(['a', 'b']);
  const oneInterpretation = rankFileSearchHits(query, ['moisture transfer vertex'], [[a]]);
  expect(oneInterpretation[0]?.reasons.join(' ')).toContain('vertex → vertices');
});

it('keeps code and cache hits available for ordinary word searches', () => {
  const hit = file('code', {path: '/fixture/node_modules/b/source.ts', name: 'Tessellation.ts'});
  expect(rankFileSearchHits('tessellation', [], [[hit]]).map(item => item.id)).toEqual(['code']);
});

it('keeps topical acronyms and weakens an acronym only in an affiliation or uncertainty clause', () => {
  const first = 'a paper on FFT and DFT by Oxford';
  expect(selectFileSearchClues(first)).toEqual(expect.arrayContaining(['FFT', 'DFT']));
  expect(rankFileSearchHits(first, [], [[file('method', {name: 'FFT and DFT.pdf'})]])[0]?.id).toBe('method');
  const hits = [file('institute', {name: 'MIT publications.pdf', snippet: 'Another paper from MIT.',
    reasons: ['正文含义相近，需结合片段确认']}), file('topic', {name: 'DNA.pdf'})];
  for (const query of ['a paper about DNA, perhaps MIT', 'DNA 的论文，似乎是 MIT 的。']) {
    expect(selectFileSearchClues(query, ['MIT papers', 'DNA'])).toContain('DNA');
    expect(selectFileSearchClues(query, ['MIT papers', 'DNA'])).not.toContain('MIT');
    expect(rankFileSearchHits(query, ['MIT', 'paper'], [hits]).map(hit => hit.id)).toEqual(['topic']);
  }
  expect(rankFileSearchHits('a paper about MIT', [], [hits]).map(hit => hit.id)).toEqual(['institute']);
});

it('retains quoted literal markers embedded in a file request', () => {
  for (const query of ['帮我找一个叫“⚡”的文件', '"⚡"', "a file named '⚡'", '找「⚡」文件']) {
    expect(fileSearchTerms(query)).toEqual(['⚡']);
    expect(selectFileSearchClues(query, ['lightning'])).toEqual(['⚡']);
    const hits = [file('marker', {name: '⚡.txt'}), file('plain', {name: 'lightning.txt', reasons: ['正文含义相近，需结合片段确认']})];
    expect(rankFileSearchHits(query, ['lightning'], [hits]).map(hit => hit.id)).toEqual(['marker']);
  }
});

it('accepts an explicit known file extension only on a file with that suffix', () => {
  const hits = [file('format', {name: 'sample.PDF'}), file('backup', {name: 'sample.pdf.bak'}),
    file('notes', {name: 'notes.md', snippet: 'Produces .pdf output.'})];
  expect(selectFileSearchClues('.pdf', ['document'])).toEqual(['.pdf']);
  expect(rankFileSearchHits('.pdf', ['document'], [hits]).map(hit => hit.id)).toEqual(['format']);
  expect(rankFileSearchHits('.NET', [], [[file('wrong', {name: 'foo.net'})]])).toEqual([]);
  expect(selectFileSearchClues('R&D', ['R', 'D'])).toEqual(['R&D']);
});

it('summarizes local title proximity, visible body phrases and index-only occurrences per file without disclosing candidate text', () => {
  const terms = ['dune porosity', 'brine crystals', 'wave guides'];
  const main = file('private-id', {name: 'Porosity of Dunes.pdf', path: '/private-fixture/edition.pdf',
    snippet: 'Brine-crystals in our private sample.', reasons: ['Spotlight 正文索引命中：brine crystals']});
  const samePath = file('spot-private', {path: main.path, name: 'edition.pdf', source: 'Spotlight',
    snippet: '标题：Brine Crystals', label: 'Spotlight 索引', reasons: ['标题：Brine Crystals']});
  const handbook = file('private-textbook', {name: 'Handbook of Field Measurements.pdf',
    snippet: 'Dune samples were classified before the team measured porosity. Brine behavior differed radically from crystals.',
    reasons: ['Spotlight 正文索引命中：brine', 'Spotlight 正文索引命中：crystals', 'Spotlight 正文索引命中：wave']});
  const metadata = file('private-scan', {name: 'volume.pdf', label: 'Spotlight 索引', snippet: '标题：Wave Guides · 作者：Brine Crystals',
    reasons: ['标题：Wave Guides', '作者：Brine Crystals']});
  const note = file('private-other', {name: 'volume.pdf', snippet: 'Wave curves are shown in guides 1–3.'});
  const extra = file('private-fifth', {name: 'Field methods.md', snippet: 'A dune中文段落porosity example.'});
  const summary = summarizeFileEvidence([main, samePath, handbook, metadata, note, extra, file('chat', {kind: 'conversation'})], terms);
  expect(summary).toEqual({total: 5, uniqueNames: 4, clues: [
    {term: 'dune porosity', titlePhrase: 1, snippetPhrase: 0, indexOnly: 0},
    {term: 'brine crystals', titlePhrase: 1, snippetPhrase: 1, indexOnly: 1},
    {term: 'wave guides', titlePhrase: 1, snippetPhrase: 0, indexOnly: 0},
  ], top: [
    {title: [0, 1], snippet: [1], index: [], reference: false},
    {title: [], snippet: [], index: [1], reference: true},
    {title: [2], snippet: [], index: [], reference: false},
    {title: [], snippet: [], index: [], reference: false},
  ]});
  expect(JSON.stringify(summary)).not.toMatch(/private|volume|Guide[s]?\s·|Handbook|\.pdf|标题|fixture/u);
  expect(summarizeFileEvidence([], Array.from({length: 40}, (_, i) => 'topic' + i)).clues).toHaveLength(24);
});

it('identifies a reference only through a handbook-like title and keeps evidence on distinct candidates separate', () => {
  const terms = ['microphone aperture', 'cavity echoes'];
  const lecture = file('lecture', {name: 'Microphone Aperture Lecture Notes.pdf', snippet: 'Wave measurements were recorded.'});
  const article = file('article', {name: 'Cavity Echoes.pdf', snippet: 'A textbook was compared to private measurements.'});
  const code = file('script', {name: 'manual.ts'});
  const other = file('paper', {name: 'Textbook use in the classroom.pdf'});
  const summary = summarizeFileEvidence([lecture, article, code, other], terms);
  expect(summary.top).toEqual([
    {title: [0], snippet: [], index: [], reference: true},
    {title: [1], snippet: [], index: [], reference: false},
    {title: [], snippet: [], index: [], reference: false},
    {title: [], snippet: [], index: [], reference: false},
  ]);
});

it('ranks a verified document phrase ahead of many scattered terms in a textbook or content index', () => {
  const probes = ['dune porosity', 'brine crystals', 'cavity resonances', 'sand grain', 'vapor emissions'];
  const words = probes.flatMap(probe => probe.split(' ')), scattered = words.join(' in an unrelated chapter followed by ');
  const textbook = file('textbook', {name: 'Handbook of Materials.pdf', snippet: scattered,
    reasons: words.map(word => 'Spotlight 正文索引命中：' + word)});
  const opaque = file('opaque', {name: 'Measurements.pdf', reasons: words.map(word => 'Spotlight 正文索引命中：' + word)});
  const closeTitle = file('title', {name: 'Porosity of Dunes.pdf'});
  const body = file('body', {name: 'Ambient measurements.pdf', snippet: 'The principal effect is brine-crystal formation.'});
  for (const query of ['想找关于沙丘孔隙的论文', 'dune porosity']) {
    const hits = rankFileSearchHits(query, probes, [[textbook, opaque, body, closeTitle]]);
    expect(hits.slice(0, 2).map(hit => hit.id).sort()).toEqual(['body', 'title']);
    expect(hits.find(hit => hit.id === 'title')?.reasons.join(' ')).toContain('词组邻近');
  }
});

it('summarizes technical identifiers with the same literal boundaries as result ranking', () => {
  const found = file('technical', {name: 'R&D ⚡ notes.txt', snippet: 'A .NET tool for C++.'});
  const noise = file('near', {name: 'R notes.md', snippet: 'C+++ example.net.'});
  const result = summarizeFileEvidence([found, noise], ['R&D', '⚡', 'C++', '.NET']);
  expect(result.top).toEqual([
    {title: [0, 1], snippet: [2, 3], index: [], reference: false},
    {title: [], snippet: [], index: [], reference: false},
  ]);
});

it('defers identical copies while retaining different paths and additional visible evidence under the same name', () => {
  const query = 'a paper on acoustic pulse', name = 'Acoustic Pulse.pdf';
  const copies = Array.from({length: 15}, (_, i) => file('copy' + i, {name, path: '/fixture/' + i + '/' + name}));
  const independent = file('other', {name: 'Characteristics.pdf', snippet: 'An acoustic pulse was measured.'});
  const annotated = file('annotated', {name, path: '/fixture/annotated/' + name, snippet: 'Acoustic pulse experiments with sapphire optics.'});
  const ranked = rankFileSearchHits(query, [], [[...copies, independent, annotated]]);
  expect(ranked).toHaveLength(12);
  expect(ranked.slice(0, 3).map(hit => hit.id).sort()).toEqual(['annotated', 'copy0', 'other']);
  expect(new Set(ranked.map(hit => hit.path)).size).toBe(12);
  expect(rankFileSearchHits(query, [], [copies.slice(0, 2)]).map(hit => hit.path)).toEqual(copies.slice(0, 2).map(hit => hit.path));
});

it('preserves the first viable review recommendation and reserves slots for independent concepts even late in its list', () => {
  const tried = ['pressure waves', 'acoustic microphone', 'sensor tracking'];
  const offered = ['torsion balancing', 'sensor tracking torsion balancing', 'pressure wave damping', 'camera shutter jitter', 'speckle interferometry'];
  expect(selectFileRetryClues('想找声学传感器的论文', offered, tried, 12)).toEqual(['torsion balancing', 'camera shutter jitter', 'speckle interferometry']);
  expect(selectFileRetryClues('想找声学传感器的论文', offered, tried, 1)).toEqual(['torsion balancing']);
  expect(selectFileRetryClues('想找声学传感器的论文', ['paper', '研究', 'academic literature', '相关综述', '.pdf', 'wave pressure', 'tracking sensors'], tried)).toEqual([]);
});

it('preserves bilingual and symbolic probes and avoids reordering a previously attempted compound', () => {
  const query = '查找传感器数据处理的论文';
  const offered = ['C++ 波形', '波形 C++', 'C# 漂移', '🏮 校准', 'R&D'];
  expect(selectFileRetryClues(query, offered, ['波形 C++'])).toEqual(['C# 漂移', '🏮 校准', 'R&D']);
  expect(selectFileRetryClues('C++', ['C#', '编程', 'C++ 标准'], ['C++'])).toEqual(['C++ 标准']);
});

it('dispatches short predicates for the explicit missing qualifier ahead of a bare mark and explains rejected topics', () => {
  const query = 'beta prime修正的晶格动力学、', qualifier = 'β′ 修正';
  const tried = ['β′修正的晶格动力学', 'lattice dynamics', 'beta-prime corrected lattice dynamics', '晶格动力学', 'beta prime', 'lattice', 'dynamics'];
  const offered = ['BETA PRIME', 'lattice dynamics beta-prime-corrected', 'lattice vibrations β′ corrections',
    'θ′ corrections', 'β″ 修正', '修正', 'β′', 'β′修正', 'β′ 修正', 'β′-corrections', 'beta prime corrections'];
  expect(planFileRetryClues(query, offered, tried, qualifier)).toEqual({
    terms: ['β′修正', 'β′-corrections', 'beta prime corrections'],
    rejected: [
      {term: 'BETA PRIME', reason: 'already_tried'}, {term: 'lattice dynamics beta-prime-corrected', reason: 'equivalent'},
      {term: 'lattice vibrations β′ corrections', reason: 'qualifier_mismatch'}, {term: 'θ′ corrections', reason: 'qualifier_mismatch'},
      {term: 'β″ 修正', reason: 'qualifier_mismatch'}, {term: '修正', reason: 'qualifier_mismatch'},
      {term: 'β′ 修正', reason: 'equivalent'}, {term: 'β′', reason: 'limit'},
    ],
  });
});

it('accepts a different qualifier spelling or attachment order once while ignoring punctuation and inflection alone', () => {
  const query = 'find measurements of beta prime corrections in a lattice';
  const tried = ['beta prime corrections', "β' correction"];
  const offered = ['beta-prime corrections', 'β′-corrections', 'corrections in beta prime', 'β′ 修正'];
  expect(planFileRetryClues(query, offered, tried, 'β′ 修正')).toEqual({
    terms: ['corrections in beta prime', 'β′ 修正'],
    rejected: [{term: 'beta-prime corrections', reason: 'equivalent'}, {term: 'β′-corrections', reason: 'equivalent'}],
  });
  expect(planFileRetryClues('C++', ['C#', 'paper', '', 'C++'], ['C++'])).toEqual({terms: [], rejected: [
    {term: 'C#', reason: 'literal_mismatch'}, {term: 'paper', reason: 'generic'},
    {term: '', reason: 'invalid'}, {term: 'C++', reason: 'already_tried'},
  ]});
});

it('only suggests still-dispatchable probes for the explicitly requested correction and exhausts the finite pool', () => {
  const query = '找 delta prime 修正的声学实验', qualifier = 'δ′ 修正';
  const tried = ['delta-prime-corrected acoustic experiment', '声学实验'];
  const first = fileQualifierRetryProbes(query, tried, qualifier);
  expect(first).toEqual(['δ′ corrections', 'δ′ 修正', 'delta prime corrections']);
  expect(planFileRetryClues(query, first, tried, qualifier).terms).toEqual(first);
  const next = fileQualifierRetryProbes(query, [...tried, ...first], qualifier);
  expect(next).toEqual(['corrections in δ′', 'δ′']);
  expect(fileQualifierRetryProbes(query, [...tried, ...first, ...next], qualifier)).toEqual([]);
  expect(fileQualifierRetryProbes(query, tried, 'θ′ 修正')).toEqual([]);
  expect(fileQualifierRetryProbes('声学实验的修正', tried, qualifier)).toEqual([]);
  expect(fileQualifierRetryProbes('查找标题含有「delta prime corrections」的文章', tried, qualifier)).toEqual([]);
});

it('offers only independent predicates on one PDF even when library discovery exhausted the same terms', () => {
  const query = '找 beta prime 修正的晶格动力学文章', qualifier = 'β′ 修正';
  const probes = ['β′ corrections', 'β′ 修正', 'beta prime corrections'];
  const tried = [...probes, 'corrections in β′', 'β′'];
  expect(fileQualifierRetryProbes(query, tried, qualifier)).toEqual([]);
  expect(fileLeaderQualifierProbes(query, qualifier)).toEqual(probes);
  expect(fileLeaderQualifierProbes(query, 'α′ 修正')).toEqual([]);
  expect(fileLeaderQualifierProbes('查找含有「beta prime corrections」的标题', qualifier)).toEqual([]);
});

it('rejects shortened or reassembled qualified topics after the leader check, but permits a new independent discovery predicate', () => {
  const query = 'alpha prime修正的弦宇宙学、', qualifier = 'α′ 修正';
  const tried = ['α′修正的弦宇宙学', 'string cosmology', 'α′-corrected string cosmology', '弦宇宙学', 'alpha prime', 'string', 'cosmology', '修正'];
  const offered = ['α′ 修正 宇宙学', "alpha' corrected cosmology", 'α′ 修正 弦 宇宙学', 'α′', 'α′ dilaton corrections', 'alpha', 'prime', 'α′ corrections'];
  const {terms, rejected} = planFileDiscoveryAfterLeaderCheck(query, offered, tried, qualifier);
  expect(terms).toEqual(['α′ corrections']);
  expect(rejected.map(r => r.term)).toEqual(offered.slice(0,-1));
  expect(planFileDiscoveryAfterLeaderCheck(query,['α′ corrections'],[...tried,'α′-correction'],qualifier).terms).toEqual([]);
  expect(planFileDiscoveryAfterLeaderCheck(query,['α′ corrections'],tried,'θ′ 修正').terms).toEqual([]);
});

it('allows another user-supplied discriminator after the page check only while its information is unsearched', () => {
  const query = '找 beta prime 修正的潮汐论文，编号「DBX-219」', qualifier = 'β′ 修正';
  const tried = ['β′修正的潮汐', 'beta-prime corrected tides', query];
  const offered = ['DBX-220', 'DBX-219', 'β′', 'tides', 'corrections in β′', 'beta prime corrections'];
  const first = planFileDiscoveryAfterLeaderCheck(query, offered, tried, qualifier, 'unused_clue');
  expect(first.terms).toEqual(['DBX-219']);
  expect(planFileDiscoveryAfterLeaderCheck(query, offered, [...tried,'experiment DBX-219'], qualifier, 'unused_clue').terms).toEqual([]);
});

it('uses a reference-like title as a mild tiebreaker for an explicit paper request', () => {
  const book = file('book', {name: 'Crystal Aperture Lecture Notes.pdf'});
  const paper = file('article', {name: 'Crystal Aperture Observations.pdf'});
  const topical = file('only-reference', {name: 'Crystal Aperture Handbook.pdf'});
  const query = 'a paper on crystal aperture';
  const ranked = rankFileSearchHits(query, [], [[book, paper]]);
  expect(ranked.map(hit => hit.id)).toEqual(['article', 'book']);
  expect(ranked[1].reasons).toContain('题名提示讲义、教材或手册');
  expect(rankFileSearchHits(query, [], [[topical]])[0]?.id).toBe('only-reference');
  expect(rankFileSearchHits('paper on crystal', [], [[book, paper]])[0]?.id).toBe('article');
  for (const ordinary of ['crystal aperture', '找 crystal aperture 讲义和论文']) {
    const hits = rankFileSearchHits(ordinary, [], [[book, paper]]);
    expect(hits[0].id).toBe('book');
    expect(hits[0].reasons).not.toContain('题名提示讲义、教材或手册');
  }
});

it('exposes a newly verified native PDF phrase when its other excerpt had equal support', () => {
  const oldHit = file('spot-paper', {name: 'Sample.pdf', source: 'Spotlight', label: 'PDF 正文片段',
    snippet: 'Crystal aperture.', reasons: ['PDF 第 1 页正文短语：crystal aperture']});
  const nextHit = {...oldHit, snippet: 'Beam-optic phase.', reasons: ['PDF 第 2 页正文短语：beam-optic phase']};
  const ranked = rankFileSearchHits('查找光学测量的研究文章', ['crystal aperture', 'beam-optic phase'], [[oldHit], [nextHit]]);
  expect(ranked).toHaveLength(1);
  expect(ranked[0].snippet).toBe(nextHit.snippet);
  expect(summarizeFileEvidence(ranked, ['beam-optic phase']).clues[0].snippetPhrase).toBe(1);
  const excluded = file('not-ranked', {name: 'Microphone Handbook.pdf', snippet: 'Unseen calibration'});
  const combined = summarizeFileEvidence(ranked, ['crystal aperture', 'beam-optic phase', 'unseen calibration'], [[oldHit, excluded], [nextHit, oldHit]]);
  expect(combined.total).toBe(1);
  expect(combined.clues.map(clue => clue.snippetPhrase)).toEqual([1, 1, 0]);
  expect(combined.top).toEqual([{title: [], snippet: [0, 1], index: [], reference: false}]);
});

it('ranks two dispatched, visibly independent topic phrases above a single broad lecture title when a paper was requested', () => {
  const query = '找一篇岩石应变的研究文章';
  const probes = ['pore pressure', 'Rainer-Voigt', 'fracture mechanisms'];
  const handbook = file('handbook', {name: 'Fracture Mechanisms Handbook.pdf', snippet: 'Fracture mechanisms in rock samples.'});
  const first = file('spot-paper', {name: 'Volume.pdf', path: '/fixture/0324.pdf', label: 'PDF 正文片段', snippet: 'Pore pressure was measured.'});
  const second = {...first, snippet: 'A Rainer–Voigt fit resolved the transition.'};
  const index = file('index', {name: 'Other.pdf', snippet: 'The pore pressure curve was nonlinear.',
    reasons: ['Spotlight 正文索引命中：Rainer-Voigt']});
  const unpunctuated = file('spaced', {name: 'Measurements.pdf', snippet: 'Pore pressure and the Rainer Voigt response.'});
  const ranked = rankFileSearchHits(query, probes, [[handbook, unpunctuated, index, first], [second]]);
  expect(ranked[0].id).toBe('spot-paper');
  expect(ranked[0].reasons).toContain('已核实独立检索短语：pore pressure、Rainer-Voigt');
  for (const candidate of ranked.slice(1)) expect(candidate.reasons.join(' ')).not.toContain('已核实独立检索短语');
  expect(rankFileSearchHits('Rainer-Voigt', [], [[unpunctuated]])).toEqual([]);
});

it('does not double-count nested or inflected probes, or phrases only extracted as probe components', () => {
  const only = file('reference', {name: 'Granite Wave-Speeds Handbook.pdf', snippet: 'Granite wave speeds and wave speed were recorded.'});
  const query = 'a paper on granite wave speeds and piezoelectric resonances';
  const probes = ['wave-speeds', 'wave speeds', 'wave speed', 'granite wave speeds'];
  const [hit] = rankFileSearchHits(query, probes, [[{...only, snippet: only.snippet + ' Piezoelectric resonances were observed.'}]]);
  expect(hit.reasons.join(' ')).not.toContain('已核实独立检索短语');
});

it('keeps a paper whose full title matches the original topic above papers about related retry concepts', () => {
  const query = '想找一篇关于棱柱晶格矩阵的论文';
  const primary = ['棱柱晶格矩阵', 'prismatic lattice matrix', 'lattice matrix', 'prismatic', 'Summit Institute'];
  const terms = [...primary, 'thermal drift', 'phase inversions'];
  const target = file('manuscript', {name: '0132.0442.pdf', reasons: ['标题：Prismatic Lattice Matrices']});
  const narrower = file('specific', {name: 'Layered Prismatic Lattice Matrices.pdf'});
  const excerpt = file('related', {name: 'Thermal Drift.pdf', snippet: 'Phase inversions were observed at low temperature.'});
  const typo = file('misspelt', {name: 'Prismativ Lattice Matrices.pdf'});
  const broad = file('long', {name: 'A Collection of Measurements of Faraday Rotation and Magnetic Relaxation in Prismatic Lattice Matrices.pdf'});
  const group = [[excerpt, broad, narrower, typo, target]];
  expect(rankFileSearchHits(query, terms, group)[0].id).toBe(excerpt.id);
  const result = rankFileSearchHits(query, terms, group, primary);
  expect(result.slice(0, 2).map(hit => hit.id)).toEqual([target.id, narrower.id]);
  expect(result[0].reasons).toContain('题名主体命中：prismatic lattice matrix');
  const summary = summarizeFileEvidence([target, narrower, broad, typo], terms, group, primary);
  expect(summary.top!.map(row => row.core)).toEqual([[1], [1], [], []]);
  expect(summary.top!.every(row => row.core!.every(index => row.title.includes(index)))).toBe(true);
});

it('lets a later document with evidence for two distinct initial topics beat a one-topic title', () => {
  const query = '找一篇关于海底测量的论文';
  const primary = ['sediment porosity', 'acoustic attenuation'];
  const basic = file('article', {name: 'Sediment Porosity.pdf'});
  const later = file('number', {name: '0213.0456.pdf', snippet: 'Sediment porosity was measured.'});
  const second = {...later, snippet: 'Acoustic attenuation was confirmed.'};
  const ranking = rankFileSearchHits(query, [...primary, 'sampling frequency'], [[basic], [later, second]], primary);
  expect(ranking.map(hit => hit.id)).toEqual([later.id, basic.id]);
  expect(summarizeFileEvidence(ranking, primary, [[basic], [later, second]], primary).top!.map(row => row.core)).toEqual([[], [0]]);
});

it('recognizes literal symbolic and CJK subject titles and excludes locations, lone words, and title text copied into a snippet', () => {
  const primary = ['光栅衍射', 'C++ ABI', 'array', 'Summit Institute'];
  const chinese = file('cjk', {name: '光栅衍射.pdf'});
  const symbol = file('symbol', {name: 'C++ ABI.pdf'});
  const plain = file('other', {name: 'C ABI.pdf', snippet: 'C++ ABI'});
  const source = file('source', {name: 'Summit Institute.pdf', reasons: ['标题：Array']});
  const summary = summarizeFileEvidence([chinese, symbol, plain, source], primary, undefined, primary);
  expect(summary.top!.map(row => row.core)).toEqual([[0], [1], [], []]);
  expect(summarizeFileEvidence([symbol], ['C++ ABI'], undefined, ['different topic']).top![0].core).toEqual([]);
});

it('reserves native title probes for distinct shortened interpretations, including a late scientific branch', () => {
  const query = '想找关于海洋群落演变的论文';
  const variants = ['coastal coral growth response', 'coastal coral shell response',
    'coastal kelp canopy response', 'microbial sediment oxygen response'];
  const options = {documentFeedback: true};
  const terms = selectFileSearchClues(query, variants, 8, options);
  expect(terms).toHaveLength(8);
  const titleProbes = terms.filter(term => /^[a-z]+(?: [a-z]+){1,4}$/u.test(term)).slice(0, 4);
  expect(titleProbes).toEqual([variants[0], 'coastal coral growth', 'microbial sediment oxygen', 'coastal kelp canopy']);
  expect(terms.filter(term => variants.includes(term)).slice(0, 3)).toEqual([variants[0], variants[3], variants[2]]);
  expect(selectFileSearchClues('Find the paper on pelagic community dynamics', variants, 8, options).slice(0, 4))
    .toEqual(['pelagic community dynamics', 'coastal coral growth', 'microbial sediment oxygen', 'coastal kelp canopy']);
  expect(selectFileSearchClues(query, variants)).not.toContain('microbial sediment oxygen');
  expect(selectFileSearchClues('海洋群落演变', variants, 8, options)).toEqual(selectFileSearchClues('海洋群落演变', variants));
  expect(selectFileSearchClues(query, variants, 2, options)).toEqual(terms.slice(0, 2));
  const paper = file('paper', {name: 'Microbial Sediment Oxygen.pdf'});
  const related = file('related', {name: 'Mineral Isotopes.pdf', snippet: 'Tracer calibration was confirmed.'});
  const all = [...terms, 'mineral isotopes', 'tracer calibration'];
  expect(rankFileSearchHits(query, all, [[related, paper]], terms)[0].id).toBe(paper.id);
  expect(summarizeFileEvidence([paper], all, undefined, terms).top![0].core).toEqual([terms.indexOf('microbial sediment oxygen')]);
});

it('only shortens supported boundaries while keeping symbols literal and generic nested pairs out of core', () => {
  const query = '找海岸生态测量的文章', options = {documentFeedback: true};
  const variants = ['seasonal kelp canopy density', 'seasonal reef pollen transport', 'seasonal coastal nutrient flux'];
  expect(selectFileSearchClues(query, variants, 8, options)).toEqual(expect.arrayContaining(['kelp canopy density', 'reef pollen transport', 'coastal nutrient flux']));
  const unrelated = ['regional kelp canopy density', 'ancient reef pollen transport', 'marine coastal nutrient flux', 'C++ firmware phase response'];
  expect(selectFileSearchClues(query, unrelated, 8, options)).toEqual(selectFileSearchClues(query, unrelated));
  const short = ['coastal bloom rate', 'inland frost rate'];
  expect(selectFileSearchClues(query, short, 8, options)).toEqual(selectFileSearchClues(query, short));
  const verbose = ['ancient offshore limestone mineral pore collapse signature', 'seasonal remote polar ocean nutrient bloom signature'];
  expect(selectFileSearchClues(query, verbose, 8, options)).toEqual(expect.arrayContaining(['offshore limestone mineral pore collapse', 'remote polar ocean nutrient bloom']));
  const primary = [variants[0], 'kelp canopy density', 'canopy density'];
  const exact = file('core', {name: 'Kelp Canopy Densities.pdf'});
  const generic = file('partial', {name: 'Canopy Density.pdf'});
  const rows = summarizeFileEvidence([exact, generic], primary, undefined, primary).top!;
  expect(rows.map(row => row.core)).toEqual([[1], []]);
  expect(summarizeFileEvidence([exact], ['kelp canopy density'], undefined, [variants[0]]).top![0].core).toEqual([]);
});

it('uses short proposed variants to corroborate a removable edge on a distinct long interpretation', () => {
  const variants = ['prismatic plate slope', 'prismatic lattice matrix slope', 'crest slope of a prismatic plate',
    'crest slope of a prismatic lattice', 'crest slope', 'matrix slope'];
  const selected = selectFileSearchClues('找棱柱晶格的论文', variants, 8, {documentFeedback: true});
  expect(selected.slice(0, 5)).toContain('prismatic lattice matrix');
  expect(selected).toContain('prismatic lattice matrix slope');
  expect(selected).not.toContain('prismatic plate');
  expect(selectFileSearchClues('找棱柱晶格的论文', variants)).not.toContain('prismatic lattice matrix');
});

it('only upgrades a dispatched refinement backed by an original phrase and an entire title', () => {
  const long = 'prismatic lattice matrix slope', reduced = 'prismatic lattice matrix', unrelated = 'ocean nutrient flux';
  const primary = ['棱柱晶格斜率', long], tried = [...primary, reduced, unrelated];
  const original = file('target', {name: '0193.pdf', reasons: ['标题：Prismatic Lattice Matrices']});
  const extended = file('extended', {name: 'Coupled Prismatic Lattice Matrices.pdf'});
  const reordered = file('reordered', {name: 'Lattice Prismatic Matrices.pdf'});
  const selfConfirmed = file('tangent', {name: 'Ocean Nutrient Flux.pdf', snippet: 'Ocean nutrient flux was measured.'});
  const group = [[extended, reordered, selfConfirmed, original]];
  const ranked = rankFileSearchHits('找棱柱晶格斜率论文', tried, group, primary);
  expect(ranked[0].id).toBe(original.id);
  expect(ranked[0].reasons[0]).toBe('完整题名命中：' + reduced);
  expect(ranked[0].reasons).toContain('题名主体命中：' + reduced);
  expect(rankFileSearchHits('找棱柱晶格斜率论文', tried, [[extended]], [...primary, reduced])[0].reasons[0]).toBe('题名主体命中：' + reduced);
  const summary = summarizeFileEvidence([original, extended, reordered, selfConfirmed], tried, group, primary);
  expect(summary.top!.map(row => [row.core, row.whole])).toEqual([[[2], [2]], [[], undefined], [[], undefined], [[], undefined]]);
  expect(summary.top![1].title).toContain(2);
  expect(summary.top![3].title).toContain(3);
  expect(summarizeFileEvidence([original], primary, group, primary).top![0].core).toEqual([]);
  const initiallySent = summarizeFileEvidence([original, extended], tried, group, [...primary, reduced]);
  expect(initiallySent.top!.map(row => [row.core, row.whole])).toEqual([[[2], [2]], [[2], undefined]]);
});

it('requires ordered whole words and keeps identifiers intact when grounding a later probe', () => {
  const initial = ['prismatic lattice matrix slope', 'leading C++ phase matrix', 'coastal study of the reef'];
  expect(isGroundedFileRefinement('prismatic lattice matrices', initial)).toBe(true);
  expect(isGroundedFileRefinement('C++ phase matrix', initial)).toBe(true);
  for (const guess of ['lattice matrix', 'prismatic matrix slope', 'lattice prismatic matrix', 'prism lattice matrix',
    'ocean nutrient flux', 'C phase matrix', 'study of the reef']) expect(isGroundedFileRefinement(guess, initial)).toBe(false);
  expect(isGroundedFileRefinement('optical phase matrix', ['C++ optical phase matrix'])).toBe(false);
  expect(isGroundedFileRefinement('optical phase matrix', ['without optical phase matrix'])).toBe(false);
});

it('dispatches a short translated subject and the full symbolic topic before isolated components in a mixed-language request', () => {
  const query = 'delta prime示踪的海岸沉积物、';
  const offers = ['delta-prime-labelled coastal sediment', 'delta-prime tracing', "coastal sediment with δ' tracers",
    'higher-order tracer adjustments', 'coastal sediment', "δ'示踪海岸沉积物", 'δ′示踪近海沉积物'];
  const chosen = selectFileSearchClues(query, offers);
  expect(preferredFileSearchTopics(query, chosen)).toEqual(chosen.slice(0, 3));
  expect(preferredFileSearchTopics(query, offers.filter(term => !term.includes('沉积物')))).toEqual([]);
  expect(preferredFileSearchTopics('查找海岸沉积物的 string 代码', offers)).toEqual([]);
  expect(preferredFileSearchTopics('string', offers)).toEqual([]);
  expect(selectFileSearchClues("δ′示踪海岸沉积物", offers).slice(0, 2)).toEqual([offers[5], offers[4]]);
  expect(chosen.slice(0, 3)).toEqual(["δ'示踪海岸沉积物", 'coastal sediment', offers[0]]);
  expect(chosen.length).toBeLessThanOrEqual(8);
  expect(chosen.slice(0, 3).every(term => offers.includes(term))).toBe(true);
  expect(selectFileSearchClues('string', offers)[0]).toBe('string');
  expect(selectFileSearchClues('"string"', offers)).toEqual(['string']);
  const noise = Array.from({length: 15}, (_, i) => file('noise' + i, {name: 'delta prime.txt', snippet: '示踪 tracer sediment delta prime'}));
  const symbolic = file('symbolic', {name: 'δ′示踪海岸沉积物.md'});
  const translated = file('translated', {name: 'Coastal Sediments.ts'});
  const two = file('two', {name: 'records.bin', snippet: 'Coastal sediment was collected. The delta-prime tracing protocol is described below.'});
  const originalSubject = file('original', {name: '编号数据', snippet: '昨晚记录了海岸沉积物。'});
  const part = file('part', {name: '沉积物.pdf'});
  const incidental = file('incidental', {name: '一般记录.pdf', snippet: '示踪沉积物。'});
  const ranks = rankFileSearchHits(query, chosen, [[...noise, incidental, two, translated, symbolic, originalSubject, part]], chosen);
  expect(ranks.slice(0, 4).map(h => h.id).sort()).toEqual(['original', 'symbolic', 'translated', 'two']);
  expect(ranks[4]).toMatchObject({id: 'part', reasons: expect.arrayContaining(['题名部分对应原主题：海岸沉积物'])});
  expect(ranks.some(h => h.id.startsWith('noise'))).toBe(true);
  const heads = summarizeFileEvidence([symbolic, translated], chosen, undefined, chosen).top!;
  expect(heads[0].whole).toContain(0);
  expect(heads[1].whole).toContain(1);
});

it('preserves marked literals and distinguishes single prime, double prime, missing marks and identifier substrings', () => {
  const hits = [file('one', {name: "δ'.md"}), file('glyph', {name: 'δ′.md'}), file('two', {name: 'δ″.md'}), file('none', {name: 'δ.md'})];
  expect(fileSearchTerms('δ′')).toEqual(["δ'"]);
  expect(rankFileSearchHits('δ′', [], [hits]).map(h => h.id).sort()).toEqual(['glyph', 'one']);
  const mixed = [file('yes', {name: "δ'示踪沉积物.md"}), file('no', {name: 'δ示踪沉积物.md'})];
  expect(fileSearchTerms('δ′示踪沉积物')[0]).toBe("δ'示踪沉积物");
  expect(rankFileSearchHits('δ′示踪沉积物', [], [mixed]).map(h => h.id)).toEqual(['yes']);
  expect(rankFileSearchHits('"string"', [], [[file('code', {name:'string.ts'}), file('suffix',{name:'substring.ts'})]]).map(h=>h.id)).toEqual(['code']);
});

it('limits prime equivalence to Greek notation and preserves exact quoted punctuation and ordinary identifiers', () => {
  for (const [glyph, ascii] of [["O′Brien", "O'Brien"], ["map′key", "map'key"], ["vectorδ′", "vectorδ'"]]) {
    const files = [file('glyph', {name: glyph + '.ts'}), file('ascii', {name: ascii + '.ts'})];
    expect(rankFileSearchHits('"' + glyph + '"', [], [files]).map(h => h.id)).toEqual(['glyph']);
    expect(rankFileSearchHits('"' + ascii + '"', [], [files]).map(h => h.id)).toEqual(['ascii']);
    expect(rankFileSearchHits(glyph, [], [files]).map(h => h.id)).toEqual(['glyph']);
  }
  const files = [file('math', {name: 'δ′.txt'}), file('ascii', {name: "δ'.txt"}), file('code', {name: 'input.ts', snippet: "return 'δ' + label;"})];
  expect(rankFileSearchHits('δ′', [], [files]).map(h => h.id).sort()).toEqual(['ascii', 'math']);
  expect(rankFileSearchHits('"δ′"', [], [files]).map(h => h.id)).toEqual(['math']);
  expect(rankFileSearchHits("\"δ'\"", [], [files]).map(h => h.id)).toEqual(['ascii']);
});

it('preserves proposed marked topics without a separate translated short form and accepts internal prepositions', () => {
  const query = 'delta prime示踪的海岸沉积物、';
  const mixed = 'δ′示踪的海岸沉积物', english = 'delta′-labelled flux of coastal sediment';
  const core = 'flux in coastal sediment';
  expect(preferredFileSearchTopics(query, [english, mixed, core])).toEqual([mixed, core, english]);
  expect(selectFileSearchClues(query, [english, mixed]).slice(0, 2)).toEqual([mixed, english]);
  const spelledOut = 'delta prime marked coastal sediment';
  expect(preferredFileSearchTopics(query, selectFileSearchClues(query, [spelledOut, mixed]))).toEqual([mixed, spelledOut]);
  expect(preferredFileSearchTopics(query, [mixed, 'annual lab budgets'])).toEqual([mixed]);
  expect(preferredFileSearchTopics(query, ['δ′示踪的药物溶出', english])).toEqual([]);
  expect(preferredFileSearchTopics("δ′示踪的海岸沉积物", ['β′示踪的海岸沉积物', english])).toEqual([]);
  expect(preferredFileSearchTopics("请找 string 海岸沉积物的源码", [english, mixed])).toEqual([]);
});

it('extracts the unchanged contiguous subject from a qualified phrase and a differently structured independent wording', () => {
  const query = 'beta prime增强的光栅模态', mixed = 'β′增强的光栅模态';
  const donor = 'β′ nonlinear grating modes';
  const offered = [mixed, donor, 'beta prime adjustments', 'beta prime', 'nonlinear grating modes under β′ perturbations', 'β′ perturbations'];
  expect(supportedFileSearchSubject(offered, query)).toEqual({subject: 'nonlinear grating modes', donor});
  expect(preferredFileSearchTopics(query, offered)).toEqual([mixed, 'nonlinear grating modes', donor]);
  expect(preferredFileSearchTopics(query, ['γ′增强的光栅模态', ...offered])).toEqual([mixed, 'nonlinear grating modes', donor]);
  expect(preferredFileSearchTopics('查找“beta prime”的光栅模态', offered)).toEqual([]);
  const selected = selectFileSearchClues(query, offered);
  expect(selected.slice(0, 3)).toEqual([mixed, 'nonlinear grating modes', donor]);
  expect(preferredFileSearchTopics(query, selected)).toEqual(selected.slice(0, 3));
  expect(supportedFileSearchSubject(['gamma-prime-modulated polar density waves', 'polar density waves with γ′ shifts'], 'gamma prime修正的密度波')?.subject).toBe('polar density waves');
});

it('allows a directly marked scientific name and rejects guessed, code, different-mark and repeated-modifier subjects', () => {
  expect(supportedFileSearchSubject(['γ′ Kelvin waves'], 'gamma prime修正的流体现象')).toEqual({subject:'Kelvin waves', donor:'γ′ Kelvin waves'});
  expect(supportedFileSearchSubject(['γ′ Kelvin waves'], 'beta prime修正的流体现象')).toBeUndefined();
  expect(supportedFileSearchSubject(['γ′ Kelvin waves'], '找 gamma prime 的源代码')).toBeUndefined();
  expect(supportedFileSearchSubject(['γ′ Kelvin waves'], '"gamma prime"')).toBeUndefined();
  expect(supportedFileSearchSubject(['γ′ Kelvin waves'], '找“gamma prime”的诊断报告')).toBeUndefined();
  for (const variants of [['β′ phase corrections', 'alpha prime corrections'], ['γ′ Phase corrections'],
    ['γ′ phase corrections', 'phase corrections under γ′ calibration'], ['γ′ amplitude adjustments', 'amplitude adjustments with γ′ tracers'], ['calc_β′(Kelvin waves)'],
    ['β′ phase shifts', 'regional atmospheric phase shifts'], ['grating modes with salts', 'optical grating modes']])
    expect(supportedFileSearchSubject(variants)).toBeUndefined();
  expect(preferredFileSearchTopics('beta prime增强的光栅模态', ['β′增强的光栅模态'])).toEqual(['β′增强的光栅模态']);
});

it('recovers the same qualified subject after prepositional and attributive forms of a marked method', () => {
  const query = 'delta double prime校正的非线性声学模态';
  const mixed = 'δ″校正的非线性声学模态';
  const donor = "delta'' corrections in nonlinear acoustic modes";
  const adjective = 'delta-double-prime-corrected nonlinear acoustic modes';
  const proposed = [mixed, donor, adjective, '声学模态', 'acoustic', 'modes'];
  const expected = [mixed, 'nonlinear acoustic modes', donor];
  expect(supportedFileSearchSubject(proposed, query)).toEqual({subject: expected[1], donor});
  expect(preferredFileSearchTopics(query, proposed)).toEqual(expected);
  const selected = selectFileSearchClues(query, proposed);
  expect(selected.slice(0, 3)).toEqual(expected);
  expect(preferredFileSearchTopics(query, selected)).toEqual(expected);
  const reframed = ['theta′ adjustments to coastal sediment', 'theta-prime adjusted coastal sediment'];
  expect(supportedFileSearchSubject(reframed, 'theta prime校正的海岸沉积物')).toEqual({subject:'coastal sediment', donor:reframed[0]});
  const calibrated = ['θ′ calibration of coastal sediment', 'theta’-calibrated coastal sediment'];
  expect(supportedFileSearchSubject(calibrated, 'theta prime校准的海岸沉积物')).toEqual({subject:'coastal sediment', donor:calibrated[0]});
});

it('keeps scientific marks and other qualifiers distinct when both translated phrases end with the same words', () => {
  const donor = "delta' corrections in polar density waves";
  const adjective = 'delta-prime-corrected polar density waves';
  for (const proposals of [
    [donor, 'delta double prime corrected polar density waves'],
    [donor, 'gamma-prime-corrected polar density waves'],
    [donor, 'delta-prime-corrected nonlinear polar density waves'],
    [donor, 'delta prime corrections for polar density waves'],
    [donor, 'regional polar density waves'],
    ["delta's corrections in polar density waves", adjective],
    ["delta' corrections in phase adjustments", 'delta-prime-corrected phase adjustments'],
  ]) expect(supportedFileSearchSubject(proposals, 'delta prime校正的极地密度波')).toBeUndefined();
  expect(supportedFileSearchSubject([donor, adjective], 'delta double prime校正的极地密度波')).toBeUndefined();
  expect(supportedFileSearchSubject([donor, adjective], '查找“delta prime”的密度波')).toBeUndefined();
});
