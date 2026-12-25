import {spawn,type ChildProcess} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {it,expect} from 'vitest';
// @ts-ignore Build helper is shared with the native package builder.
import {buildWindowsOwnedProcess} from '../scripts/build-windows-owned-process.mjs';

const alive=(pid:number)=>{try{process.kill(pid,0);return true;}catch{return false;}};
async function until(check:()=>boolean){for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,50));}throw Error('Process lifecycle timeout');}
it.skipIf(process.platform!=='win32')('preserves stdio and arguments and cleans the owned descendant tree when its parent exits',async()=>{
 const root=mkdtempSync(join(tmpdir(),'cloustra-owned-')),children:ChildProcess[]=[];
 let owned:number[]=[];
 try{
  buildWindowsOwnedProcess(resolve('.'),root);
  const executable=join(root,'native/CloustraOwnedProcess.exe'),childScript=join(root,'child with spaces.mjs'),parentScript=join(root,'parent.mjs');
  writeFileSync(childScript,`import {spawn} from 'node:child_process';
const sub=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
process.stdin.once('data',data=>process.stdout.write(JSON.stringify({pids:[process.pid,sub.pid],input:String(data),args:process.argv.slice(2)})+'\\n'));setInterval(()=>{},1000);`);
  writeFileSync(parentScript,`import {spawn} from 'node:child_process';
const child=spawn(${JSON.stringify(executable)},[String(process.pid),${JSON.stringify(root)},process.execPath,${JSON.stringify(childScript)},'space quote " trailing\\\\'],{windowsHide:true,stdio:['pipe','pipe','inherit']});
child.stdout.pipe(process.stdout);child.stdin.write('rpc-input');process.stdin.once('data',()=>process.exit(0));setInterval(()=>{},1000);`);
  const unrelated=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});children.push(unrelated);
  const parent=spawn(process.execPath,[parentScript],{windowsHide:true,stdio:['pipe','pipe','pipe']});children.push(parent);
  let output='',error='';parent.stdout!.on('data',d=>output+=d);parent.stderr!.on('data',d=>error+=d);
  await until(()=>output.includes('\n')||parent.exitCode!==null);
  expect(error).toBe('');expect(parent.exitCode).toBeNull();
  const message=JSON.parse(output.trim());owned=message.pids;
  expect(message.input).toBe('rpc-input');expect(message.args).toEqual(['space quote " trailing\\']);expect(owned.every(alive)).toBe(true);
  const exited=once(parent,'exit');parent.stdin!.write('exit');await exited;
  await until(()=>owned.every(pid=>!alive(pid)));expect(alive(unrelated.pid!)).toBe(true);
 }finally{
  for(const child of children)if(child.exitCode===null)child.kill();
  // These PIDs were emitted by this isolated fixture, never discovered by name.
  for(const pid of owned)if(alive(pid))process.kill(pid);
  rmSync(root,{recursive:true,force:true});
 }
},15000);
