import {afterEach,expect,it} from 'vitest';
import {mkdtemp,rm,writeFile,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createSpotlightSearch} from '../src/server/file-search-spotlight.js';
import {scanPortablePdf,type PdfProbe} from '../src/server/file-search-pdf.js';
import {minimalPdf} from './helpers/minimal-pdf.js';

const roots:string[]=[];
afterEach(async()=>{for(const root of roots.splice(0)) await rm(root,{recursive:true,force:true});});
const probe:PdfProbe={term:'beta-prime corrections',pattern:'beta-prime\\s+corrections',prime:true,focused:true};
const scan=(data:Buffer,startPage=1,spec=probe)=>scanPortablePdf({data,startPage,pageLimit:8,specs:[spec]},new AbortController().signal);

// Regular PDF content operators and standard fonts, independent of the OS fonts and PDFKit.
function drawn(stream:string,rotate=0){
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 280] /Rotate '+rotate+' /Resources << /Font << /F 4 0 R /S 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>',
    '<< /Length '+Buffer.byteLength(stream)+' >>\nstream\n'+stream+'\nendstream'];
  let text='%PDF-1.4\n';const offsets=[0];
  for(const [i,object] of objects.entries()){offsets.push(Buffer.byteLength(text));text+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
  const start=Buffer.byteLength(text);
  return Buffer.from(text+'xref\n0 7\n0000000000 65535 f \n'+offsets.slice(1).map(x=>String(x).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
}
const label=(text:string,style='',x=18,y=180)=>'BT /F 15 Tf '+x+' '+y+' Td '+style+' ('+text+') Tj ET\n';

it('returns a visible page and the source phrase through the ordinary provider on a Linux profile',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'butler-portable-pdf-')));roots.push(root);
  await writeFile(join(root,'Tidal model.pdf'),minimalPdf([...Array<string>(8).fill('Ordinary text.'),'Actual beta-prime corrections.']));
  const provider=createSpotlightSearch({platform:'linux',roots:[root]});
  const [hit]=await provider.search(['Tidal model']);expect(hit).toBeDefined();
  const signal=new AbortController().signal;
  const first=await provider.verifyLeaderQualifier(hit.id,'beta prime修正的模型',hit.mtime,signal,1,'β′ corrections');
  expect(first).toMatchObject({status:'unconfirmed',checkedFrom:1,checkedThrough:8,nextPage:9,textCoverage:'bounded_text'});
  const next=await provider.verifyLeaderQualifier(hit.id,'beta prime修正的模型',hit.mtime,signal,first.nextPage!,'β′ corrections');
  expect(next).toMatchObject({status:'matched',page:9,phrase:'beta-prime corrections',snippet:'Actual beta-prime corrections.'});
});

it('requires pixels painted by the phrase, including on rotated pages and colored backgrounds',async()=>{
  const target='beta-prime corrections';
  const backdrop='0 g 0 0 420 280 re f\n';
  expect((await scan(drawn(backdrop+label(target,'1 g'),90)))?.match).toMatchObject({page:1,phrase:target});
  // Text extraction alone would return the same target for every example.
  for(const data of [
    drawn(label(target,'3 Tr')),
    drawn(label(target,'1 g')),
    drawn(label(target)+'1 g 0 0 420 280 re f\n'),
    drawn(label('XXXXXXXXXXXXXXX')+label(target,'3 Tr')),
    drawn('q 0 0 1 1 re W n '+label(target)+'Q'),
    drawn(label('beta-prime')+label('corrections','',240,180)),
  ]) expect((await scan(data))?.match).toBeUndefined();
},12000);

it('reads actual Greek glyphs and their prime from a standard PDF Symbol font',async()=>{
  const spec={...probe,term:'β′ corrections',pattern:"β[′']\\s+corrections"};
  const valid=drawn('BT /S 18 Tf 18 180 Td (b\\242) Tj /F 18 Tf ( corrections) Tj ET');
  const wrong=drawn('BT /S 18 Tf 18 180 Td (b) Tj /F 18 Tf ( corrections) Tj ET');
  expect((await scan(valid,1,spec))?.match).toMatchObject({phrase:'β′ corrections',page:1});
  expect((await scan(wrong,1,spec))?.match).toBeUndefined();
});

it('keeps references, scanned pages and a cancelled scan out of affirmative evidence',async()=>{
  const data=minimalPdf(['','Ordinary text.','References','beta-prime corrections']);
  expect(await scan(data)).toMatchObject({checkedThrough:3,totalPages:4,referenceSection:true,textCoverage:'limited_text'});
  expect(await scan(minimalPdf(['']))).toMatchObject({checkedThrough:1,textCoverage:'no_text'});
  expect(await scan(data,6)).toBeUndefined();
  const signal=AbortSignal.abort();
  await expect(async()=>scanPortablePdf({data,specs:[probe],pageLimit:2,startPage:1},signal)).rejects.toThrow();
});

it('removes a cancelled queued proof and serves the next request within its original deadline',async()=>{
  const request={data:minimalPdf(['Actual beta-prime corrections.']),startPage:1,pageLimit:2,specs:[probe]};
  const first=scanPortablePdf(request,new AbortController().signal);
  const controller=new AbortController();
  const cancelled=scanPortablePdf(request,controller.signal);
  const next=scanPortablePdf(request,new AbortController().signal);
  controller.abort(new Error('Cancelled queued proof'));
  await expect(cancelled).rejects.toThrow('Cancelled queued proof');
  const proofs=await Promise.all([first,next]);
  expect(proofs.map(result=>result?.match?.phrase)).toEqual(['beta-prime corrections','beta-prime corrections']);
});
