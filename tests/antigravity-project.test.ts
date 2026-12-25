import {afterEach,expect,it} from 'vitest';
import {linkSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {antigravityFolderMismatch} from '../src/server/antigravity-project';

const id='8b74e0d1-58a9-430b-a5e0-3bbf57645087';
const other='c06c02fc-63e2-4c84-81c2-fc7c6cc15659';
const homes:string[]=[];
afterEach(()=>{for(const home of homes.splice(0))rmSync(home,{recursive:true,force:true});});

function fixture(){
  const home=realpathSync(mkdtempSync(join(tmpdir(),'cloustra-project-')));
  homes.push(home);
  const cwd=join(home,'active'),folder=join(home,'房间 #2');
  const gemini=join(home,'.gemini'),config=join(gemini,'config'),projects=join(config,'projects');
  const settings=join(config,'config.json'),project=join(projects,id+'.json');
  mkdirSync(cwd);
  mkdirSync(folder);
  mkdirSync(projects,{recursive:true,mode:0o700});
  const resource={folderUri:pathToFileURL(folder).href};
  const record={id,sidecar:{sidecarId:'cloustra'},projectResources:{resources:[resource]}};
  const write=(path:string,data:unknown)=>writeFileSync(path,JSON.stringify(data),{mode:0o600});
  const enable=(cloustra:unknown)=>write(settings,{sidecars:{cloustra}});
  enable({enabled:true,projectId:id});
  write(project,record);
  return {home,cwd,folder,gemini,config,settings,projects,project,resource,record,enable,write,
    check:()=>antigravityFolderMismatch(home,cwd)};
}

it('reports only a verified folder mismatch and leaves both files intact',()=>{
  const {home,folder,settings,project,check}=fixture();
  const before=[settings,project].map(path=>readFileSync(path,'utf8'));
  expect(check()).toBe(true);
  expect(antigravityFolderMismatch(home,folder)).toBe(false);
  expect([settings,project].map(path=>readFileSync(path,'utf8'))).toEqual(before);
});

it('requires the enabled Cloustra sidecar and an exact project binding',()=>{
  const {enable,project,record,write,check}=fixture();
  for(const bad of [null,{},false,{enabled:false,projectId:id},{enabled:'true',projectId:id},
    {enabled:true,projectId:other},{enabled:true,projectId:[id]}]){
    enable(bad);
    expect(check()).toBe(false);
  }
  enable({enabled:true,projectId:id});
  for(const bad of [null,{}, {...record,id:other},{...record,sidecar:{sidecarId:'other'}}]){
    write(project,bad);
    expect(check()).toBe(false);
  }
});

it('does not resolve an arbitrary project filename or traverse out of projects',()=>{
  const {projects,record,enable,write,check}=fixture();
  for(const projectId of ['not-a-uuid','../'+other]){
    write(join(projects,projectId+'.json'),{...record,id:projectId});
    enable({enabled:true,projectId});
    expect(check()).toBe(false);
  }
});

it('requires exactly one usable local folder and a canonical running directory',()=>{
  const {home,cwd,project,resource,record,write,check}=fixture();
  for(const path of ['relative',project,join(home,'missing')])expect(antigravityFolderMismatch(home,path)).toBe(false);
  const invalid=['https://example.invalid/work','file://host/share',pathToFileURL(project).href,
    pathToFileURL(join(home,'missing')).href,resource.folderUri+'?query',resource.folderUri+'#fragment',
    resource.folderUri+'/%2e%2e',resource.folderUri+'%2f',null,[resource.folderUri]];
  for(const resources of [null,[],[resource,resource],[{}],[null],...invalid.map(folderUri=>[{folderUri}])]){
    write(project,{...record,projectResources:{resources}});
    expect(check()).toBe(false);
  }
  write(project,record);
  rmSync(cwd,{recursive:true});
  expect(check()).toBe(false);
});

it.each(['settings','project'] as const)('ignores missing, malformed, oversized or hard-linked %s files',name=>{
  const data=fixture(),path=data[name],copy=join(data.home,'copy');
  const original=readFileSync(path);
  linkSync(path,copy);
  expect(data.check()).toBe(false);
  rmSync(path);
  expect(data.check()).toBe(false);
  writeFileSync(path,'{');
  expect(data.check()).toBe(false);
  writeFileSync(path,original.toString()+' '.repeat(2*1024*1024));
  expect(data.check()).toBe(false);
});

it.each(['cwd','folder','gemini','config','projects'] as const)('ignores a linked %s directory',name=>{
  const data=fixture(),path=data[name],target=join(data.home,'target');
  renameSync(path,target);
  symlinkSync(target,path,'junction');
  expect(data.check()).toBe(false);
});

it.skipIf(process.platform==='win32')('ignores a linked settings or project file',()=>{
  for(const name of ['settings','project'] as const){
    const data=fixture(),path=data[name],target=join(data.home,'target');
    renameSync(path,target);
    symlinkSync(target,path);
    expect(data.check()).toBe(false);
  }
});
