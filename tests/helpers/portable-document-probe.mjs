// Maintainer-only artifact probe. Inputs and output remain outside the app bundle.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';

const root=process.argv[2],data=process.argv[3];
const {runtimeEnvironment,readRelease}=await import(pathToFileURL(join(root,'scripts/release-lib.mjs')));
const strictPath='/usr/bin:/bin:/usr/sbin:/sbin';
const env={...runtimeEnvironment(root,readRelease(join(root,'dist/server')),process.env),PATH:strictPath,PYTHONDONTWRITEBYTECODE:'1'};
Object.assign(process.env,env);
const python=env.UW_PDF_PYTHON,soffice=env.BUTLER_SOFFICE_PATH,converter=env.BUTLER_NOTABILITY_CONVERTER;
for(const [actual,relative] of [[python,'runtime/python/bin/python3'],...(soffice?[[soffice,'runtime/office/LibreOffice.app/Contents/MacOS/soffice']]:[]),[converter,'runtime/notability/bin/notability-convert']]){
 assert.equal(actual,join(root,relative),'document tool must be explicitly bundled');
 assert.ok(realpathSync(actual).startsWith(realpathSync(join(root,'runtime'))+'/'),'document tool must resolve inside bundled runtime');
}
const runPython=(args)=>execFileSync(python,args,{env,timeout:60000});
const validatePdf=(path,text,pages)=>runPython(['-I','-B','-c','import sys,pymupdf; d=pymupdf.open(sys.argv[1]); assert sys.argv[2] in "".join(p.get_text() for p in d); assert len(d)==int(sys.argv[3]) if sys.argv[3] else len(d)>0',path,text,pages===undefined?'':String(pages)]);
const source=join(data,'source.pdf'),image=join(data,'image.png'),pages=join(data,'pages');mkdirSync(pages);
runPython(['-I','-B','-c','import sys,pymupdf; from PIL import Image; d=pymupdf.open(); [d.new_page().insert_text((20,40),"Portable preview") for _ in range(4)]; d.save(sys.argv[1]); Image.new("RGB",(3,4)).save(sys.argv[2]); assert Image.open(sys.argv[2]).size==(3,4)',source,image]);
const {renderPdf}=await import(pathToFileURL(join(root,'dist/server/server/uw/pdf-renderer.js')));
assert.equal(await renderPdf({snapshot:source,directory:pages,deadline:performance.now()+30000,timeoutMs:30000,signal:new AbortController().signal}),4);
assert.equal(readFileSync(join(pages,'page-1.png')).subarray(0,8).toString('hex'),'89504e470d0a1a0a');

if(soffice){
const docx=join(data,'sample.docx');
runPython(['-I','-B','-c',`import sys,zipfile
with zipfile.ZipFile(sys.argv[1],'w') as z:
 z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
 z.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
 z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Portable Office verification</w:t></w:r></w:p><w:sectPr/></w:body></w:document>')`,docx]);
const {convertOfficeToPdf}=await import(pathToFileURL(join(root,'dist/server/server/uw/office-preview.js')));
for(const [kind,text] of [['docx','Portable Office verification'],['pptx','Portable PowerPoint verification'],['xlsx','Portable Excel verification']]){
 const pdf=await convertOfficeToPdf(join(data,'sample.'+kind),join(data,'office-'+kind),kind,{soffice});
 validatePdf(pdf,text,1);
}

}
const note=join(data,'synthetic.note'),noteOutput=join(data,'notability');mkdirSync(noteOutput);
runPython(['-B',join(data,'notability-fixture.py'),note]);
const {convertNotability}=await import(pathToFileURL(join(root,'dist/server/server/uw/notability-preview.js')));
const converted=await convertNotability(note,noteOutput,python,{worker:join(root,'scripts/notability/worker.py'),converter});
assert.equal(converted.kind,'note');
validatePdf(converted.path,'Background page 2',2);validatePdf(converted.path,'Typed note text',2);
console.log(JSON.stringify({documentProbe:'passed',formats:['pdf','png',...(soffice?['docx','pptx','xlsx']:[]),'note'],strictChildPath:process.env.PATH,bundledTools:true}));
