import {it,expect} from 'vitest';
import {mkdtemp,rm,readFile,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {prepareDailyChromeBridge} from '../src/server/browser/daily-chrome/runtime';
it('preserves a private native credential across backend restarts and updates only the local endpoint',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'daily-runtime-'));try{const options={dataDir:dir,manifestPath:resolve('extensions/daily-chrome/manifest.json'),port:4327},a=await prepareDailyChromeBridge(options);a.dispose();const path=join(dir,'daily-chrome-native.json'),first=JSON.parse(await readFile(path,'utf8'));expect((await stat(path)).mode&0o777).toBe(0o600);expect(first.endpoint).toBe('ws://127.0.0.1:4327/api/native/daily-chrome');const b=await prepareDailyChromeBridge({...options,port:4328});b.dispose();const next=JSON.parse(await readFile(path,'utf8'));expect(next.token).toBe(first.token);expect(next.endpoint).toContain(':4328/');await writeFile(path,'corrupt');await expect(prepareDailyChromeBridge(options)).rejects.toThrow();expect(await readFile(path,'utf8')).toBe('corrupt');}finally{await rm(dir,{recursive:true,force:true});}
});
