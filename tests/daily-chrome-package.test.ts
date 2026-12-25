import {it,expect,afterEach} from 'vitest';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
// @ts-ignore Node packaging module is tested as an actual module.
import {assertDailyChromeArtifacts} from '../scripts/build-portable.mjs';
const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
it('refuses an app missing its Chrome extension or native bridge entry',()=>{const root=mkdtempSync(join(tmpdir(),'daily-chrome-package-'));roots.push(root);const files=['dist/chrome-extension/background.js','dist/chrome-extension/popup.js','dist/chrome-extension/popup.html','dist/chrome-extension/manifest.json','dist/chrome-extension/build.json','dist/server/server/browser/daily-chrome/native-host.js','dist/server/server/browser/daily-chrome/native-host-entry.js','scripts/install-chrome-bridge.mjs','scripts/chrome-bridge-setup.mjs'];for(const file of files){mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),'fixture');}expect(()=>assertDailyChromeArtifacts(root)).not.toThrow();for(const file of files){rmSync(join(root,file));expect(()=>assertDailyChromeArtifacts(root),file).toThrow(/Missing daily Chrome/);writeFileSync(join(root,file),'fixture');}});
