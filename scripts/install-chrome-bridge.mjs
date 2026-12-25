import {resolve,dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {chromeBridgeSetupOptions} from './chrome-bridge-setup.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.includes('--help'))console.log('在当前主机安装日常 Chrome 本机连接。先启动对应的云舱，再在 Chrome 扩展页加载 dist/chrome-extension；安装软件可使用 portable.sh chrome-connect。');
else try{const options=chromeBridgeSetupOptions(root),{installNativeHost}=await import(pathToFileURL(join(root,'dist/server/server/browser/daily-chrome/native-host.js')).href),result=await installNativeHost(options);console.log(JSON.stringify({installed:true,manifestPath:result.manifestPath,extensionDirectory:join(root,'dist/chrome-extension'),...(result.backupPath?{registrationBackup:result.backupPath}:{})}));}
catch(error){console.error(error instanceof Error?error.message:'Native bridge installation failed');process.exitCode=1;}
