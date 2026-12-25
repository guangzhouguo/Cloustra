import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync,chmodSync,symlinkSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';
import {nativeInferenceProxy} from '../src/server/brain-inference/native-network';
const directories:string[]=[];
const directory=()=>{const d=mkdtempSync(join(tmpdir(),'native-network-'));directories.push(d);return d;};
afterEach(()=>{for(const d of directories.splice(0))rmSync(d,{recursive:true,force:true});});
it('keeps existing routing when no host override is configured',()=>{expect(nativeInferenceProxy(directory())).toBeUndefined();});
it('accepts an owner-only local proxy setting',()=>{
 const d=directory();writeFileSync(join(d,'native-network.json'),JSON.stringify({proxyUrl:'http://127.0.0.1:7890'}),{mode:0o600});
 expect(nativeInferenceProxy(d)).toBe('http://127.0.0.1:7890');
});
it.each(['https://remote.example:443','http://user:secret@127.0.0.1:7890','http://127.0.0.1:7890/path','http://127.0.0.1:7890/?token=secret'])('rejects unsupported proxy configuration without exposing its contents: %s',proxyUrl=>{
 const d=directory();writeFileSync(join(d,'native-network.json'),JSON.stringify({proxyUrl}),{mode:0o600});
 expect(()=>nativeInferenceProxy(d)).toThrow('主机网络配置无效；未发起模型请求。');
});
it('rejects a writable-by-others file and symlink instead of silently changing route',()=>{
 const d=directory(),file=join(d,'native-network.json');writeFileSync(file,'{"proxyUrl":"http://127.0.0.1:7890"}',{mode:0o600});chmodSync(file,0o666);
 expect(()=>nativeInferenceProxy(d)).toThrow('主机网络配置无效');
 const other=directory();symlinkSync(file,join(other,'native-network.json'));expect(()=>nativeInferenceProxy(other)).toThrow('主机网络配置无效');
});
