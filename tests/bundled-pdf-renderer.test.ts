import {execFile,execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {afterEach,expect,it,vi} from 'vitest';
import {renderPdf} from '../src/server/uw/pdf-renderer.js';

vi.mock('node:child_process',{spy:true});
const roots:string[]=[];
const python=resolve('.local/pdf-editor-venv/bin/python');
afterEach(()=>{vi.unstubAllEnvs();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'butler bundled pdf '));roots.push(root);
 const snapshot=join(root,'private source.pdf');
 execFileSync(python,['-c','import pymupdf,sys; d=pymupdf.open(); [d.new_page(width=200,height=400).insert_text((10,20),"Portable document") for _ in range(4)]; d.save(sys.argv[1])',snapshot]);
 vi.stubEnv('BUTLER_PDF_RENDERER','python');vi.stubEnv('UW_PDF_PYTHON',python);
 return {snapshot,directory:root,deadline:performance.now()+10000,timeoutMs:10000,signal:new AbortController().signal};
}
it('renders bounded previews with the packaged Python and no external PDF commands',async()=>{
 const options=fixture();
 expect(await renderPdf(options)).toBe(4);
 const pages=readdirSync(options.directory).filter(name=>/^page-\d+\.png$/.test(name));
 expect(pages.sort()).toEqual(['page-1.png','page-2.png','page-3.png']);
 for(const page of pages){const bytes=readFileSync(join(options.directory,page));expect(bytes.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');expect(Math.max(bytes.readUInt32BE(16),bytes.readUInt32BE(20))).toBeLessThanOrEqual(1400);}
});
it('uses the configured document runtime when the host service cannot find Poppler',async()=>{
 const options=fixture();
 vi.stubEnv('BUTLER_PDF_RENDERER','');
 vi.stubEnv('PATH',options.directory);
 // The service can have a different PATH from the interactive developer shell.
 const actual=await vi.importActual<typeof import('node:child_process')>('node:child_process');
 const missing=vi.mocked(execFile);
 missing.mockImplementation(((cmd:string,...args:unknown[])=>Reflect.apply(actual.execFile,undefined,[
  /(?:^|\/)(pdfinfo|pdftoppm)$/.test(cmd)?join(options.directory,'uninstalled-command'):cmd,...args
 ])) as typeof execFile);
 try{
  expect(await renderPdf(options)).toBe(4);
  expect(readFileSync(join(options.directory,'page-1.png')).subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');
 }finally{missing.mockRestore();}
});
it('uses the explicitly selected Python runtime and reports its absence instead of silently using a developer tool',async()=>{
 const options=fixture();vi.stubEnv('UW_PDF_PYTHON',join(options.directory,'missing-python'));
 await expect(renderPdf(options)).rejects.toThrow(/组件未安装/);
});
it('rejects corrupt documents and cancellation without leaving rendered pages',async()=>{
 const options=fixture();writeFileSync(options.snapshot,'%PDF-1.4 corrupt');
 await expect(renderPdf(options)).rejects.toThrow(/损坏|格式/);
 const controller=new AbortController();controller.abort();
 await expect(renderPdf({...options,signal:controller.signal})).rejects.toThrow(/已停止/);
 expect(readdirSync(options.directory).filter(name=>name.endsWith('.png'))).toEqual([]);
});
