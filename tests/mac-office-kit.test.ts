import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fixturePython} from './helpers/python';
import {macOfficeKit,kitInvocation} from '../src/server/uw/office-kit';
import {convertOfficeToPdf,officePreviewReady} from '../src/server/uw/office-preview';

const kit=await macOfficeKit();
const roots:string[]=[];
afterEach(async()=>{
 vi.unstubAllEnvs();
 for(const dir of roots.splice(0))await rm(dir,{recursive:true,force:true});
});

it.skipIf(!kit)('uses the installed Kit with no working desktop suite, including long and non-ASCII paths',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'kit-office-'));roots.push(dir);
 vi.stubEnv('BUTLER_SOFFICE_PATH',join(dir,'unavailable'));
 expect(await officePreviewReady()).toBe(true);
 const input=join(dir,'中文 项目'.repeat(7)+'.docx');
 execFileSync(fixturePython,['-c','import sys,docx; d=docx.Document(); d.add_paragraph("Office Kit test"); d.save(sys.argv[1])',input]);
 const original=await readFile(input);
 const pdf=await convertOfficeToPdf(input,dir,'docx');
 expect((await readFile(pdf)).subarray(0,5).toString()).toBe('%PDF-');
 expect(await readFile(input)).toEqual(original);
 // Explicit overrides stay authoritative, even when Kit is present.
 await expect(convertOfficeToPdf(input,dir,'docx',{soffice:join(dir,'missing')})).rejects.toMatchObject({status:503});
},30000);

it.skipIf(process.platform!=='darwin')('pins the conversion environment, source and limits, even with a managed install',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'kit-cli-'));roots.push(dir);
 const cli=join(dir,'node_modules/@deepseek-ai/libreoffice-kit/lib/cli.js'),engine=join(dir,'managed'),modules=join(dir,'node_modules');
 const file=join(dir,'source.doc');
 await writeFile(file,'test');
 const out=await kitInvocation({cli,engine,modules},dir,file,join(dir,'out.pdf'),1500,2048);
 expect(out.command).toBe('/usr/bin/sandbox-exec');
 expect(out.args[1]).toContain('deny network-outbound');
 expect(out.args).toContain(cli);
 expect(out.args.slice(-10)).toEqual(['--timeout-ms','1500','--max-input-bytes','2048','--max-output-bytes','2048','--max-archive-entries','10000','--max-uncompressed-bytes','209715200']);
 expect(out.env.NODE_PATH).toBe(modules);
 expect(out.env.HOME).toBe(out.env.TMPDIR);
 expect(out.env.NODE_OPTIONS).toBeUndefined();
});
