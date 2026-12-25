import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileNames,inventoryName,catalogName,stableInstaller,stableOffer} from '../updates/stable-installer.mjs';

const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const bytes=Buffer.from('test package');
const file=name=>({name,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
function catalog(changes={}){
 const version='1.2.242',names=fileNames(version);
 const payload=JSON.stringify({format:1,version,revision:'a'.repeat(40),channel:'stable',
  win32:file(names.win32),linux:file(names.linux),inventory:file(inventoryName),...changes});
 return {format:1,payload,signature:sign(null,Buffer.from(payload),privateKey).toString('base64')};
}
test('signed installer feed requires the right version, channel, installer name and architecture',()=>{
 const offer=(c,os='win32',arch='x64',v='1.2.2')=>stableOffer(c,publicKey,os,arch,v);
 assert.equal(offer(catalog()).inventory.name,inventoryName);
 assert.equal(offer(catalog(),'linux').installer.name,'Cloustra-1.2.242-linux-amd64.deb');
 for(const v of ['1.2.242','1.3.0'])assert.equal(offer(catalog(),'win32','x64',v),null);
 for(const bad of [catalog({channel:'development'}),catalog({win32:file('../other.exe')}),catalog({inventory:null}),
  {...catalog(),payload:catalog().payload.replace('1.2.242','1.2.243')}])assert.throws(()=>offer(bad));
 assert.throws(()=>offer(catalog(),'linux','arm64'));
});
async function fixture(t,{os='win32',decline=false,corrupt=false,redirect='https://release-assets.githubusercontent.com/file',owned=true}={}){
 const root=await mkdtemp(join(tmpdir(),'stable-update-check-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const host={root,channel:'stable',homeURL:'http://127.0.0.1:4317/'};
 const origin='https://hub.example',buildId='stable-test';
 await writeFile(join(root,'installation.json'),JSON.stringify({channel:'stable',buildId}));
 await writeFile(join(root,os==='win32'?'cloustra-windows-update-public.pem':'cloustra-stable-public.pem'),publicKey.export({format:'pem',type:'spki'}));
 const requests=[],installs=[],messages=[],window={isDestroyed:()=>false,setProgressBar:()=>{},isFocused:()=>true};
 const controller=stableInstaller({app:{getVersion:()=>'1.2.2'},resources:root,host,platform:os,arch:'x64',
  dialog:{showMessageBox:async(_window,options)=>{messages.push(options);return{response:decline?1:0};}},getBrowser:()=>({language:'en'}),
  request:async(url,options)=>{
   requests.push({url,options});
   if(url.endsWith('/status'))return Response.json({owned,projectRoot:root,quarantined:false,version:'1.2.2',channel:'stable',buildId});
   if(url.endsWith('/config'))return Response.json({origin,channel:'stable',feedUrl:origin+'/api/hub/updates/stable/appcast.xml',token:'test',expiresAt:Date.now()+30000});
   if(url.endsWith(catalogName))return Response.json(catalog());
   if(url.startsWith(origin+'/'))return Response.redirect(redirect,302);
   return new Response(corrupt?Buffer.alloc(bytes.length):bytes);
  },
  install:async({installer,manifestPath})=>{
   assert.deepEqual(await readFile(installer),bytes);
   if(os==='win32')assert.deepEqual(await readFile(manifestPath),bytes);
   installs.push(installer);
  }});
 t.after(()=>controller.close());
 return {messages,requests,installs,ok:await controller.check(window)};
}
for(const os of ['win32','linux'])test(os+' downloads only after confirmation and never forwards credentials to the release host',async t=>{
 const skip=await fixture(t,{os,decline:true});
 assert.equal(skip.requests.length,3);assert.equal(skip.installs.length,0);
 const result=await fixture(t,{os});
 assert.equal(result.ok,true);assert.equal(result.installs.length,1);
 assert.equal(result.requests.filter(r=>r.url.includes('githubusercontent.com')).length,os==='win32'?2:1);
 for(const {url,options} of result.requests)assert.equal(options.headers?.Authorization,url.startsWith('https://hub.example/')?'Bearer test':undefined);
 await assert.rejects(readFile(result.installs[0]),{code:'ENOENT'});
});
test('rejects an unowned server, a bad redirect and a corrupt package before installation',async t=>{
 for(const scenario of [{owned:false},{redirect:'https://elsewhere.example/target'},{corrupt:true}]){
  const result=await fixture(t,scenario);
  assert.equal(result.ok,false);assert.equal(result.installs.length,0);assert.equal(result.messages.at(-1).type,'error');
  assert.ok(!result.requests.some(r=>r.url.startsWith('https://elsewhere.example')));
 }
});
