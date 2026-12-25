// The installed development shell swaps only dist/server, dist/client and the
// desktop runtime. Keep this payload with the document workers it serves.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFileSync,writeFileSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const run=(file,args)=>execFileSync(file,args,{stdio:'inherit',env:{...process.env,COPYFILE_DISABLE:'1'}});
function asset(cache,url,digest){
 const file=join(cache,basename(url));
 const valid=path=>lstatSync(path,{throwIfNoEntry:false})?.isFile()
   &&createHash('sha256').update(readFileSync(path)).digest('hex')===digest;
 if(valid(file))return file;
 const work=mkdtempSync(join(cache,'download-')),part=join(work,'payload');
 try{
  run('curl',['--fail','--silent','--show-error','--location','--proto','=https','--proto-redir','=https','--retry','2','--connect-timeout','15','--max-time','240','--output',part,url]);
  if(!valid(part))throw Error('Invalid document engine dependency: '+basename(url));
  renameSync(part,file);
 }finally{rmSync(work,{recursive:true,force:true});}
 return file;
}
// Windows packages carry the embedded interpreter separately in runtime/python.
// Bind its complete import tree to the workers before the build is sealed.
export function stageWindowsDocumentEngine(workers,project=fileURLToPath(new URL('../',import.meta.url))){
 const local=join(project,'.local'),source=join(local,'windows-python'),files=Object.create(null);
 const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
 function visit(folder){
  const path=join(source,folder);
  if(!lstatSync(path).isDirectory())throw Error('Invalid Windows Python directory');
  for(const part of readdirSync(path).sort()){
   const name=folder?folder+'/'+part:part,file=join(path,part),stat=lstatSync(file);
   if(stat.isDirectory()){
    if(part!=='__pycache__')visit(name);
    continue;
   }
   if(!stat.isFile()||stat.nlink!==1)throw Error('Unexpected link in Windows Python runtime');
   if((/\._?pth$/i.test(part)&&name!=='python314._pth')||/^(site|user)customize\./i.test(part))
    throw Error('Unexpected Python startup customization');
   files[name]=hash(readFileSync(file));
  }
 }
 if(!lstatSync(local).isDirectory())throw Error('Invalid Windows build directory');
 visit('');
 if(['python.exe','python314.dll','python314.zip','Lib/site-packages/PIL/Image.py','Lib/site-packages/pymupdf/__init__.py'].some(file=>!files[file])
    ||files['python314._pth']!==hash('python314.zip\n.\nLib/site-packages\nimport site\n'))
  throw Error('Incomplete or unisolated Windows document engine');
 const metadata={target:'win32-x64',sha256:hash(JSON.stringify(files)),files};
 writeFileSync(join(workers,'windows-engine.json'),JSON.stringify(metadata)+'\n');
}
export function stageDocumentEngine(workers,channel,cache=join(homedir(),'.cache/mac-butler-build/python')){
 if(process.platform==='win32')return stageWindowsDocumentEngine(workers);
 // A stable source checkout also needs a recipe. DMGs use their offline seed first.
 const target=process.platform+'-'+process.arch;
 const spec=JSON.parse(readFileSync(new URL('./document-packages.json',import.meta.url),'utf8'))[target];
 if(!spec)throw Error('Unsupported document engine target: '+target);
 if(process.platform==='darwin'){
  // Ship only the recipe. Neither the app nor a signed update carries the Python binaries.
  const {treeSHA256, ...packages}=spec;
  copyFileSync(new URL('./pack-document-engine.py',import.meta.url),join(workers,'prepare-engine.py'));
  writeFileSync(join(workers,'engine.json'),JSON.stringify({target,sha256:treeSHA256,packages})+'\n');
  return;
 }
 mkdirSync(cache,{recursive:true});
 const archive=asset(cache,'https://github.com/astral-sh/python-build-standalone/releases/download/20261013/'+spec.archive,spec.sha256);
 const wheels=Object.entries(spec.wheels).map(([url,digest])=>asset(cache,url,digest));
 const stage=mkdtempSync(join(tmpdir(),'cloustra-documents-'));
 try{
  run('tar',['-xzf',archive,'-C',stage]);
  const python=join(stage,'python/bin/python3.12');
  run(python,['-I','-B',fileURLToPath(new URL('./pack-document-engine.py',import.meta.url)),workers,target,...wheels]);
 }finally{rmSync(stage,{recursive:true,force:true});}
}

// Also guard packaging from a reused pre-upgrade build or wrong-architecture checkout.
export function assertDocumentEngine(root,target=process.platform+'-'+process.arch){
 const server=join(root,'dist/server'),workers=join(server,'document-workers');
 const metadata=JSON.parse(readFileSync(join(workers,'engine.json'),'utf8'));
 const archive=join(workers,'engine.tar.xz');
 if(target.startsWith('darwin-')){
  const {treeSHA256,...packages}=JSON.parse(readFileSync(new URL('./document-packages.json',import.meta.url),'utf8'))[target];
  if(metadata.target!==target||metadata.sha256!==treeSHA256||JSON.stringify(metadata.packages)!==JSON.stringify(packages)
   ||!lstatSync(join(server,'server/document-engine.js')).isFile()||!lstatSync(join(workers,'prepare-engine.py')).isFile()
   ||lstatSync(archive,{throwIfNoEntry:false}))throw Error('Invalid macOS document installer');
  return;
 }
 if(metadata.target!==target||!metadata.files?.['bin/python']||!metadata.files['bin/python3.12']||
    !lstatSync(archive).isFile()||metadata.sha256!==createHash('sha256').update(readFileSync(archive)).digest('hex')||
    !lstatSync(join(server,'server/document-engine.js')).isFile())
  throw Error('A complete document engine for '+target+' is required.');
}
