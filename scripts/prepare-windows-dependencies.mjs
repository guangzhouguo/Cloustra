import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
/** The pinned SDK does not expose spawn options. Keep this narrow platform fix
 * reproducible for both checkout and --omit=dev application installations. */
export function prepareWindowsDependencies(root){
 if(process.platform!=='win32')return;
 const directory=join(root,'node_modules/@deepseek-ai/dsh-sdk-client');
 if(JSON.parse(readFileSync(join(directory,'package.json'),'utf8')).version!=='0.2.2-alpha.3')throw Error('Review the Windows DSH subprocess patch after upgrading the SDK');
 const path=join(directory,'lib/index.js'),text=readFileSync(path,'utf8');
 const needle='const child = spawn(this.runtime.command, this.runtime.args, {';
 const replacement=needle+'\n      windowsHide: true, // Cloustra Windows packaging';
 if(text.includes(replacement))return;
 if(text.split(needle).length!==2)throw Error('Windows DSH subprocess patch no longer matches');
 writeFileSync(path,text.replace(needle,replacement));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))prepareWindowsDependencies(process.cwd());
