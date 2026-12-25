// The builders receive only the public key. Sign the matching, verified private
// CI artifacts on the release Mac using the existing Sparkle Keychain identity.
import {createHash,createPublicKey,verify} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,lstatSync,copyFileSync,constants} from 'node:fs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {strict as assert} from 'node:assert';
import {ensureSparkle} from './sparkle-runtime.mjs';
import {fileNames,stableOffer,catalogName,inventoryName} from '../native/desktop/updates/stable-installer.mjs';
import {validateWindowsPayload} from '../native/desktop/windows-update/files.mjs';
import {releaseSchema} from './release-lib.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
const raw=Buffer.from(readFileSync(join(root,'native/UpdatePublicKey.txt'),'utf8').trim(),'base64');
assert.equal(raw.length,32);
const key=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),raw]),format:'der',type:'spki'});
const json=file=>JSON.parse(readFileSync(file,'utf8'));
const output=(file,contents)=>writeFileSync(file,contents,{flag:'wx',mode:0o600});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

function sign(file){
 const signature=execFileSync(join(dirname(ensureSparkle(root)),'bin/sign_update'),
  ['--account','mac-butler-desktop-updates','-p',file],{encoding:'utf8'}).trim();
 const payload=readFileSync(file,'utf8');
 assert(verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')));
 return {format:1,payload,signature};
}

function prepare(windows,linux,destination){
 const candidate=json(join(destination,'appcast.xml.candidate.json'));
 const {version,channel,buildId}=candidate;
 assert.equal(channel,'stable');
 const revision=execFileSync('git',['rev-parse','refs/tags/v'+version+'^{commit}'],{encoding:'utf8'}).trim();
 assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),revision);
 const mac=json(join(destination,'Cloustra-'+version+'-macOS-arm64.manifest.json'));
 assert.equal(mac.revision,revision);
 assert(mac.origin&&new URL(mac.origin).protocol==='https:');
 assert.equal(json(join(linux,'cloustra-account.json')).origin,mac.origin,'Linux gateway differs from Mac');
 const catalog={format:1,channel,version,revision};
 const describe=name=>{
  const file=join(destination,name);
  assert(lstatSync(file).isFile());
  const item={name,sha256:digest(readFileSync(file)),size:lstatSync(file).size};
  candidate.assets.push({...item,kind:'archive'});
  return item;
 };
 for(const [platform,folder] of [['win32',windows],['linux',linux]]){
  const info=releaseSchema.parse(json(join(folder,'release-info.json')));
  assert.equal(info.revision,revision);assert.equal(info.channel,channel);assert.equal(info.version,version);
  const name=fileNames(version)[platform],file=join(folder,name);
  assert(lstatSync(file).isFile());
  const bytes=readFileSync(file);
  assert(bytes.subarray(0,2).equals(Buffer.from(platform==='win32'?'MZ':'!<')));
  copyFileSync(file,join(destination,name),constants.COPYFILE_EXCL);
  catalog[platform]={...describe(name),buildId:info.buildId};
  if(platform==='win32'){
   const request=join(folder,'Cloustra-Windows-payload.json');
   assert(lstatSync(request).isFile());
   const manifest=validateWindowsPayload(readFileSync(request,'utf8'),channel);
   assert.equal(manifest.revision,revision);assert.equal(manifest.version,version);assert.equal(manifest.buildId,info.buildId);
   assert(manifest.files.some(f=>f.path==='resources/cloustra-account.json'&&f.sha256===digest(JSON.stringify({origin:mac.origin}))),'Windows gateway differs from Mac');
   assert(manifest.files.some(f=>f.path==='resources/app.asar'),'Missing Windows Electron desktop');
   const publicKey=key.export({type:'spki',format:'pem'});
   assert(manifest.files.some(f=>f.path==='resources/cloustra-windows-update-public.pem'&&f.sha256===digest(publicKey)));
   output(join(destination,inventoryName),JSON.stringify(sign(request)));
   catalog.inventory=describe(inventoryName);
  }
 }
 const unsigned=join(destination,'desktop.candidate.json');
 output(unsigned,JSON.stringify(catalog));
 const signed=sign(unsigned);
 for(const platform of ['win32','linux'])assert.equal(stableOffer(signed,key,platform,'x64','0.0.0').version,version);
 output(join(destination,catalogName),JSON.stringify(signed));describe(catalogName);
 output(join(destination,'all.candidate.json'),JSON.stringify(candidate,null,2));
 console.log('Verified',version,revision,buildId,catalog.win32.buildId,catalog.linux.buildId);
}

const [action,...args]=process.argv.slice(2);
if(action==='public-key'&&!args.length){
 mkdirSync(join(root,'.local'),{recursive:true});
 output(join(root,'.local/stable-public.pem'),key.export({format:'pem',type:'spki'}));
}else if(action==='sign'&&args.length===3)prepare(...args.map(file=>resolve(file)));
else throw Error('Expected public-key or sign <windows artifact> <linux artifact> <approved Mac output>');
