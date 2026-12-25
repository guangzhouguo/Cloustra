import {execFileSync} from 'node:child_process';
import {strToU8, zipSync} from 'fflate';
import {describe, expect, it} from 'vitest';
import {embeddedSignatureByteLimit, inspectEmbeddedSignature} from '../src/server/file-search-embedded.js';

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = 'http://schemas.openxmlformats.org/package/2006/relationships';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const inline = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/2foAAAAASUVORK5CYII=', 'base64');
function docx(body: string, target = 'media/sign.png', media = png) {
  return Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="'+rels+'"><Relationship Id="rD" Type="'+office+'/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/_rels/document.xml.rels': strToU8('<Relationships xmlns="'+rels+'"><Relationship Id="rI" Type="'+office+'/image" Target="'+target+'"/></Relationships>'),
    'word/document.xml': strToU8('<w:document xmlns:w="'+word+'" xmlns:wp="'+inline+'" xmlns:a="'+drawing+'" xmlns:r="'+office+'"><w:body>'+body+'</w:body></w:document>'),
    'word/media/sign.png': media,
  }));
}
const pict = (title = 'Picture 1', floating = false) => '<w:r><w:drawing><wp:'+(floating?'anchor':'inline')+'><wp:docPr id="1" name="'+title+'"/><a:graphic><a:graphicData><a:blip r:embed="rI"/></a:graphicData></a:graphic></wp:'+(floating?'anchor':'inline')+'></w:drawing></w:r>';
const text = (value: string) => '<w:r><w:t>'+value+'</w:t></w:r>';
const p = (runs: string) => '<w:p>'+runs+'</w:p>';

function pdf(contents: string[], ink = false) {
  const objects: string[] = [];
  const add = (obj: string) => { objects.push(obj); return objects.length; };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('');
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const stream = (body: string, props = '') => '<< /Length '+body.length+' '+props+' >>\nstream\n'+body+'\nendstream';
  const image = add(stream('ff0000>', '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode'));
  const inkObject = ink ? add('<< /Type /Annot /Subtype /Ink /Rect [178 98 242 115] /InkList [[180 100 190 111 200 100 218 110 240 102]] /F 4 >>') : 0;
  const pages = contents.map(body => {
    const commands = add(stream(body));
    return add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 500] /Resources << /Font << /F1 '+font+' 0 R >> /XObject << /I '+image+' 0 R >> >> /Contents '+commands+' 0 R '+(inkObject?' /Annots ['+inkObject+' 0 R]':'')+' >>');
  });
  objects[1] = '<< /Type /Pages /Count '+pages.length+' /Kids ['+pages.map(i=>i+' 0 R').join(' ')+'] >>';
  let body = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, i) => { offsets.push(body.length); body += (i+1)+' 0 obj\n'+object+'\nendobj\n'; });
  const xref = body.length;
  body += 'xref\n0 '+offsets.length+'\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Root 1 0 R /Size '+offsets.length+' >>\nstartxref\n'+xref+'\n%%EOF\n';
  return Buffer.from(body);
}
const line = (value: string, x=50, y=100) => 'BT /F1 12 Tf '+x+' '+y+' Td ('+value+') Tj ET';
const bitmap = (x=175,y=97) => 'q 61 0 0 19 '+x+' '+y+' cm /I Do Q';
const inspect = (data: Buffer, format: 'docx'|'pdf'|'doc'='docx', person='沈岚') =>
  inspectEmbeddedSignature({data,format,person,signal:new AbortController().signal});

describe('bounded embedded signature evidence', () => {
  it('locates the exact DOCX paragraph and returns no content', async () => {
    const file = docx(p(text('摘要'))+p(text('签名：沈')+text('岚')+pict()));
    expect(await inspect(file)).toEqual({status:'matched',level:'signature_image_clue',limited:false,unit:'paragraph',location:2});
  });
  it.each([
    [p(text('沈岚舟的签名')+pict()),'none'],
    [p(text('负责人：沈岚'))+p(text('经办人签字')+pict()),'person'],
    [p(text('签名：沈岚'))+p(pict()),'person_and_signature'],
    [p(text('签名：沈岚')+pict('University logo')),'person_and_signature'],
    [p(text('签名：沈岚')+pict('Picture',true)),'person_and_signature'],
    [p(text('电子证书签名：沈岚')+pict()),'person'],
    [p(text('签名：沈岚')+pict('department_logo.png')),'person_and_signature'],
    [p(text('签名：沈岚')+pict('李明的签名')),'person_and_signature'],
    [p('<w:r><w:rPr><w:vanish/></w:rPr><w:t>签名：沈岚</w:t></w:r>'+pict()),'none'],
    [p(text('沈岚，审核人签名：李明')+pict()),'person'],
  ])('keeps unrelated or unsigned Word graphics at their actual level', async (body, level) => {
    expect(await inspect(docx(body))).toMatchObject({status:'unconfirmed',level});
  });
  it('uses explicit person/graphic attribution and rejects missing or invalid image bytes', async () => {
    const body = p(pict('沈岚的签名', true));
    expect(await inspect(docx(body))).toMatchObject({status:'matched',location:1});
    for (const file of [docx(body,'media/absent.png'), docx(body,'media/sign.png',Buffer.from('some textual data'))]) {
      expect(await inspect(file)).toMatchObject({status:'unconfirmed',level:'person_and_signature'});
    }
    expect(await inspect(docx(body,'https://example.invalid/external'))).toMatchObject({status:'unsupported',limited:true});
  });
  it('requires both the named field and a nearby PDF graphic', async () => {
    const result = await inspect(pdf([line('Abstract'), line('Signature: Alice Chen')+' '+bitmap()]),'pdf','Alice Chen');
    expect(result).toEqual({status:'matched',level:'signature_image_clue',limited:false,unit:'page',location:2});
  });
  it.each([
    [[line('Alice Chen'), line('Signature: Bob Li')+' '+bitmap()],'person'],
    [[line('Signature: Alice Chen')+' '+bitmap(250,380)],'person_and_signature'],
    [[line('Signature: Alice Chen')+' '+bitmap()+' '+line('Photo',175,114)],'person_and_signature'],
    [[line('Digitally signed by Alice Chen')+' '+bitmap()],'person'],
    [[line('Signature: Alice Cheney')+' '+bitmap()],'none'],
  ] as [string[],string][])('avoids cross-page, distant, other-owner and certificate PDF evidence', async (pages,level) => {
    expect(await inspect(pdf(pages),'pdf','Alice Chen')).toMatchObject({status:'unconfirmed',level});
  });
  it('recognizes a drawn PDF ink annotation next to the named field', async () => {
    expect(await inspect(pdf([line('Signature: Alice Chen')],true),'pdf','Alice Chen')).toMatchObject({status:'matched',location:1});
  });
  it('marks unreadable scans and bounded coverage as limited', async () => {
    expect(await inspect(pdf([bitmap()]),'pdf','Alice Chen')).toMatchObject({status:'unconfirmed',level:'none',limited:true});
    expect(await inspect(pdf(Array(11).fill(line('Unrelated'))),'pdf','Alice Chen')).toMatchObject({limited:true});
  });
  it('requires several curved PDF strokes next to the named field', async () => {
    const curves = '175 99 m 180 112 188 114 192 103 c 198 96 208 116 214 110 c 220 100 224 103 233 108 c S';
    expect(await inspect(pdf([line('Signature: Alice Chen')+' '+curves]),'pdf','Alice Chen')).toMatchObject({status:'matched'});
    expect(await inspect(pdf([line('Signature: Alice Chen')+' 175 99 61 19 re S']),'pdf','Alice Chen')).toMatchObject({level:'person_and_signature'});
  });
  it.skipIf(process.platform !== 'darwin')('uses bounded system extraction for legacy Word and retains the limitation', async () => {
    const file = execFileSync('/usr/bin/textutil',['-stdin','-stdout','-format','txt','-inputencoding','UTF-8','-convert','doc'],{input:'Signature: Alice Chen',timeout:3000});
    expect(await inspect(file,'doc','Alice Chen')).toMatchObject({status:'unconfirmed',level:'person_and_signature',limited:true,reason:'legacy_format'});
  });
  it('rejects mismatched, oversized or cancelled inputs before parsing', async () => {
    expect(await inspect(pdf(['']), 'doc')).toMatchObject({status:'unsupported',reason:'format'});
    expect(await inspect(Buffer.alloc(embeddedSignatureByteLimit + 1),'pdf')).toMatchObject({reason:'size'});
    expect(await inspectEmbeddedSignature({data:pdf(['']),format:'pdf',person:'沈岚',signal:AbortSignal.abort()})).toMatchObject({reason:'cancelled'});
    const signal = new AbortController();
    const pending = inspectEmbeddedSignature({data:docx(p(text('签名：沈岚')+pict())),format:'docx',person:'沈岚',signal:signal.signal});
    signal.abort();
    expect(await pending).toMatchObject({reason:'cancelled'});
  });
});
