import type {PersonalArea} from '../../shared/personal/domain';
import type {ComponentType} from 'react';
import type {UwDocument} from '../../shared/uw-documents';
import type {ToolWindowEntry,ToolWindowOwner,ToolWindowStore} from '../tool-window-state';

export interface PluginLaunchContext {
  store: ToolWindowStore;
  showSessionFiles():void;
  openPaint():void;
  openBrowser():void;
  openMail?:()=>void;
  openConference?:()=>void;
  openWebSpaces?:()=>void;
  openPersonal?:(area:PersonalArea)=>void;
  openItinerary?:()=>void;
  openCollections?:()=>void;
  openDouyin?:()=>void;
  openHostFiles?:()=>void;
  computerBase:string;
}

export interface DocumentOpenContext {
  store: ToolWindowStore;
  document: UwDocument;
  owner: ToolWindowOwner;
  followSource?:boolean;
  sessionTab?:boolean;
}

export interface DocumentOpener {
  id:string;
  label:string;
  priority?:number;
  explicitOnly?:boolean;
  accepts(document:UwDocument):boolean;
  open(context:DocumentOpenContext):void;
}

export interface ApplicationPlugin {
  id:string;
  name:string;
  mark:string;
  description:string;
  note:string;
  order:number;
  worksOffline?:boolean;
  extensions?:readonly string[];
  launch(context:PluginLaunchContext):void;
  renderPanel?:ComponentType<{entry:ToolWindowEntry;ready:boolean}>;
  sessionFiles?:{
    optional?:boolean;
    accepts?:(document:UwDocument)=>boolean;
    hint?:string;
    needsDocumentTools?:boolean;
    status?:(document:UwDocument)=>string|undefined;
    actions:ReadonlyArray<{
      label:string;
      run(store:ToolWindowStore,owner:ToolWindowOwner):void;
    }>;
  };
  openers?:readonly DocumentOpener[];
}

export function extensionOf(name:string):string{
  return name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase()??'';
}

export const addToSession={
  label:'打开 M 空间添加文件',
  run:(store:ToolWindowStore,owner:ToolWindowOwner)=>{store.open({kind:'magic-space',owner});},
};

const validId=/^[a-z][a-z0-9-]*$/;
export class ApplicationRegistry {
  private readonly byId=new Map<string,ApplicationPlugin>();
  constructor(plugins:readonly ApplicationPlugin[],private readonly packages:()=>readonly ApplicationPlugin[]=()=>[]){
    for(const plugin of plugins){
      if(!validId.test(plugin.id)||this.byId.has(plugin.id))throw Error('应用插件 ID 无效或重复：'+plugin.id);
      const ids=new Set<string>();
      for(const opener of plugin.openers??[]){
        if(!validId.test(opener.id)||ids.has(opener.id))throw Error('打开方式 ID 无效或重复：'+plugin.id+'/'+opener.id);
        ids.add(opener.id);
      }
      this.byId.set(plugin.id,plugin);
    }
  }
  get(id:string){return this.byId.get(id)??this.packages().find(plugin=>plugin.id===id);}
  list(){return [...this.byId.values(),...this.packages()].sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id));}
  openers(document:UwDocument,disabled:ReadonlySet<string>){
    return this.list().filter(plugin=>!disabled.has(plugin.id))
      .flatMap(plugin=>(plugin.openers??[]).filter(opener=>opener.accepts(document))
        .map(opener=>({...opener,id:plugin.id+'/'+opener.id,pluginId:plugin.id})))
      .sort((a,b)=>(b.priority??0)-(a.priority??0));
  }
}
