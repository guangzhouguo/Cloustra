import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {EventEmitter} from 'node:events';
import {join} from 'node:path';
import {macFileAccess} from '../mac-file-access.mjs';

async function fixture(t){
 const profile=await mkdtemp(join(tmpdir(),'cloustra-first-start-'));
 t.after(()=>rm(profile,{recursive:true,force:true}));
 const dialogs=[],urls=[],messages=[];
 const window=Object.assign(new EventEmitter(),{isDestroyed:()=>false,isVisible:()=>true,isFocused:()=>true});
 const options={profile,platform:'darwin',packaged:true,appPath:'/Applications/云舱 Cloustra·开发版.app',
  systemVersion:'26.1',language:'zh-CN',interactive:true,
  showDialog:async(parent,config)=>{assert.equal(parent,window);dialogs.push(config);return {response:0};},
  openExternal:async url=>{urls.push(url);},showMessage:message=>messages.push(message)};
 return {window,options,dialogs,urls,messages};
}
const modern='x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles';

test('a fresh foreground launch offers one sheet, never again after settings, a restart or an update',async t=>{
 const {options,window,dialogs,urls}=await fixture(t);
 const first=macFileAccess(options);
 assert.equal(first.offer,true);
 await Promise.all([first.present(window),first.present(window)]);
 assert.equal(dialogs.length,1);
 assert.match(dialogs[0].detail,/邮件.*信息/);
 assert.match(dialogs[0].detail,/云舱 Cloustra·开发版/);
 assert.equal(dialogs[0].buttons[dialogs[0].cancelId],'跳过');
 assert.deepEqual(urls,[modern]);
 const updated=macFileAccess({...options,appPath:'/Applications/Cloustra.app'});
 assert.equal(updated.offer,false);
 await updated.present(window);
 assert.equal(dialogs.length,1);
 assert.equal(await updated.open('en'),true);
 assert.deepEqual(urls,[modern,modern]);
});
test('English Skip or Escape never opens settings and is permanent',async t=>{
 const {options,window,urls}=await fixture(t);
 let count=0;
 options.language='en';
 options.showDialog=async(_,config)=>{
  count++;assert.match(config.message,/Full Disk Access/);assert.match(config.detail,/Mail and Messages/);
  assert.equal(config.buttons[config.cancelId],'Skip');return {response:config.cancelId};
 };
 await macFileAccess(options).present(window);
 await macFileAccess(options).present(window);
 assert.equal(count,1);assert.deepEqual(urls,[]);
});
test('an existing profile gets only the explicit menu, with a manual path if the system URL fails',async t=>{
 const {options,window,dialogs,urls,messages}=await fixture(t);
 await writeFile(join(options.profile,'login-client.json'),'existing');
 const existing=macFileAccess({...options,systemVersion:'12.7',openExternal:async url=>{urls.push(url);throw Error('unavailable');}});
 assert.equal(existing.offer,false);
 await existing.present(window);
 assert.equal(await existing.open('en'),false);
 assert.equal(dialogs.length,0);
 assert.deepEqual(urls,['x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles']);
 assert.match(messages[0],/System Settings.*Full Disk Access/);
});
test('source builds, temporary apps, background launches and other platforms do not interrupt the user',async t=>{
 const {options,window,dialogs,urls}=await fixture(t);
 for(const change of [{platform:'linux'},{platform:'win32'},{packaged:false},{appPath:'/tmp/update/next.app'},
  {appPath:'/Volumes/Cloustra/Cloustra.app'},{appPath:'/private/tmp/AppTranslocation/abc/d/Cloustra.app'}])
  assert.equal(macFileAccess({...options,...change}),undefined);
 const background=macFileAccess({...options,interactive:false});
 assert.equal(background.offer,false);
 await background.present(window);
 const first=macFileAccess(options);
 assert.equal(first.offer,true);
 window.isFocused=()=>false;
 await first.present(window);
 assert.deepEqual([dialogs,urls],[[],[]]);
});
test('losing focus during startup defers the single sheet until the same window is active',async t=>{
 const {options,window,dialogs}=await fixture(t);
 window.isFocused=()=>false;
 const first=macFileAccess(options);
 await first.present(window);
 await first.present(window);
 assert.equal(dialogs.length,0);
 assert.equal(window.listenerCount('focus'),1);
 window.isFocused=()=>true;
 window.emit('focus');window.emit('focus');
 assert.equal(dialogs.length,1);
 assert.equal(window.listenerCount('focus'),0);
 assert.equal(macFileAccess(options).offer,false);
});
test('quitting before first focus retains the offer, manual settings consumes it',async t=>{
 const {options,window,dialogs,urls}=await fixture(t);
 window.isFocused=()=>false;
 await macFileAccess(options).present(window);
 await writeFile(join(options.profile,'login-client.json'),'initialized');
 window.emit('closed');
 const next=macFileAccess(options);
 assert.equal(next.offer,true);
 await next.open('en');
 window.isFocused=()=>true;
 await next.present(window);
 assert.equal(macFileAccess(options).offer,false);
 assert.equal(dialogs.length,0);
 assert.deepEqual(urls,[modern]);
});
