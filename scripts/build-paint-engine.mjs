import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync,writeFileSync,readdirSync,copyFileSync,rmSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {brotliCompressSync,constants} from 'node:zlib';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),checkout=process.argv[2]&&resolve(process.argv[2]);
const revision='79261615956ab21334e49ca1d384390272e647da',version='0.7.0-butler.4';
if(!checkout||existsSync(checkout))throw Error('Provide a new temporary checkout path.');
function run(command,args,cwd=root){const result=spawnSync(command,args,{cwd,encoding:'utf8',stdio:'inherit',env:{...process.env,NO_COLOR:'true'}});if(result.status!==0)throw Error(`${command} failed`);}
for(const [tool,pin] of [['rustc','1.95.0'],['trunk','0.21.14'],['wasm-bindgen','0.2.129'],['wasm-opt','123']]){
 const result=spawnSync(tool,['--version'],{encoding:'utf8'});if(result.status!==0||!result.stdout.includes(pin))throw Error(`${tool} ${pin} required`);
}
run('git',['clone','--filter=blob:none','--no-checkout','https://github.com/storytold/photocraft.git',checkout]);
run('git',['checkout','--detach',revision],checkout);
run('git',['apply',resolve(root,'vendor/photocraft/inline-regions.patch')],checkout);
run('trunk',['build','--release','--locked'],resolve(checkout,'apps/photocraft-web'));
const dest=resolve(root,'public/tools/photocraft',version);mkdirSync(dest,{recursive:true});
// This directory is owned by this build; retain only the new hashed assets.
for(const name of readdirSync(dest))if(/^photocraft-web-[a-f0-9]+(?:\.js|_bg\.wasm)(?:\.br)?$/.test(name))rmSync(resolve(dest,name));
for(const name of readdirSync(resolve(checkout,'dist/web')))if(/\.(html|js|wasm)$/.test(name))copyFileSync(resolve(checkout,'dist/web',name),resolve(dest,name));
for(const name of ['LICENSE-MIT','LICENSE-APACHE','LICENSE-brand.txt','ATTRIBUTION.md','HOSTING.md'])copyFileSync(resolve(root,'vendor/photocraft/notices',name),resolve(dest,name));
writeFileSync(resolve(dest,'NOTICE'),`Derived from PhotoCraft v0.7.0 (${revision}).\nModified by Mac Butler, 2026-10-14: bounded overview/region display, explicit layout, native left-tool flyouts and brush panels, visible-viewport popup bounds and optional brush outline. Original copyright and licenses retained.\n`);
const html=readFileSync(resolve(dest,'index.html'),'utf8'),script=html.match(/<script type="module">([\s\S]*?)<\/script>/)?.[1];if(!script)throw Error('Missing initializer');
const sha=(bytes,encoding='hex')=>createHash('sha256').update(bytes).digest(encoding),files={};
for(const name of readdirSync(dest).sort())if(name!=='release.json'&&!name.endsWith('.br'))files[name]=sha(readFileSync(resolve(dest,name)));
const manifest={version,source:`https://github.com/storytold/photocraft/tree/${revision}`,upstreamVersion:'0.7.0',modifications:'Bounded region view, explicit layout, deterministic tool buttons, native left-tool flyouts and brush panel, visible-viewport popup bounds, optional brush outline',initializerSha256:sha(script,'base64'),files};
writeFileSync(resolve(dest,'release.json'),JSON.stringify(manifest,null,2)+'\n');
for(const name of readdirSync(dest).filter(n=>n.endsWith('.wasm')))writeFileSync(resolve(dest,name+'.br'),brotliCompressSync(readFileSync(resolve(dest,name)),{params:{[constants.BROTLI_PARAM_QUALITY]:11}}));
console.log(`Packaged ${version}; pinned initializer sha256-${manifest.initializerSha256}`);
