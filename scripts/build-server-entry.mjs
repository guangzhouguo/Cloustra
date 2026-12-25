import {build,transform} from 'esbuild';
import {existsSync} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import {dirname,join,relative,sep} from 'node:path';
import {isBuiltin} from 'node:module';

// Worker entry points and native helpers stay in their original sealed directories.
// Rebase the actual property expression, never strings or embedded scripts.
async function rebaseModuleURL(file,entry,code){
 if(file===entry||!code.includes('import.meta.url'))return code;
 const path=relative(dirname(entry),file).split(sep).join('/');
 const result=await transform(code,{
  target:'node24',format:'esm',define:{'import.meta.url':'__cloustraModuleURL'},
  banner:'const __cloustraModuleURL=new URL('+JSON.stringify(path)+',import.meta.url).href;',
 });
 return result.code;
}

// Only bundle the development server's eager graph. Native addons, SDKs and
// their runtime discovery keep Node resolution. No runtime loader or extra cache.
export async function buildServerEntry(stage){
 const entry=join(stage,'server/index.js'),worker=join(stage,'server/developer-preview-worker.js');
 const entryPoints=[entry,worker,join(stage,'server/antigravity-sidecar-worker.js')].filter(existsSync);
 const pure=new Set(['zod','parse5','parse5-sax-parser','unified','remark-parse','remark-gfm','remark-math']);
 const dependency=path=>path.includes(sep+'node_modules'+sep);
 const result=await build({
  absWorkingDir:stage,entryPoints,bundle:true,format:'esm',platform:'node',target:'node24',
  splitting:true,outdir:dirname(entry),chunkNames:'host-[hash]',
  write:false,keepNames:true,legalComments:'eof',metafile:true,
  plugins:[{name:'host-modules',setup(builder){
   builder.onResolve({filter:/^[^./]/},args=>{
    if(args.kind==='entry-point'||isBuiltin(args.path)||dependency(args.importer)||pure.has(args.path))return;
    return {path:args.path,external:true};
   });
   builder.onLoad({filter:/\.[cm]?js$/},async({path})=>{
    if(dependency(path))return;
    const code=await readFile(path,'utf8');
    return {contents:await rebaseModuleURL(path,entry,code),loader:'js'};
   });
  }}],
 });
 for(const output of result.outputFiles){
  if(dirname(output.path)!==dirname(entry))throw Error('Unexpected host bundle output');
  await writeFile(output.path,output.contents,{flag:entryPoints.includes(output.path)?'w':'wx'});
 }
 return Object.keys(result.metafile.inputs).length;
}
