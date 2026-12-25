import {readFile,stat} from 'node:fs/promises';
import {Worker,parentPort,workerData} from 'node:worker_threads';
import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkMath from 'remark-math';
import {markdownImagePath} from '../../shared/markdown-image.js';
import {MAX_TEXT_BYTES} from '../../shared/uw-documents.js';
import {decodeText} from './text-content.js';

const parser=unified().use(remarkParse).use(remarkMath);
// Versions are immutable. Cache paths only, and coalesce concurrent figure loads.
const inventory=new Map<string,{stamp:string;paths:Promise<Set<string>>}>();
async function imagePaths(file:string){
 const paths=new Set<string>(),used=new Set<string>(),definitions=new Map<string,string>();
 const walk=(node:ReturnType<typeof parser.parse>|ReturnType<typeof parser.parse>['children'][number])=>{
  if(node.type==='image'){const path=markdownImagePath(node.url);if(path)paths.add(path);}
  else if(node.type==='definition'){const path=markdownImagePath(node.url);if(path&&!definitions.has(node.identifier))definitions.set(node.identifier,path);}
  else if(node.type==='imageReference')used.add(node.identifier);
  if('children' in node)for(const child of node.children)walk(child);
 };
 walk(parser.parse(decodeText(await readFile(file)).text));
 for(const id of used){const path=definitions.get(id);if(path)paths.add(path);}
 return paths;
}
// Link definitions and code fences can span reader chunks. Parse large manuscripts
// as one document off the host event loop, only when an actual figure is requested.
function largeImagePaths(file:string){
 return new Promise<Set<string>>((resolve,reject)=>{
  const worker=new Worker(new URL(import.meta.url),{workerData:{markdownImageFile:file},execArgv:import.meta.url.endsWith('.ts')?['--import','tsx']:[]});
  worker.once('message',resolve);worker.once('error',reject);
  worker.once('exit',code=>{if(code!==0)reject(Error('文稿配图索引未能读取。'));});
 });
}
if(parentPort&&workerData?.markdownImageFile)parentPort.postMessage(await imagePaths(workerData.markdownImageFile));
export async function referencedMarkdownImage(file:string,path:string){
 const st=await stat(file),stamp=`${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
 let entry=inventory.get(file);
 if(entry?.stamp!==stamp){
  entry={stamp,paths:st.size>MAX_TEXT_BYTES?largeImagePaths(file):imagePaths(file)};inventory.set(file,entry);
  if(inventory.size>24)inventory.delete(inventory.keys().next().value!);
 }
 try{return (await entry.paths).has(path);}catch(error){if(inventory.get(file)===entry)inventory.delete(file);throw error;}
}
