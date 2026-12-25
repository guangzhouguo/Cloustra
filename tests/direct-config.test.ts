import { mkdtempSync, chmodSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { readDirectConfig, readDirectConfigStatus } from '../src/server/direct-config.js';
const dirs:string[]=[];
function fixture(){const root=mkdtempSync(join(tmpdir(),'direct-config-'));dirs.push(root);const dir=join(root,'data');mkdirSync(dir,{mode:0o700});return {root,dir,file:join(dir,'direct-connection.json')};}
function write(file:string,value:unknown={enabled:true,stunServers:['stun:stun.example.org:3478']}){writeFileSync(file,JSON.stringify(value),{mode:0o600});}
afterEach(()=>{for(const dir of dirs.splice(0))rmSync(dir,{recursive:true,force:true});});
it('reads an explicitly enabled private owner config',()=>{const {dir,file}=fixture();write(file);expect(readDirectConfig(dir)).toEqual({enabled:true,stunServers:['stun:stun.example.org:3478']});});
it('fails closed with a sanitized reason for malformed, missing and unsafe config',()=>{
  const {root,dir,file}=fixture();expect(readDirectConfigStatus(dir).reason).toBe('not-configured');
  for(const value of [{enabled:true,stunServers:['turn:secret.example.org']},{enabled:true,stunServers:[],token:'private-token'}]){write(file,value);expect(readDirectConfig(dir)).toBeNull();expect(readDirectConfigStatus(dir).reason).toBe('invalid-config');}
  write(file);chmodSync(file,0o644);expect(readDirectConfig(dir)).toBeNull();chmodSync(file,0o600);chmodSync(dir,0o755);expect(readDirectConfig(dir)).toBeNull();chmodSync(dir,0o700);
  const alias=join(root,'alias');symlinkSync(dir,alias);expect(readDirectConfig(alias)).toBeNull();
  const other=join(root,'other');linkSync(file,other);expect(readDirectConfig(dir)).toBeNull();
});
it('rejects malformed JSON, symlink files, oversized files, nonfiles and special permission bits',()=>{
 const {root,dir,file}=fixture();writeFileSync(file,'{broken',{mode:0o600});expect(readDirectConfig(dir)).toBeNull();
 write(file);chmodSync(file,0o4600);expect(readDirectConfig(dir)).toBeNull();chmodSync(file,0o600);
 writeFileSync(file,' '.repeat(4097));expect(readDirectConfig(dir)).toBeNull();rmSync(file);
 const target=join(root,'private-config');write(target);symlinkSync(target,file);expect(readDirectConfig(dir)).toBeNull();rmSync(file);mkdirSync(file,{mode:0o600});expect(readDirectConfig(dir)).toBeNull();
});
