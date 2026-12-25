import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {desktopInstallation} from '../installation.mjs';

test('only an explicit Linux local installation may run without update trust configured',t=>{
 const resources=mkdtempSync(join(tmpdir(),'cloustra-installation-'));t.after(()=>rmSync(resources,{recursive:true,force:true}));
 assert.throws(()=>desktopInstallation(resources,{platform:'linux'}),/验签配置缺失/);
 const manifest=join(resources,'cloustra-installation.json');
 writeFileSync(manifest,JSON.stringify({format:1,mode:'local-development',updates:false}));
 assert.deepEqual(desktopInstallation(resources,{platform:'linux'}),{localInstall:true,updatesEnabled:false});
 assert.throws(()=>desktopInstallation(resources,{platform:'darwin'}),/标记无效/);
 writeFileSync(join(resources,'cloustra-update-public.pem'),'fixture public key');
 assert.equal(desktopInstallation(resources,{platform:'linux'}).updatesEnabled,false);
 writeFileSync(manifest,JSON.stringify({format:1,mode:'local-development',updates:true}));
 assert.throws(()=>desktopInstallation(resources,{platform:'linux'}),/标记无效/);
 rmSync(manifest);
 assert.deepEqual(desktopInstallation(resources,{platform:'darwin'}),{localInstall:false,updatesEnabled:true});
});
