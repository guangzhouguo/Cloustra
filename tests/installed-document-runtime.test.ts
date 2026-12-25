import {mkdtempSync,mkdirSync,writeFileSync,rmSync,renameSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {afterEach,expect,it} from 'vitest';
// @ts-expect-error Build/launch tooling is intentionally maintained as native ESM.
import {runtimeEnvironment} from '../scripts/release-lib.mjs';

const roots:string[]=[];
const release={channel:'stable',buildId:'stable-runtime-test'};
const tools={UW_PDF_PYTHON:'runtime/python/bin/python3',BUTLER_SOFFICE_PATH:'runtime/office/LibreOffice.app/Contents/MacOS/soffice',BUTLER_NOTABILITY_CONVERTER:'runtime/notability/bin/notability-convert'};
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){
 const base=mkdtempSync(join(tmpdir(),'butler full runtime '));roots.push(base);const root=join(base,'app');mkdirSync(root);
 writeFileSync(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',...release}));
 for(const file of Object.values(tools)){mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),'runtime',{mode:0o755});}
 writeFileSync(join(root,'runtime/documents.json'),'{"format":1}');return {base,root};
}
it('selects relocated packaged document tools without inheriting a developer Python environment',()=>{
 const f=fixture(),root=join(f.base,'Moved App');renameSync(f.root,root);
 const env=runtimeEnvironment(root,release,{PATH:'/usr/bin:/bin',PYTHONHOME:'/old-python',PYTHONPATH:'/old-library',UW_PDF_PYTHON:'/old-python/bin/python'},{platform:'linux'});
 for(const [name,file] of Object.entries(tools))expect(env[name]).toBe(join(root,file));
 expect(env.BUTLER_PDF_RENDERER).toBe('python');expect(env.PYTHONNOUSERSITE).toBe('1');expect(env.PYTHONDONTWRITEBYTECODE).toBe('1');
 expect(env.PYTHONHOME).toBeUndefined();expect(env.PYTHONPATH).toBeUndefined();
});
it('rejects incomplete or externally linked bundled tools before starting a service',()=>{
 const f=fixture(),python=join(f.root,tools.UW_PDF_PYTHON);rmSync(python);
 expect(()=>runtimeEnvironment(f.root,release,{}, {platform:'linux'})).toThrow(/document runtime/i);
 const outside=join(f.base,'outside-python');writeFileSync(outside,'external',{mode:0o755});symlinkSync(outside,python);
 expect(()=>runtimeEnvironment(f.root,release,{}, {platform:'linux'})).toThrow(/document runtime/i);
});
it.each(['stable','development'])('keeps %s installed data outside the complete application bundle and aliases',channel=>{
 const f=fixture(),bundle=join(f.base,'Mac Butler.app'),root=join(bundle,'Contents/Resources/app');
 mkdirSync(dirname(root),{recursive:true});renameSync(f.root,root);
 const info={...release,channel};writeFileSync(join(root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',...info}));
 const alias=join(f.base,'bundle alias');symlinkSync(bundle,alias);
 const key=channel==='development'?'BUTLER_DEV_DATA_DIR':'MAC_BUTLER_DATA_DIR';
 for(const data of [join(root,'data'),join(bundle,'Contents/state'),join(alias,'Contents/state')])expect(()=>runtimeEnvironment(root,info,{HOME:f.base,[key]:data},{platform:'linux'})).toThrow(/external|application|外部|应用/i);
 const external=join(f.base,'user data');
 expect(runtimeEnvironment(root,info,{HOME:f.base,[key]:external},{platform:'linux'}).MAC_BUTLER_DATA_DIR).toBe(external);
});
it('keeps Python and Notability when a new bundle explicitly omits LibreOffice',()=>{
 const {root}=fixture();
 rmSync(join(root,'runtime/office'),{recursive:true});
 writeFileSync(join(root,'runtime/documents.json'),JSON.stringify({format:1,office:null}));
 const env=runtimeEnvironment(root,release,{PATH:'/usr/bin:/bin',BUTLER_SOFFICE_PATH:'/stale/LibreOffice.app/soffice'},{platform:'darwin'});
 expect(env.BUTLER_SOFFICE_PATH).toBeUndefined();
 expect(env.UW_PDF_PYTHON).toBe(join(root,tools.UW_PDF_PYTHON));
 expect(env.BUTLER_NOTABILITY_CONVERTER).toBe(join(root,tools.BUTLER_NOTABILITY_CONVERTER));
});
