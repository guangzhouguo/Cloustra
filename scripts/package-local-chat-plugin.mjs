import {constants,closeSync,copyFileSync,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';

const sourceRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
function pathExists(path){try{lstatSync(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
function privateFile(path,read=false){
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const s=fstatSync(fd);if(!s.isFile()||s.nlink!==1||(s.mode&0o077)||s.size>16384||process.getuid&&s.uid!==process.getuid())throw Error('Unsafe private configuration');return read?JSON.parse(readFileSync(fd,'utf8')):null;}
 finally{closeSync(fd);}
}
/** Package an already authorized running development host; never create or renew grants. */
export async function packageLocalChatPlugin({hostRoot,dataDir,output}){
 if(!hostRoot||!dataDir||!output)throw Error('Required: --host-root, --data-dir and --output');
 hostRoot=realpathSync(hostRoot);dataDir=resolve(dataDir);output=resolve(output);
 if(pathExists(output))throw Error('Output already exists; choose a new directory');
 const dir=lstatSync(dataDir);
 if(!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o077)||process.getuid&&dir.uid!==process.getuid())throw Error('Unsafe data directory');
 const identity=privateFile(join(dataDir,'server-process.json'),true);
 const port=identity.port,entry=join(hostRoot,'dist/server/server/orchestration/gpt-plan-mcp-entry.js');
 if(identity.root!==hostRoot||identity.entry!==join(hostRoot,'dist/server/server/index.js')||!Number.isInteger(port)||port<1024||port>65535)throw Error('Running host identity does not match');
 const release=JSON.parse(readFileSync(join(hostRoot,'dist/server/release-info.json'),'utf8'));
 if(release.application!=='mac-butler'||release.channel!=='development')throw Error('Use an existing Mac Butler development host');
 const credential=join(dataDir,'gpt-plans/gpt-plan-connection.json');privateFile(credential);
 const get=async path=>{const r=await fetch(`http://127.0.0.1:${port}${path}`,{redirect:'error',signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('Host capability check failed');return r.json();};
 const [health,caps]=await Promise.all(['/api/health','/api/orchestration/plans/capabilities'].map(get));
 const config=caps.mcpConfig?.mcpServers?.['mac-butler-dsh'];
 if(health.app!=='mac-butler'||health.mode!=='local'||!caps.enabled||!caps.canConfigure)throw Error('Existing local execution authorization is required');
 if(config?.command!==identity.node||JSON.stringify(config?.args)!==JSON.stringify([entry,String(port),credential]))throw Error('MCP configuration does not match the selected host');
 const stat=lstatSync(entry);if(!stat.isFile()||stat.isSymbolicLink())throw Error('Invalid built MCP entry');
 const program=readFileSync(entry);
 mkdirSync(dirname(output),{recursive:true,mode:0o700});
 const temporary=mkdtempSync(join(dirname(output),'.mac-butler-plugin-'));
 try{
  const plugin=join(temporary,'plugins/mac-butler-local');
  for(const path of [join(plugin,'.codex-plugin'),join(plugin,'server'),join(temporary,'.agents/plugins')])mkdirSync(path,{recursive:true,mode:0o700});
  copyFileSync(join(sourceRoot,'plugins/mac-butler-local/.codex-plugin/plugin.json'),join(plugin,'.codex-plugin/plugin.json'));
  copyFileSync(join(sourceRoot,'plugins/mac-butler-local/README.md'),join(plugin,'README.md'));
  writeFileSync(join(plugin,'server/index.mjs'),program,{mode:0o600});
  const json=(path,value)=>writeFileSync(path,JSON.stringify(value,null,2)+'\n',{mode:0o600});
  json(join(plugin,'.mcp.json'),{mcpServers:{'mac-butler-local':{command:config.command,args:['${PLUGIN_ROOT}/server/index.mjs',String(port),credential]}}});
  json(join(temporary,'.agents/plugins/marketplace.json'),{name:'mac-butler-local',interface:{displayName:'Mac Butler 本机插件'},plugins:[{name:'mac-butler-local',source:{source:'local',path:'./plugins/mac-butler-local'},policy:{installation:'AVAILABLE',authentication:'ON_INSTALL'},category:'Productivity'}]});
  json(join(temporary,'provenance.json'),{version:1,hostRoot,dataDir,port,buildId:release.buildId,revision:release.revision,entrySha256:createHash('sha256').update(program).digest('hex'),scope:caps.scope,expiresAt:caps.expiresAt,localOnly:true,containsCredentials:false});
  if(pathExists(output))throw Error('Output already exists; choose a new directory');
  renameSync(temporary,output);
 }catch(error){rmSync(temporary,{recursive:true,force:true});throw error;}
 return {output,plugin:'mac-butler-local@mac-butler-local',buildId:release.buildId,localOnly:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{
  const {values}=parseArgs({options:{'host-root':{type:'string'},'data-dir':{type:'string'},output:{type:'string'}},strict:true});
  console.log(JSON.stringify(await packageLocalChatPlugin({hostRoot:values['host-root'],dataDir:values['data-dir'],output:values.output})));
 }catch(error){console.error(error instanceof Error?error.message:'Plugin packaging failed');process.exitCode=1;}
}
