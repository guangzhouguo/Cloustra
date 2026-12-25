import {constants,copyFileSync,existsSync,lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {verifyDirectory} from './release-lib.mjs';

const prefix='server/brain-inference/';
const suffix=process.platform==='win32'?'.exe':'';
const binaries=['cloustra-codex-body'+suffix,'codex-code-mode-host'+suffix];
const overlay=[...binaries,'body-build-info.json','body-upstream-LICENSE','body-upstream-NOTICE'];
const marker=prefix+'receiver-edition.json';

export function buildOptions(args){
 const options={};
 for(let i=0;i<args.length;i+=2){
  const key=args[i],value=args[i+1];
  if(!['--tag','--edition','--update-from'].includes(key)||!value||value.startsWith('--')||key in options)
   throw Error('Usage: build-release.mjs development|stable [--tag vX.Y.Z] [--edition lite|full | --update-from <dist/server>]');
  options[key]=value;
 }
 const edition=options['--edition'],previous=options['--update-from'];
 if(edition&&(!['lite','full'].includes(edition)||previous))throw Error('Choose lite, full, or an existing update base.');
 return {tag:options['--tag'],edition,previous:previous&&resolve(previous)};
}

function existingEdition(server,inventory){
 const names=overlay.filter(name=>inventory[prefix+name]);
 const edition=names.length?'full':'lite';
 if(inventory[marker]&&JSON.parse(readFileSync(join(server,marker),'utf8')).edition!==edition)
  throw Error('Inconsistent Codex edition in update base.');
 if(!names.length)return edition;
 if(names.length!==overlay.length)throw Error('Incomplete Codex component in update base.');
 const info=JSON.parse(readFileSync(join(server,prefix,'body-build-info.json'),'utf8'));
 if(info.version!==1||info.platform!==process.platform||info.arch!==process.arch)
  throw Error('Codex update base does not match this platform.');
 for(const [i,name] of binaries.entries()){
  const stat=lstatSync(join(server,prefix,name));
  const digest=info.artifacts?.[name]?.sha256??(i===0?info.sha256:info.helperSha256);
  if(!stat.isFile()||!stat.size||process.platform!=='win32'&&!(stat.mode&0o111)||inventory[prefix+name]!==digest)
   throw Error('Invalid Codex component in update base: '+name);
 }
 return edition;
}

// A clean Lite rebuild never imports stale output. Only consider the local tree
// as a source when its inventory or remaining files indicate an installed overlay.
function localOverlay(server){
 const seal=join(server,'release-files.json');
 if(!existsSync(seal))return false;
 if(!lstatSync(seal).isFile())throw Error('Invalid release inventory');
 const inventory=JSON.parse(readFileSync(seal,'utf8'));
 return overlay.some(name=>inventory[prefix+name]||existsSync(join(server,prefix,name)));
}

// A clean desktop build is Lite. Rebuilding an installed tree is an update.
// Copy only the verified, version-independent overlay before sealing the new tree.
export async function stageEdition(root,stage,{edition,previous}){
 const local=join(root,'dist/server');
 const base=previous??(!edition&&localOverlay(local)?local:null);
 const target=join(stage,prefix);
 mkdirSync(target,{recursive:true});
 if(base){
  edition=existingEdition(base,verifyDirectory(base));
  if(edition==='full'){
   for(const name of overlay)copyFileSync(join(base,prefix,name),join(target,name),constants.COPYFILE_FICLONE);
  }
 }else if(edition==='full'){
  const {stageBrainBody}=await import('./build-brain-body.mjs');
  if(!stageBrainBody(root,stage)){
   if(process.env.CLOUSTRA_BRAIN_BODY_BUILD)throw Error('指定的协作楼组件目录缺少 body-build-info.json。');
   const {stageCodexReceiver}=await import('./stage-codex-receiver.mjs');
   stageCodexReceiver(root,stage);
  }
 }else edition='lite';
 writeFileSync(join(stage,marker),JSON.stringify({edition})+'\n');
 return edition;
}

// Ordinary signed deltas must not install, remove or change the Codex overlay.
export function assertCoreOnlyUpdate(base,target){
 const before=verifyDirectory(base),after=verifyDirectory(target);
 if(existingEdition(base,before)!==existingEdition(target,after)||
    overlay.some(name=>before[prefix+name]!==after[prefix+name]))
  throw Error('Codex component change requires a separate full installation. Build the normal update with --update-from <dist/server>.');
}
