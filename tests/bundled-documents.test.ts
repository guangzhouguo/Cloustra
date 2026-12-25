import {afterEach,expect,it} from 'vitest';
import {existsSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// @ts-ignore Build-time Node tooling.
import {stageBundledDocuments,verifyPythonArchive,pythonPackageArguments,cachedWheelArguments} from '../scripts/bundled-documents.mjs';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){const root=mkdtempSync(join(tmpdir(),'bundled-documents-'));roots.push(root);return root;}
it('can route isolated build downloads through an explicit proxy without disabling TLS verification',()=>{
 const args=pythonPackageArguments('http://127.0.0.1:7890');expect(args).toContain('--isolated');expect(args).toContain('--proxy');expect(args).toContain('http://127.0.0.1:7890');expect(args).toContain('https://pypi.org/simple');expect(args).not.toContain('--trusted-host');
 for(const value of ['http://user:password@example.com','file:///tmp/proxy','http://example.com/#secret'])expect(()=>pythonPackageArguments(value)).toThrow(/proxy/i);
 expect(pythonPackageArguments()).not.toContain('--proxy');
});

it.each([['linux','arm64'],['darwin','x64']])('rejects unsupported full-runtime target %s-%s before creating a payload',async(platform,arch)=>{
 const root=fixture(),payload=join(root,'payload');
 await expect(stageBundledDocuments(payload,{platform,arch,cache:join(root,'cache')})).rejects.toThrow(/darwin-arm64/);
 expect(existsSync(payload)).toBe(false);
});

it('rejects an unverified Python archive rather than extracting it',()=>{
 const root=fixture(),archive=join(root,'python.tar.gz');writeFileSync(archive,'untrusted download');
 expect(()=>verifyPythonArchive(archive,'darwin','arm64')).toThrow(/checksum/i);
 expect(()=>verifyPythonArchive(archive,'darwin','x64')).toThrow(/darwin-arm64/);
});

it.skipIf(process.platform!=='darwin'||process.arch!=='arm64')('refuses the retired full Office override before staging any files',async()=>{
 const root=fixture(),cache=join(root,'cache');
 await expect(stageBundledDocuments(join(root,'payload'),{platform:'darwin',arch:'arm64',cache,officeApp:join(root,'Old.app')})).rejects.toThrow(/no longer/i);
 expect(existsSync(cache)).toBe(false);
});

it.skipIf(process.platform!=='darwin'||process.arch!=='arm64')('refuses stale full-suite files even if the caller did not pass an Office path',async()=>{
 const root=fixture(),payload=join(root,'payload');
 mkdirSync(join(payload,'runtime/office/LibreOffice.app'),{recursive:true});
 await expect(stageBundledDocuments(payload,{platform:'darwin',arch:'arm64',cache:join(root,'cache')})).rejects.toThrow(/full Office/i);
 expect(existsSync(join(root,'cache'))).toBe(false);
});

it('uses only hash-pinned local wheels when both cached packages are present',async()=>{
 const cache=fixture(),wheel=join(cache,'package.whl');
 const expected={'https://example.org/package.whl':'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'};
 expect(cachedWheelArguments(cache,expected)).toBeUndefined();
 writeFileSync(wheel,'abc');
 const args=cachedWheelArguments(cache,expected);
 expect(args).toContain('--no-index');
 expect(args).toContain('--no-deps');
 expect(args).toContain(wheel);
 writeFileSync(wheel,'xyz');
 expect(()=>cachedWheelArguments(cache,expected)).toThrow(/checksum/);
});
