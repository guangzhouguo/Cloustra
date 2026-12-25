import {afterEach,expect,it} from 'vitest';
import {generateKeyPairSync} from 'node:crypto';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
// @ts-ignore Shared Node tooling.
import {readPackageProduct,packageProductOptions,writePackageProduct} from '../scripts/product-package-lib.mjs';
// @ts-ignore Shared Node tooling.
import {createProductRelease,inventoryDigest} from '../scripts/product-release-lib.mjs';
// @ts-ignore Shared Node tooling.
import {sealDirectory} from '../scripts/release-lib.mjs';
const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
const release={format:1,application:'mac-butler',version:'0.1.0',buildId:'development-package-fixture',builtAt:'2026-10-16T00:00:00.000Z',revision:'a'.repeat(40),apiVersion:1,channel:'development',tag:null};
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'product-package-'));roots.push(root);
 for(const part of ['client','server']){mkdirSync(join(root,'dist',part),{recursive:true});writeFileSync(join(root,'dist',part,'release-info.json'),JSON.stringify(release));}
 writeFileSync(join(root,'dist/client/index.html'),'<p>approved</p>');sealDirectory(join(root,'dist/client'));sealDirectory(join(root,'dist/server'));
 const pair=generateKeyPairSync('ed25519'),publicKey=pair.publicKey.export({type:'spki',format:'pem'}).toString(),privateKey=pair.privateKey.export({type:'pkcs8',format:'pem'}).toString();
 const sign=(change={})=>createProductRelease({release,origin:'https://cloud.example.test',clientInventorySha256:inventoryDigest(join(root,'dist/client')),requiredCapabilities:[],...change},privateKey);
 const put=(envelope=sign(),pem=publicKey)=>{writeFileSync(join(root,'product-release.json'),JSON.stringify(envelope));writeFileSync(join(root,'product-trust.pem'),pem);};
 return {root,publicKey,privateKey,sign,put};
}
it('requires paired, nonempty single flags for an existing signed build',()=>{
 expect(packageProductOptions([])).toBeNull();
 for(const args of [['--product-release','a'],['--trust-key','b'],['--product-release','a','--trust-key'],['--product-release','a','--trust-key','b'],['--skip-build','--product-release','a','--trust-key','b','--trust-key','c']])expect(()=>packageProductOptions(args)).toThrow();
 expect(packageProductOptions(['--skip-build','--product-release','a','--trust-key','b'])).toEqual({descriptor:'a',key:'b'});
});
it('preserves manual packages and binds optional product files to both installed builds',()=>{
 const f=fixture();expect(readPackageProduct(f.root)).toBeNull();f.put();
 expect(readPackageProduct(f.root).product.release).toEqual(release);
 for(const mismatch of [{buildId:'development-other'},{channel:'stable',tag:'v0.1.0'},{version:'0.2.0'}]){f.put(f.sign({release:{...release,...mismatch}}));expect(()=>readPackageProduct(f.root)).toThrow();}
 f.put();writeFileSync(join(f.root,'dist/server/release-info.json'),JSON.stringify({...release,buildId:'development-other'}));expect(()=>readPackageProduct(f.root)).toThrow();
});
it('rejects partial, symlink, private-key, unsupported capability and changed inventory inputs',()=>{
 const f=fixture();f.put();rmSync(join(f.root,'product-trust.pem'));expect(()=>readPackageProduct(f.root)).toThrow();
 f.put();rmSync(join(f.root,'product-release.json'));expect(()=>readPackageProduct(f.root)).toThrow();
 f.put(f.sign(),f.privateKey);expect(()=>readPackageProduct(f.root)).toThrow();
 f.put(f.sign({requiredCapabilities:['future.enrollment']}));expect(()=>readPackageProduct(f.root)).toThrow();
 f.put();rmSync(join(f.root,'product-trust.pem'));symlinkSync('missing',join(f.root,'product-trust.pem'));expect(()=>readPackageProduct(f.root)).toThrow();rmSync(join(f.root,'product-trust.pem'));
 f.put();writeFileSync(join(f.root,'dist/client/index.html'),'<p>changed</p>');expect(()=>readPackageProduct(f.root)).toThrow();sealDirectory(join(f.root,'dist/client'));expect(()=>readPackageProduct(f.root)).toThrow();
});
it('copies only verified descriptor and public key and revalidates staged bytes',()=>{
 const f=fixture();f.put();writeFileSync(join(f.root,'private-signing.pem'),f.privateKey);
 const destination=join(f.root,'staged');mkdirSync(destination);cpSync(join(f.root,'dist'),join(destination,'dist'),{recursive:true});
 const config=readPackageProduct(f.root);writePackageProduct(destination,config);
 expect(readPackageProduct(destination).product.origin).toBe('https://cloud.example.test');expect(existsSync(join(destination,'private-signing.pem'))).toBe(false);
 expect(readFileSync(join(destination,'product-trust.pem'),'utf8')).not.toContain('PRIVATE KEY');
 const changed=join(f.root,'changed');mkdirSync(changed);cpSync(join(f.root,'dist'),join(changed,'dist'),{recursive:true});writeFileSync(join(changed,'dist/client/index.html'),'bad');expect(()=>writePackageProduct(changed,config)).toThrow();
});
it('validates product binding before creating data or invoking any installed helper',()=>{
 const f=fixture();f.put();mkdirSync(join(f.root,'scripts'));mkdirSync(join(f.root,'runtime/bin'),{recursive:true});
 for(const name of ['portable.sh','portable-environment.mjs','release-lib.mjs','codex-connection-paths.mjs','product-release-lib.mjs','product-package-lib.mjs'])cpSync(resolve('scripts',name),join(f.root,'scripts',name));
 symlinkSync(resolve('node_modules'),join(f.root,'node_modules'));symlinkSync(process.execPath,join(f.root,'runtime/bin/node'));
 writeFileSync(join(f.root,'installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:release.channel,buildId:release.buildId}));
 writeFileSync(join(f.root,'scripts/lifecycle.mjs'),`import {writeFileSync} from 'node:fs';writeFileSync(process.env.MAC_BUTLER_DATA_DIR+'/proof','called')`);
 const outside=mkdtempSync(join(tmpdir(),'product-package-state-'));roots.push(outside);const data=join(outside,'data'),run=()=>spawnSync('/bin/sh',[join(f.root,'scripts/portable.sh'),'stop'],{encoding:'utf8',env:{...process.env,BUTLER_DEV_DATA_DIR:data}});
 f.put(f.sign({release:{...release,buildId:'development-other'}}));expect(run().status).not.toBe(0);expect(existsSync(data)).toBe(false);
 f.put();const result=run();expect(result.status,result.stderr).toBe(0);expect(readFileSync(join(data,'proof'),'utf8')).toBe('called');
});
