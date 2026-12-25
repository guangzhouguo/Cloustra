import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {mkdtemp,rm,mkdir,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes,randomInt} from 'node:crypto';
import {desktopEnvironment} from '../updates/layout.mjs';

import {screenshotDisplayOptions} from './screenshot-test-display.mjs';
test('a global shortcut captures the current screen with the foreground external app or Cloustra visible on an isolated desktop',screenshotDisplayOptions(),async()=>{
 const directory=await mkdtemp(join(tmpdir(),'cloustra-system-capture-')),auth=join(directory,'Xauthority'),env=desktopEnvironment(),require=createRequire(import.meta.url);
 let display,server,child,timer;
 try{
  for(let attempt=0;attempt<30;attempt++){const number=randomInt(100,2000);try{await access('/tmp/.X11-unix/X'+number);}catch{display=':'+number;break;}}
  assert.ok(display);execFileSync('xauth',['-f',auth,'add',display,'MIT-MAGIC-COOKIE-1',randomBytes(16).toString('hex')],{stdio:'ignore'});
  server=spawn('Xephyr',[display,'-screen','1280x800','-nolisten','tcp','-no-host-grab','-auth',auth],{env,stdio:['ignore','pipe','pipe']});
  let serverErrors='';server.stderr.on('data',value=>serverErrors=(serverErrors+value).slice(-3000));
  for(let attempt=0;attempt<100;attempt++){try{await access('/tmp/.X11-unix/X'+display.slice(1));break;}catch{await new Promise(resolve=>setTimeout(resolve,30));}}
  await access('/tmp/.X11-unix/X'+display.slice(1));const profile=join(directory,'profile');await mkdir(profile);
  const isolated={...env,DISPLAY:display,XAUTHORITY:auth,XDG_SESSION_TYPE:'x11',CLOUSTRA_TEST_ISOLATED_DISPLAY:display,CLOUSTRA_TEST_PARENT_DISPLAY:process.env.DISPLAY};
  for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','NODE_TEST_CONTEXT','WAYLAND_DISPLAY'])delete isolated[key];
  child=spawn(require('../node_modules/electron'),[fileURLToPath(new URL('./system-screenshot-driver.mjs',import.meta.url)),profile],{env:isolated,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',value=>stdout+=value);child.stderr.on('data',value=>stderr=(stderr+value).slice(-6000));timer=setTimeout(()=>child.kill(),45000);
  const [code]=await once(child,'exit');assert.equal(code,0,stderr+'\n'+stdout+'\n'+serverErrors);assert.ok(stdout.includes('"systemScreenshotChecksPassed":true'),stdout);
 }finally{
  clearTimeout(timer);
  for(const process of [child,server])if(process?.exitCode===null&&process.signalCode===null){const exited=once(process,'exit');process.kill();await exited;}
  await rm(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 }
});
