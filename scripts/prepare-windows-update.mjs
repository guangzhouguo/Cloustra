import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareWindowsUpdate,readConfig,armUpdate,launchWorker} from '../native/desktop/windows-update/transaction.mjs';
import {privateJSON,updateDirectory} from '../native/desktop/windows-update/files.mjs';
import {windowsProduct} from '../native/desktop/windows-product.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const argument=name=>process.argv.find(value=>value.startsWith('--'+name+'='))?.slice(name.length+3);
try{
 if(process.platform!=='win32')throw Error('此命令需要在 Windows 上运行。');
 const stable=process.argv.includes('--stable');
 const channel=stable?'stable':'development',product=windowsProduct(channel);
 const dataDir=argument('data-dir')??(stable?process.env.MAC_BUTLER_DATA_DIR:process.env.BUTLER_DEV_DATA_DIR)??join(process.env.LOCALAPPDATA,product.name);
 if(process.argv.includes('--install-prepared')||process.argv.includes('--install-when-idle')){
  const ready=await privateJSON(join(updateDirectory(dataDir),'ready.json'));
  const config=await readConfig(ready.configPath);
  if((config.channel??'development')!==channel)throw Error('待安装更新与所选通道不匹配。');
  if(process.argv.includes('--install-when-idle'))await launchWorker(config,'wait');
  else{await armUpdate(config);await launchWorker(config);}
  console.log('更新助手已接手，在任务与文档检查通过后自动退出并重启云舱。');
 }else{
  const packageDirectory=argument('app-dir');if(!packageDirectory)throw Error('请提供 --app-dir=<已构建并验证的完整 Windows 包目录>。');
  const install=argument('install-dir')??(stable?process.env.CLOUSTRA_STABLE_INSTALL_DIR:process.env.CLOUSTRA_INSTALL_DIR)??join(process.env.LOCALAPPDATA,'Programs',product.name);
  const profile=argument('profile')??(stable?process.env.CLOUSTRA_STABLE_DESKTOP_DATA_DIR:process.env.CLOUSTRA_DESKTOP_DATA_DIR)??join(process.env.APPDATA,product.name);
  const config=await prepareWindowsUpdate({packageDirectory,manifestPath:argument('manifest')??join(packageDirectory,'..','Cloustra-Windows-update.json'),install,dataDir,profile,origin:argument('origin')??'http://127.0.0.1:'+product.port+'/',expectedChannel:channel,workerPath:join(root,'native/desktop/generated/windows-update-worker.mjs'),bootstrapPublicKey:argument('bootstrap-public-key')});
  console.log(JSON.stringify({prepared:true,version:config.version,buildId:config.newBuild,configPath:join(config.directory,'config.json'),next:'云舱菜单 → 更新并重启'}));
 }
}catch(error){console.error(error.message);process.exitCode=1;}
