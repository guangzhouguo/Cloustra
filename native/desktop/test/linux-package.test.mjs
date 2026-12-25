import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {generateKeyPairSync} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {linuxPackageSettings,writeLinuxPackageMetadata} from '../../../scripts/package-linux.mjs';
import {readInstallation,runtimeEnvironment} from '../../../scripts/release-lib.mjs';
import {createHost,resolveHostRuntime} from '../host.mjs';

const release={application:'mac-butler',format:1,apiVersion:1,builtAt:new Date().toISOString(),revision:'a'.repeat(40),channel:'stable',version:'2.4.9',tag:'v2.4.9',buildId:'stable-linux-fixture'};
const {publicKey,privateKey}=generateKeyPairSync('ed25519');
const options={arch:'x64',origin:'https://account.example',publicKey:publicKey.export({type:'spki',format:'pem'})};
const settings=overrides=>linuxPackageSettings({release,...options,...overrides});
function fixture(t){
 const tree=mkdtempSync(join(tmpdir(),'Cloustra Linux '));
 t.after(()=>rmSync(tree,{recursive:true,force:true}));
 writeLinuxPackageMetadata(tree,release,options);
 return tree;
}
test('Linux updates require a stable identity, HTTPS and only the expected public key',()=>{
 assert.equal(settings().name,'Cloustra-2.4.9-linux-amd64.deb');
 assert.equal(settings({arch:'arm64'}).name,'Cloustra-2.4.9-linux-arm64.deb');
 for(const patch of [{channel:'development'},{version:'1.2.3\nPackage: bogus'},{tag:'v2.4.8'},{buildId:'development-linux'}]){
  assert.throws(()=>settings({release:{...release,...patch}}));
 }
 for(const origin of ['http://account.example','https://example.com/profile','https://user@example.com'])assert.throws(()=>settings({origin}));
 const pem=privateKey.export({type:'pkcs8',format:'pem'});
 for(const key of [pem,options.publicKey+pem,generateKeyPairSync('x25519').publicKey.export({type:'spki',format:'pem'})]){
  assert.throws(()=>settings({publicKey:key}));
 }
 assert.throws(()=>settings({arch:'ia32'}));
});
test('Debian menu, launcher and update receipt use the same stable installation',t=>{
 const tree=fixture(t);
 const read=file=>readFileSync(join(tree,file),'utf8');
 const entry=read('usr/share/applications/cloustra.desktop');
 assert.match(entry,/^Name=Cloustra$/m);assert.match(entry,/^Name\[zh_CN\]=云舱$/m);
 assert.match(entry,/^Exec=\/usr\/bin\/cloustra$/m);
 assert.doesNotMatch(entry,/Development|Stable|稳定版|开发版/);
 assert.match(read('DEBIAN/control'),/^Architecture: amd64$/m);
 assert.match(read('DEBIAN/control'),/^Version: 2\.4\.9$/m);
 assert.equal(read('opt/cloustra/resources/cloustra-stable-public.pem'),options.publicKey);
 const host=JSON.parse(read('opt/cloustra/resources/cloustra-host.json'));
 assert.equal(host.root,'/opt/cloustra/resources/host');assert.equal(host.node,'/opt/cloustra/resources/host/runtime/bin/node');
 const root=join(tree,host.root);
 assert.equal(readInstallation(root,release).channel,'stable');
 assert.throws(()=>readInstallation(root,{...release,buildId:'stable-other'}));
 const env=runtimeEnvironment(root,release,{HOME:tree},{platform:'linux'});
 assert.equal(env.MAC_BUTLER_DATA_DIR,join(tree,'.local/share/mac-butler'));
 assert.ok(!existsSync(join(tree,'opt/cloustra/resources/cloustra-update-public.pem')));
 if(process.platform!=='win32')for(const file of ['usr/bin/cloustra','opt/cloustra/resources/butler-browser'])execFileSync('/bin/sh',['-n',join(tree,file)]);
});
test('Linux stable service starts only from the matching installation',{skip:process.platform!=='linux'},async t=>{
 const root=join(fixture(t),settings().host.root);
 mkdirSync(join(root,'dist/server'),{recursive:true});mkdirSync(join(root,'scripts'));
 writeFileSync(join(root,'dist/server/release-info.json'),JSON.stringify(release));
 writeFileSync(join(root,'scripts/release-lib.mjs'),'export * from '+JSON.stringify(new URL('../../../scripts/release-lib.mjs',import.meta.url).href));
 writeFileSync(join(root,'scripts/service-start.mjs'),"if (process.env.BUTLER_NATIVE_CHANNEL!=='stable')process.exit(2)");
 const config={root,node:process.execPath,channel:'stable'};
 const host=createHost(await resolveHostRuntime(config),{environment:{MAC_BUTLER_CODEX_SOCKET:join(root,'test.sock')}});
 await host.start();
 rmSync(join(root,'installation.json'));
 await assert.rejects(resolveHostRuntime(config),/安装标记/);
});
