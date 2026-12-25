import {it,expect,afterEach,vi} from 'vitest';
import {cpSync,existsSync,mkdtempSync,mkdirSync,readFileSync,symlinkSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
// @ts-ignore Build and installation CLI.
import {findDevelopmentApp} from '../scripts/open-development-app.mjs';
// @ts-ignore Build and installation CLI.
import {installLinuxDesktop,linuxDesktopEntry} from '../scripts/install-linux-desktop.mjs';
const roots:string[]=[];
afterEach(()=>{
 vi.unstubAllEnvs();
 roots.splice(0).forEach(root=>rmSync(root,{recursive:true,force:true}));
});
it('opens only an executable unified Linux build bound to the current checkout',()=>{
 const root=mkdtempSync(join(tmpdir(),'云舱 linux launch '));roots.push(root);
 const directory=join(root,'.local/desktop-build/云舱 Cloustra·开发版-linux-x64');
 mkdirSync(join(directory,'resources'),{recursive:true});
 const find=()=>findDevelopmentApp(root,{platform:'linux',arch:'x64'});
 expect(find).toThrow(/app:development/);
 writeFileSync(join(directory,'cloustra-development'),'#!/bin/sh\nexit 0\n',{mode:0o700});
 expect(find).toThrow(/app:development/);
 const config=join(directory,'resources/cloustra-host.json');
 writeFileSync(config,JSON.stringify({root:'/another/checkout'}));expect(find).toThrow(/其他源码/);
 writeFileSync(config,JSON.stringify({root}));expect(find().executable).toBe(join(directory,'cloustra-development'));
});
it('quotes desktop launch paths containing spaces, percent signs and shell characters',()=>{
 const entry=linuxDesktopEntry('/home/云舱 $`"%/cloustra','/home/icons/octopus.png');
 expect(entry).toContain('Exec="/home/云舱 \\$\\`\\"%%/cloustra" %U');
 expect(entry).toContain('x-scheme-handler/macbutler-dev');
 expect(()=>linuxDesktopEntry('/tmp/a\nExec=bad','/tmp/icon')).toThrow(/single-line/);
});

it.skipIf(process.platform!=='linux').each(['custom','unset','relative'])('installs both menu entries with %s XDG_DATA_HOME',async mode=>{
 const root=mkdtempSync(join(tmpdir(),'云舱 menu '));roots.push(root);
 const home=join(root,'home'),custom=join(root,'desktop data');
 const app=join(root,'.local/desktop-build',`云舱 Cloustra·开发版-linux-${process.arch}`);
 mkdirSync(join(app,'resources'),{recursive:true});
 writeFileSync(join(app,'resources/cloustra-host.json'),JSON.stringify({root}));
 writeFileSync(join(app,'cloustra-development'),'#!/bin/sh\nexit 0\n',{mode:0o700});
 vi.stubEnv('XDG_DATA_HOME',mode==='custom'?custom:mode==='relative'?'relative':undefined);
 const {launcher}=await installLinuxDesktop(root,{home});
 const menu=join(mode==='custom'?custom:join(home,'.local/share'),'applications');
 expect(launcher).toBe(join(home,'.local/bin/cloustra'));
 expect(readFileSync(join(menu,'cloustra-development.desktop'),'utf8')).toContain(launcher);
 const shared=join(menu,'cloustra-codex.desktop');
 expect(readFileSync(shared,'utf8')).toContain('--shared-codex');
 expect(readFileSync(shared,'utf8')).not.toContain('MimeType=');
 if(mode==='custom')expect(existsSync(join(home,'.local/share/applications'))).toBe(false);
 const installed=readFileSync(launcher,'utf8');
 writeFileSync(shared,'independent desktop entry');
 await expect(installLinuxDesktop(root,{home})).rejects.toThrow(/未覆盖/);
 expect(readFileSync(shared,'utf8')).toBe('independent desktop entry');
 expect(readFileSync(launcher,'utf8')).toBe(installed);
});

const userManager=process.platform==='linux'&&existsSync(join(process.env.XDG_RUNTIME_DIR||`/run/user/${process.getuid?.()}`,'systemd/private'));
it.skipIf(!userManager)('keeps the installed desktop and its helpers responsive after the installer service exits',async()=>{
 vi.stubEnv('XDG_DATA_HOME',undefined);
 const root=mkdtempSync(join(tmpdir(),'云舱 launch $ % '));roots.push(root);
 const source=fileURLToPath(new URL('../',import.meta.url));
 const scripts=join(root,'scripts');
 mkdirSync(scripts);
 for(const name of ['install-linux-desktop.mjs','open-development-app.mjs','linux-desktop-sandbox.mjs']){
  cpSync(join(source,'scripts',name),join(scripts,name));
 }
 symlinkSync(join(source,'native'),join(root,'native'));
 const app=join(root,'.local/desktop-build',`云舱 Cloustra·开发版-linux-${process.arch}`);
 mkdirSync(join(app,'resources'),{recursive:true});
 writeFileSync(join(app,'resources/cloustra-host.json'),JSON.stringify({root}));
 const executable=join(app,'cloustra-development'),ready=join(root,'ready.json');
 writeFileSync(executable,`#!${process.execPath}
const {spawn}=require('node:child_process'),fs=require('node:fs');
const helper=spawn('/bin/sleep',['60'],{stdio:'ignore'});
const server=require('node:http').createServer((q,s)=>s.end(helper.exitCode===null?'ready':'helper exited'));
server.listen(0,'127.0.0.1',()=>fs.writeFileSync(process.argv[2],JSON.stringify({pid:process.pid,helper:helper.pid,port:server.address().port})));
process.on('SIGTERM',()=>{helper.kill();server.close();});
`,{mode:0o700});
 const {launcher}=await installLinuxDesktop(root,{home:root});
 const installer='"$1" "$2" </dev/null >"$3" 2>&1 & for i in $(seq 1 100); do [ ! -s "$2" ] || exit 0; sleep .05; done; cat "$3" >&2; exit 1';
 try{
  await promisify(execFile)('/usr/bin/systemd-run',['--user','--quiet','--wait','--collect','--','/bin/sh','-ec',installer,'installer',launcher,ready,join(root,'launch.log')]);
  const {port,pid,helper}=JSON.parse(readFileSync(ready,'utf8'));
  expect(await (await fetch(`http://127.0.0.1:${port}/`,{signal:AbortSignal.timeout(2000)})).text()).toBe('ready');
  const group=readFileSync(`/proc/${pid}/cgroup`,'utf8');
  expect(group).toMatch(/cloustra-desktop-[\da-f-]+\.scope/);
  expect(readFileSync(`/proc/${helper}/cgroup`,'utf8')).toBe(group);
 }finally{
  if(existsSync(ready)){
   const {pid}=JSON.parse(readFileSync(ready,'utf8'));
   try{process.kill(pid,'SIGTERM');}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
  }
 }
},15000);
