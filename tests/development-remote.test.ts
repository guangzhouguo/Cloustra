import {afterEach,expect,it} from 'vitest';
import {chmodSync,mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
// @ts-ignore Real release launcher environment.
import {runtimeEnvironment} from '../scripts/release-lib.mjs';
import {readPublicListenerConfig} from '../src/server/public-config';
const roots:string[]=[];
function fixture(){const root=mkdtempSync(join(tmpdir(),'butler-dev-remote-'));roots.push(root);const data=join(root,'.local/development');mkdirSync(data,{recursive:true,mode:0o700});return {root,data,file:join(data,'remote-preview.json')};}
afterEach(()=>roots.splice(0).forEach(root=>rmSync(root,{recursive:true,force:true})));
const config={enabled:true,publicPort:4328,previewOrigin:'https://preview.example.test:8444'};
it('requires private explicit opt-in and keeps its listener separate from the stable instance',()=>{
 const {root,data,file}=fixture();
 writeFileSync(join(data,'public-entry.json'),JSON.stringify({origin:'https://public.example.test',port:4318,basePath:'/computers/11111111-1111-4111-8111-111111111111'}),{mode:0o600});
 const inherited={BUTLER_PUBLIC_ORIGIN:'https://production.example.test',BUTLER_PUBLIC_PORT:'4318',MAC_BUTLER_DEVELOPMENT_PREVIEW_ORIGIN:'https://wrong.example.test'};
 let env=runtimeEnvironment(root,{channel:'development'},inherited);
 expect(readPublicListenerConfig({dataDir:data,localPort:4327,env})).toBeUndefined();
 expect(env.MAC_BUTLER_DEVELOPMENT_PREVIEW_ORIGIN).toBeUndefined();
 writeFileSync(file,JSON.stringify(config),{mode:0o600});
 env=runtimeEnvironment(root,{channel:'development'},inherited);
 expect(readPublicListenerConfig({dataDir:data,localPort:4327,env})).toEqual({origin:'https://public.example.test',port:4328,basePath:'/computers/11111111-1111-4111-8111-111111111111'});
 expect(env.MAC_BUTLER_DEVELOPMENT_PREVIEW_ORIGIN).toBe(config.previewOrigin);
 expect(env.MAC_BUTLER_DATA_DIR).toBe(data);
 const stable=runtimeEnvironment(root,{channel:'stable'},inherited);
 expect(stable.BUTLER_PUBLIC_PORT).toBe('4318');
});
it('rejects collisions and invalid public origins instead of exposing the local admin listener',()=>{
 const {root,file}=fixture();
 for(const publicPort of [4317,4318,4327,0,65536,4328.5]){
  writeFileSync(file,JSON.stringify({...config,publicPort}),{mode:0o600});
  expect(()=>runtimeEnvironment(root,{channel:'development'},{})).toThrow();
 }
 for(const previewOrigin of ['http://preview.example.test','https://preview.example.test/path','https://name:secret@preview.example.test']){
  writeFileSync(file,JSON.stringify({...config,previewOrigin}),{mode:0o600});
  expect(()=>runtimeEnvironment(root,{channel:'development'},{})).toThrow();
 }
});
it('rejects unsafe opt-in files and permits removing the opt-in to return to local-only',()=>{
 const {root,file}=fixture();writeFileSync(file,JSON.stringify(config),{mode:0o600});chmodSync(file,0o644);
 expect(()=>runtimeEnvironment(root,{channel:'development'},{})).toThrow();
 rmSync(file);const target=join(root,'external.json');writeFileSync(target,JSON.stringify(config),{mode:0o600});symlinkSync(target,file);
 expect(()=>runtimeEnvironment(root,{channel:'development'},{})).toThrow();
 rmSync(file);expect(runtimeEnvironment(root,{channel:'development'},{}).BUTLER_PUBLIC_ORIGIN).toBe('');
});
