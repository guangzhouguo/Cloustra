import {readFile,rename,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const surfaces=new Set(['town','office','codex','workflow','files','mail','recents','applications','multi-agent','codex-server','butler','zcode','paint']);
const pins=new Set(['codex-server','butler','zcode','paint']);
function preferences(value) {
  const result={};
  if(!value || typeof value!=='object')return result;
  if(value.language==='en'||value.language==='zh-CN')result.language=value.language;
  if(['guo','classic','navigator'].includes(value.design))result.design=value.design;
  if(['river','forest','square'].includes(value.scenery))result.scenery=value.scenery;
  if(['light','dark','system'].includes(value.color))result.color=value.color;
  if(typeof value.collapsed==='boolean')result.collapsed=value.collapsed;
  if(Array.isArray(value.pins)&&value.pins.length<=pins.size&&value.pins.every(id=>pins.has(id)))result.pins=[...new Set(value.pins)];
  return result;
}

/** Appearance belongs to this desktop profile. Only a top-level section travels between live consoles. */
export async function workspacePresentation(profile,{openFeatureStatus=true}={}) {
  const path=join(profile,'workspace-appearance.json');
  let saved={},lastWorkspace,writes=Promise.resolve(),firstHome=openFeatureStatus;
  try{saved=preferences(JSON.parse(await readFile(path,'utf8')));}catch{}
  function save(next) {
    if(JSON.stringify(next)===JSON.stringify(saved))return writes;
    saved=next;
    writes=writes.catch(()=>{}).then(async()=>{
      await writeFile(path+'.tmp',JSON.stringify(next),{mode:0o600});
      await rename(path+'.tmp',path);
    });
    return writes;
  }
  return {
    activate(tab) {
      if(!tab.workspace || tab===lastWorkspace)return;
      const from=lastWorkspace;
      lastWorkspace=tab;
      const surface=from?.requestedSurface??from?.desktopSurface;
      tab.requestedSurface=surface;
      const contents=tab.view?.webContents;
      if(contents&&!contents.isDestroyed())contents.send('workspace-view:apply',{preferences:saved,surface});
    },
    get language(){return saved.language??'zh-CN';},
    read(tab){
      const view={preferences:saved,surface:tab.requestedSurface};
      // A reload or a replacement renderer belongs to the same desktop launch.
      if(tab.home&&tab.workspace){
        view.openFeatureStatus=firstHome;
        firstHome=false;
      }
      return view;
    },
    surface(tab,value) {
      if(!surfaces.has(value))return;
      tab.desktopSurface=value;
      if(tab.requestedSurface===value)tab.requestedSurface=undefined;
    },
    update(value,seed) {
      const valid=preferences(value);
      return save(seed?{...valid,...saved}:{...saved,...valid});
    },
    close:()=>writes.catch(()=>{}),
  };
}
