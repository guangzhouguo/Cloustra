import { chmodSync, linkSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach,expect,it } from 'vitest';
import { readPublicListenerConfig } from '../src/server/public-config.js';
const dirs:string[]=[];
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
function fixture(){const dataDir=mkdtempSync(join(tmpdir(),'butler-public-config-'));dirs.push(dataDir);return {dataDir,localPort:4317,env:{}};}
it('keeps the public listener disabled without configuration and restores a saved config after restart',()=>{
 const input=fixture();expect(readPublicListenerConfig(input)).toBeUndefined();
 writeFileSync(join(input.dataDir,'public-entry.json'),JSON.stringify({origin:'https://butler.example.test',port:4318}),{mode:0o600});
 expect(readPublicListenerConfig(input)).toEqual({origin:'https://butler.example.test',port:4318});
 expect(readPublicListenerConfig({...input})).toEqual({origin:'https://butler.example.test',port:4318});
});
it('lets explicit environment configuration override a saved endpoint or disable the public listener',()=>{
 const input=fixture();writeFileSync(join(input.dataDir,'public-entry.json'),JSON.stringify({origin:'https://old.example.test',port:4418}),{mode:0o600});
 expect(readPublicListenerConfig({...input,env:{BUTLER_PUBLIC_ORIGIN:'https://new.example.test'}})).toEqual({origin:'https://new.example.test',port:4318});
 expect(readPublicListenerConfig({...input,env:{BUTLER_PUBLIC_PORT:'4518'}})).toEqual({origin:'https://old.example.test',port:4518});
 expect(readPublicListenerConfig({...input,env:{BUTLER_PUBLIC_ORIGIN:''}})).toBeUndefined();
});
it('refuses unsafe origins, ambiguous ports, and collisions with the trusted listener',()=>{
 const input=fixture();
 for(const origin of ['http://butler.example.test','https://butler.example.test/path','https://name:secret@butler.example.test','https://butler.example.test/','not-an-origin'])expect(()=>readPublicListenerConfig({...input,env:{BUTLER_PUBLIC_ORIGIN:origin}})).toThrow();
 for(const port of ['4317','0','1023','65536','4318.5','4.318e3',''])expect(()=>readPublicListenerConfig({...input,env:{BUTLER_PUBLIC_ORIGIN:'https://butler.example.test',BUTLER_PUBLIC_PORT:port}})).toThrow();
});
it('fails closed for malformed, writable or redirected config files',()=>{
 const input=fixture(),filename=join(input.dataDir,'public-entry.json'),target=join(input.dataDir,'target.json');
 writeFileSync(filename,'{',{mode:0o600});expect(()=>readPublicListenerConfig(input)).toThrow();
 writeFileSync(filename,JSON.stringify({origin:'https://butler.example.test',unexpected:true}));expect(()=>readPublicListenerConfig(input)).toThrow();
 writeFileSync(filename,JSON.stringify({origin:'https://butler.example.test'}));chmodSync(filename,0o644);expect(()=>readPublicListenerConfig(input)).toThrow();
 rmSync(filename);writeFileSync(target,JSON.stringify({origin:'https://butler.example.test'}),{mode:0o600});symlinkSync(target,filename);expect(()=>readPublicListenerConfig(input)).toThrow();
 rmSync(filename);linkSync(target,filename);expect(()=>readPublicListenerConfig(input)).toThrow();
});
