import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {readInstallation,readRelease,runtimeEnvironment} from './release-lib.mjs';
/** Resolve the same data identity as the running app; never register a launcher
 * pointing into a short-lived worktree or the other release channel. */
export function chromeBridgeSetupOptions(root,{platform=process.platform,env=process.env}={}){
 root=resolve(root);if(!['darwin','linux','win32'].includes(platform))throw Error('当前系统不支持 Chrome 桥接安装。');if(root.split(/[\\/]/).includes('.worktrees'))throw Error('请从固定开发目录安装，不能使用临时 worktree。');
 const release=readRelease(join(root,'dist/server')),installed=readInstallation(root,release);if(release.channel==='stable'&&!installed)throw Error('稳定版需要使用完整安装软件。');if(installed&&JSON.stringify(release)!==JSON.stringify(readRelease(join(root,'dist/client'))))throw Error('前后端安装构建不一致。');
 const runtime=runtimeEnvironment(root,release,env,{platform,readCodexLauncher:()=>undefined}),manifest=JSON.parse(readFileSync(join(root,'dist/chrome-extension/manifest.json'),'utf8'));if(typeof manifest.key!=='string')throw Error('Chrome 扩展尚未构建。');
 const digest=createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest().subarray(0,16),extensionId=[...digest].map(value=>String.fromCharCode(97+(value>>4),97+(value&15))).join('');
 return {home:env.HOME||homedir(),configHome:platform==='linux'?env.XDG_CONFIG_HOME:undefined,dataDir:runtime.MAC_BUTLER_DATA_DIR,node:installed?join(root,platform==='win32'?'runtime/node.exe':'runtime/bin/node'):process.execPath,entry:join(root,'dist/server/server/browser/daily-chrome/native-host-entry.js'),extensionId};
}
