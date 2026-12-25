import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,mkdir,open,rename,unlink,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {promisify} from 'node:util';

type Options = {home?:string; platform?:string; dataDir?:string; launchctl?:(args:string[])=>Promise<string>};
const execute=promisify(execFile);
const cliKey='CODEX_CLI_PATH';
const launcherSuffix='/codex-launch/codex';
const agentName='com.macbutler.codex-connection.plist';

async function nativeLaunchctl(args:string[]) {
  try {
    const {stdout}=await execute('/bin/launchctl',args,{timeout:2500,maxBuffer:8192});
    return stdout.replace(/\n$/,'');
  } catch(error) {
    const code=(error as {code?:number}).code;
    if(args[0]==='getenv'&&code===1)return '';
    if(args[0]==='bootout'&&(code===3||code===113))return ''; // already unloaded
    // A plist that was never loaded can also return EIO. Only accept it if
    // launchd independently confirms that the exact service is absent.
    if(args[0]==='bootout'&&code===5){
      try {await execute('/bin/launchctl',['print',args[1]+'/com.macbutler.codex-connection'],{timeout:2500,maxBuffer:8192});}
      catch(probe){if([3,113].includes((probe as {code:number}).code))return '';}
    }
    throw error;
  }
}

function check(valid:unknown):asserts valid {
  if(!valid)throw Error('无法核实旧版云舱启动项。');
}

function inside(home:string,path:string) {
  return isAbsolute(home)&&path.startsWith(home+'/')&&resolve(path)===path&&!/[\0\r\n]/.test(path);
}

// Verify each component below the account root, including checkout-specific directories.
// A missing candidate is ordinary. A symlink, hard link or non-private file is ambiguous.
async function readOwned(home:string,path:string,limit=65536) {
  check(inside(home,path));
  const uid=process.getuid!();
  try {
    let directory=home,privateAncestor=false,exposed=false;
    for(const part of ['',...dirname(path).slice(home.length+1).split('/')]){
      directory=join(directory,part);
      const info=await lstat(directory);
      check(info.isDirectory()&&info.uid===uid);
      // An account-private parent prevents other users from reaching a 0775
      // descendant. Never trust a publicly writable or exposed group-writable path.
      if(info.mode&0o002||(!privateAncestor&&info.mode&0o020))exposed=true;
      if(!(info.mode&0o077))privateAncestor=true;
    }
    if(exposed){
      await lstat(path); // Missing remains absent, even under a shared directory.
      throw Error('旧启动项所在目录可被其他用户写入。');
    }
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const info=await file.stat();
      check(info.isFile()&&info.uid===uid&&info.nlink===1&&!(info.mode&0o077)&&info.size<=limit);
      const data=await file.readFile('utf8');
      check(Buffer.byteLength(data)===info.size&&!data.includes('\uFFFD'));
      return data;
    } finally {await file.close();}
  } catch(error) {
    if((error as NodeJS.ErrnoException).code==='ENOENT')return null;
    throw error;
  }
}

// All historical installers wrote this exact one-shot XML. Never unload a job
// just because it uses the same label, or evaluate values as shell arguments.
function agentPath(xml:string) {
  const prefix=`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>com.macbutler.codex-connection</string><key>ProgramArguments</key><array><string>/bin/launchctl</string><string>setenv</string><string>CODEX_CLI_PATH</string><string>`;
  const suffix='</string></array><key>RunAtLoad</key><true/></dict></plist>\n';
  check(xml.startsWith(prefix)&&xml.endsWith(suffix));
  const encoded=xml.slice(prefix.length,-suffix.length);
  check(!/[<>"]|&(?!(?:quot|lt|gt|amp);)/.test(encoded));
  return encoded.replaceAll('&quot;','"').replaceAll('&lt;','<').replaceAll('&gt;','>').replaceAll('&amp;','&');
}

// Pin the original shell templates, including whitespace and repeated arguments,
// without shipping the executable relay code. Each distinct shell-quoted absolute
// path becomes <0>, <1>, ... in order of appearance. Values index CLI, directory,
// and relay script respectively. Both generations used mode "desktop-relay".
const templates=new Map<string,[number,number,number]>([
  ['197f4d3a118e83a550d5f0ad06d363843439774005ece02ef509c1bd8a82c836',[0,3,2]], // sidecar
  ['79606872ea8f642dbfa2a0cbd2469e63290b9bab5815659a8ea1601895fe436a',[3,2,1]], // checkout sidecar
  ['ef27f03c64e86cbae23f9081f872ecf21373b1ff06454f0bf230a4dc1ab752d3',[2,3,1]], // shared relay
  ['1976e6d8d65fc324499083116836ef90518581ab6dff78d5701fb6483f7cd60e',[3,4,1]], // checkout relay
  ['702c250a8ac4b21cbeeccb4a7eeb97236d71d7c8ce0ed8d2dfd868616454b50e',[4,3,1]], // initial relay
]);
const directHeader='#!/bin/sh\nunset CODEX_CLI_PATH\nexport CODEX_APP_SERVER_USE_LOCAL_DAEMON=1\n';
function directLauncher(source:string,dir:string) {
  const paths:string[]=[];
  check(!/<\d+>/.test(source));
  const shape=source.replace(/'(\/(?:[^'\r\n\0]|'\\'')*)'/g,(_,escaped:string)=>{
    const path=escaped.replaceAll("'\\''","'");
    if(!paths.includes(path))paths.push(path);
    check(paths.length<=5);
    return '<'+paths.indexOf(path)+'>';
  });
  const match=templates.get(createHash('sha256').update(shape).digest('hex'));
  if(match){
    const [,data,script]=match;
    check(paths[data]===dir&&/\/codex-desktop-(?:sidecar|relay)\.mjs$/.test(paths[script]));
  } else check(shape===directHeader+'exec <0> "$@"\n'); // interrupted after atomic replacement
  const cli=paths[match?.[0]??0];
  check(cli&&resolve(cli)===cli&&!cli.endsWith(launcherSuffix)&&/^codex(?:\.js)?$/.test(basename(cli)));
  return directHeader+"exec '"+cli.replaceAll("'","'\\''")+"' \"$@\"\n";
}

type Installation={dir:string;marker:string;config:string|null;launcher:string;source:string|null;direct:string|null};
async function unchanged(home:string,path:string,original:string|null) {
  check(await readOwned(home,path)===original);
}

// Reuse the same private snapshot when launchd is temporarily unavailable.
async function backup(home:string,item:Installation,plist:string|null) {
  const entries:[string,string][]=[];
  if(item.source!==null)entries.push(['codex',item.source]);
  if(item.config!==null)entries.push(['codex-connection.json',item.config]);
  if(plist)entries.push([agentName,plist]);
  check(entries.length);
  const digest=createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  // Do not recreate an old checkout just to save a dangling login hook.
  const folder=join(item.config===null?join(home,'Library'):item.dir,'retired-codex-'+digest);
  await unchanged(home,item.marker,item.config);
  await unchanged(home,item.launcher,item.source);
  try {await mkdir(folder,{mode:0o700});}
  catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const info=await lstat(folder);
  check(info.isDirectory()&&info.uid===process.getuid!()&&!(info.mode&0o077));
  for(const [name,data] of entries){
    const path=join(folder,name);
    if(await readOwned(home,path)===null)await writeFile(path,data,{flag:'wx',mode:0o600,flush:true});
    await unchanged(home,path,data);
  }
}

/** Retire only verified, per-user Cloustra launch hooks. Running desktop processes,
 * runtime files, sockets and Codex settings are deliberately left alone. */
export async function migrateLegacyCodexLauncher(options:Options={}):Promise<'absent'|'migrated'|'manual'> {
  if((options.platform??process.platform)!=='darwin'||!process.getuid)return 'absent';
  if(!options.launchctl&&(process.env.VITEST||process.env.NODE_ENV==='test'))return 'absent';
  const {home=homedir(),launchctl=nativeLaunchctl}=options;
  try {
    const agent=join(home,'Library/LaunchAgents',agentName);
    const plist=await readOwned(home,agent);
    const login=plist===null?'':agentPath(plist);
    if(plist!==null)check(inside(home,login)&&login.endsWith(launcherSuffix));
    const current=await launchctl(['getenv',cliKey]);
    const shared=join(home,'Library/Application Support/Mac Butler/codex-bridge');
    const dirs=new Set([shared]);
    if(options.dataDir&&inside(home,options.dataDir))dirs.add(options.dataDir);
    for(const path of [login,current])if(path&&path.endsWith(launcherSuffix)&&inside(home,path))dirs.add(dirname(dirname(path)));

    const installs:Installation[]=[];
    for(const dir of dirs){
      const marker=join(dir,'codex-connection.json'),config=await readOwned(home,marker,4096);
      const launcher=join(dir,launcherSuffix);
      if(config===null&&launcher!==login)continue;
      if(config!==null){
        const value=JSON.parse(config);
        check(value?.version===1&&value.mode==='desktop-relay'&&[undefined,1,2,3,4].includes(value.transportVersion));
        if(value.runtime!==undefined)check(typeof value.runtime==='string'&&resolve(value.runtime)===value.runtime&&dirname(value.runtime)===join(dir,'runtime'));
        const previous=value.previousLauncher;
        if(dir===shared&&typeof previous==='string'&&inside(home,previous)&&previous.endsWith(launcherSuffix))
          dirs.add(dirname(dirname(previous)));
      }
      const source=await readOwned(home,launcher);
      if(source===null&&launcher!==login&&launcher!==current)continue;
      // The exact private plist alone identifies a dangling hook. Never infer
      // ownership of an existing executable from that plist without its marker.
      check(config!==null||source===null);
      installs.push({dir,marker,config,launcher,source,direct:source===null?null:directLauncher(source,dir)});
    }
    if(!installs.length&&!plist&&!current.endsWith(launcherSuffix))return 'absent';
    for(const path of [login,current])if(path)check(installs.some(item=>item.launcher===path));
    check(installs.length&&(!login||!current||login===current));
    for(const key of ['CODEX_APP_SERVER_WS_URL','CODEX_APP_SERVER_FORCE_CLI'])check(!await launchctl(['getenv',key]));

    // Back up before any change. Keep executable content inert in a private folder.
    for(const item of installs)await backup(home,item,item.launcher===login?plist:null);
    if(plist){
      await unchanged(home,agent,plist);
      await launchctl(['bootout',`gui/${process.getuid()}`,agent]);
    }
    for(const item of installs){
      await unchanged(home,item.marker,item.config);
      await unchanged(home,item.launcher,item.source);
    }
    check(await launchctl(['getenv',cliKey])===current);
    if(current){
      await launchctl(['unsetenv',cliKey]);
      check(!await launchctl(['getenv',cliKey]));
    }
    // Remove markers last so interrupted upgrades can resume safely.
    for(const item of installs){
      if(item.direct===null||item.direct===item.source)continue;
      const tmp=item.launcher+'.'+randomUUID()+'.tmp';
      await unchanged(home,item.launcher,item.source);
      await writeFile(tmp,item.direct,{flag:'wx',mode:0o700,flush:true});
      try {
        await unchanged(home,item.marker,item.config);
        await unchanged(home,item.launcher,item.source);
        await rename(tmp,item.launcher);
      } finally {
        await unlink(tmp).catch(()=>{});
      }
    }
    if(plist){await unchanged(home,agent,plist);await unlink(agent);}
    for(const item of installs.reverse()){
      await unchanged(home,item.launcher,item.direct);
      await unchanged(home,item.marker,item.config);
      if(item.config!==null)await unlink(item.marker);
    }
    return 'migrated';
  } catch {return 'manual';}
}
