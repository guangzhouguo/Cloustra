import {afterEach,expect,it} from 'vitest';
import {execFile} from 'node:child_process';
import {chmod,copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const execute=promisify(execFile),directories=[];
afterEach(async()=>{for(const path of directories.splice(0))await rm(path,{recursive:true,force:true});});

async function fixture({enabled=true,ready=false}={}){
 const root=await mkdtemp(join(tmpdir(),'butler login entry '));directories.push(root);
 const scripts=join(root,'scripts'),data=join(root,'private state'),called=join(root,'launched.json');
 await mkdir(scripts);await mkdir(join(data,'codex-launch'),{recursive:true});
 await copyFile(new URL('./cloud-inbox-login.mjs',import.meta.url),join(scripts,'cloud-inbox-login.mjs'));
 await copyFile(new URL('./desktop-update-lib.mjs',import.meta.url),join(scripts,'desktop-update-lib.mjs'));
 await writeFile(join(scripts,'codex-shared-session.mjs'),`if(process.argv[2]!=='status')throw Error('unexpected runtime start');console.log(JSON.stringify({canSend:${ready}}));`);
 await writeFile(join(data,'cloud-inbox-login.json'),JSON.stringify({autoStartCodex:enabled}),{mode:0o600});
 await writeFile(join(data,'codex-connection.json'),JSON.stringify({version:1,mode:'desktop-relay'}),{mode:0o600});
 const launcher=join(data,'codex-launch/open-codex.command');
 await writeFile(launcher,`#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(called)},JSON.stringify({entry:process.argv[1]}));\n`);
 await chmod(launcher,0o700);
 // A regression must fail the check, never open a real desktop application.
 const guard=join(root,'guard.mjs');
 await writeFile(guard,`import child from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';const original=child.execFile;child.execFile=(file,...args)=>{if(file!==process.execPath&&file!==${JSON.stringify(launcher)})throw Error('Unexpected executable in fixture');return original(file,...args);};child.execFile[Symbol.for('nodejs.util.promisify.custom')]=(file,...args)=>new Promise((resolve,reject)=>child.execFile(file,...args,(error,stdout,stderr)=>error?reject(error):resolve({stdout,stderr})));syncBuiltinESMExports();`);
 return {called,launcher,run:(transport='sidecar')=>execute(process.execPath,['--import',guard,join(scripts,'cloud-inbox-login.mjs')],{
  env:{...process.env,MAC_BUTLER_CODEX_TRANSPORT:transport,MAC_BUTLER_DATA_DIR:data,NODE_OPTIONS:'',NODE_PATH:''},timeout:10000,
 })};
}

it.skipIf(process.platform==='darwin')('non-Mac cold login invokes the installed connection entry from the configured directory, including spaces',async()=>{
 const f=await fixture();const result=await f.run();expect(result.stderr).not.toContain('未完成');
 expect(JSON.parse(await readFile(f.called,'utf8'))).toEqual({entry:f.launcher});
});

it.each([{enabled:false,ready:false},{enabled:true,ready:true}])('does not launch when disabled or already connected: %j',async options=>{
 const f=await fixture(options);await f.run();
 await expect(readFile(f.called)).rejects.toMatchObject({code:'ENOENT'});
});

it.each(['','daemon','sidecar'])('does not resume the legacy inbox launcher on Mac login (%s)',async transport=>{
 if(process.platform!=='darwin')return;
 const f=await fixture();const result=await f.run(transport);
 expect(result.stderr).toBe('');
 await expect(readFile(f.called)).rejects.toMatchObject({code:'ENOENT'});
});
