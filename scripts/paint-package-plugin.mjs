import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {zipSync} from 'fflate';
import info from '../src/client/application-center/packages/paint-package.json' with {type:'json'};

const filename='tools/paint-plugin/ps-'+info.version+'.zip';
function pack(){
 const base=new URL('../public/tools/photocraft/'+info.version+'/',import.meta.url);
 const release=readFileSync(new URL('release.json',base));
 const manifest={format:'cloustra.application-plugin',api:1,id:'paint',adapter:'paint',name:'PS 图片编辑',version:info.version,entry:'index.html'};
 const files={'plugin.json':Buffer.from(JSON.stringify(manifest,null,2)+'\n'),'release.json':release};
 for(const [name,digest] of Object.entries(JSON.parse(release).files)){
  const bytes=readFileSync(new URL(name,base));
  if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('Invalid PhotoCraft resource: '+name);
  files[name]=bytes;
 }
 const bytes=zipSync(files,{level:6,mtime:new Date(2000,0,1)});
 const hash=createHash('sha256').update(bytes).digest('hex');
 if(hash!==info.sha256||bytes.length!==info.size)throw Error('PS package integrity mismatch: '+hash+' '+bytes.length);
 return bytes;
}
export function paintPackagePlugin(){
 let archive;
 return {name:'cloustra-paint-package',
  configureServer(server){server.middlewares.use('/'+filename,(req,res)=>{
   archive??=pack();res.setHeader('Content-Type','application/zip');res.setHeader('Content-Length',archive.length);
   res.end(req.method==='HEAD'?undefined:Buffer.from(archive));
  });},
  generateBundle(){this.emitFile({type:'asset',fileName:filename,source:pack()});},
 };
}
