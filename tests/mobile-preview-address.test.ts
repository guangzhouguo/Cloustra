import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync,chmodSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ComputerAccess} from '../src/server/computer-access';
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){const dataDir=mkdtempSync(join(tmpdir(),'mobile-preview-address-'));roots.push(dataDir);writeFileSync(join(dataDir,'cloud-inbox.json'),JSON.stringify({origin:'https://public.example',secret:'a'.repeat(43)}),{mode:0o600});return {dataDir,file:join(dataDir,'preview-address.json'),access:new ComputerAccess({dataDir,channel:'development',fetch:async()=>{throw Error('cloud discovery not needed');}})};}
it('uses a saved dedicated gateway without changing enrollment or the public origin',async()=>{
 const f=fixture();writeFileSync(f.file,JSON.stringify({origin:'https://public.example:8443'}),{mode:0o600});
 expect(await f.access.previewConnection()).toMatchObject({url:'https://public.example:8443/'});expect(f.access.status().url).toBe('https://public.example/');
});
it('rejects unsafe or ambiguous addresses and non-private configuration',async()=>{
 const f=fixture();for(const origin of ['http://public.example:8443','https://public.example','https://public.example:8443/path','https://user:pass@public.example:8443']){
  writeFileSync(f.file,JSON.stringify({origin}),{mode:0o600});await expect(f.access.previewConnection()).rejects.toThrow();
 }
 writeFileSync(f.file,JSON.stringify({origin:'https://public.example:8443'}),{mode:0o600});chmodSync(f.file,0o644);await expect(f.access.previewConnection()).rejects.toThrow();
 rmSync(f.file);symlinkSync(join(f.dataDir,'cloud-inbox.json'),f.file);await expect(f.access.previewConnection()).rejects.toThrow();
});
