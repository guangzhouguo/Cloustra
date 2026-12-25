/** Materialize the registered synthetic comparison cases without model calls. */
import {execFileSync} from 'node:child_process';
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';

const directory=process.argv[2];
const large=process.argv[3]==='--large';
if(process.argv.length!==(large?4:3)||!directory||!isAbsolute(directory)){
  throw Error('Usage: node scripts/prepare-ds-execution-pairs.mjs NEW_ABSOLUTE_DIRECTORY [--large]');
}
const {files,manifest}=JSON.parse(readFileSync(new URL(large?'./fixtures/parallel-settlement-case.json':'./fixtures/ds-execution-pairs.json',import.meta.url),'utf8'));
mkdirSync(directory,{mode:0o700});
for(const entry of manifest.cases){
  if(!entry.profile)continue;
  const root=join(realpathSync(directory),entry.id);
  mkdirSync(root,{mode:0o700});
  for(const name of entry.profile.readFiles)writeFileSync(join(root,name),files[name],{flag:'wx',mode:0o600});
  const env={PATH:'/usr/bin:/bin',HOME:'/nonexistent',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_AUTHOR_DATE:'2026-11-11T00:00:00Z',GIT_COMMITTER_DATE:'2026-11-11T00:00:00Z'};
  const git=args=>execFileSync('/usr/bin/git',['-c','core.hooksPath=/dev/null','-c','user.name=Fixture','-c','user.email=fixture@example.invalid',...args],{cwd:root,env,encoding:'utf8'});
  git(['init','-q','--template=']);git(['add','--',...entry.profile.readFiles]);git(['commit','-qm','Frozen evaluation input']);
  entry.profile.sourceRepo=root;
  entry.profile.baseline=git(['rev-parse','HEAD']).trim();
}
writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx',mode:0o600});
