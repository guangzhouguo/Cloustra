import {uiText} from '../language';
import {useRef,useState} from 'react';
import {APPLICATION_PLUGIN_PACKAGE_LIMIT,type ApplicationPluginPackage} from '../../shared/application-plugin-package';
import {bundledOnlyOffice,installedOnlyOffice,installPluginPackage,packageScope,rollbackPluginPackage,uninstallPluginPackage} from './installed-packages';
import {setApplicationEnabled,useApplicationInventory} from './plugin-preferences';
import type {ApplicationPlugin} from './plugin';

type Operation={scope:string;id:string;label:string;percent?:number};
type Feedback={scope:string;message:string;failed:boolean};

export function useApplicationManager(){
  const inventory=useApplicationInventory(),scope=packageScope();
  const lock=useRef(false);
  const [operation,setOperation]=useState<Operation|null>(null);
  const [feedback,setFeedback]=useState<Feedback|null>(null);

  function missingPackage(id:string){
    return id==='onlyoffice'&&!inventory.office;
  }
  function installed(id:string){
    return !inventory.disabled.has(id)&&!missingPackage(id);
  }
  function installLabel(id:string){
    return missingPackage(id)?'安装':'恢复';
  }
  function removeLabel(id:string){
    return id==='onlyoffice'?'卸载':'停用';
  }
  async function run(id:string,label:string,action:()=>Promise<string>){
    if(lock.current||scope!==packageScope())return;
    lock.current=true;setFeedback(null);setOperation({scope,id,label});
    try{const message=await action();setFeedback({scope,message,failed:false});}
    catch(reason){setFeedback({scope,failed:true,message:reason instanceof Error?reason.message:'操作未完成，请重试。'});}
    finally{lock.current=false;setOperation(null);}
  }
  function enable(id:string){
    if(scope!==packageScope())throw Error('主机或账号已切换，请重新选择应用。');
    return setApplicationEnabled(id,true);
  }
  function install(plugin:ApplicationPlugin){
    const label=installLabel(plugin.id);
    return run(plugin.id,'正在'+label,async()=>{
      if(plugin.id==='onlyoffice'&&!installedOnlyOffice()){
        await installPluginPackage(JSON.stringify(bundledOnlyOffice),scope);
      }
      await enable(plugin.id);
      return uiText('已'+label+' {0}',uiText(plugin.name));
    });
  }
  function uninstall(plugin:ApplicationPlugin,expectedOffice:ApplicationPluginPackage|null){
    const label=removeLabel(plugin.id);
    return run(plugin.id,'正在'+label,async()=>{
      if(plugin.id==='onlyoffice'){
        if(!expectedOffice)throw Error('插件已变化，请核对当前版本后再卸载。');
        await uninstallPluginPackage(expectedOffice,scope);
      }else await setApplicationEnabled(plugin.id,false);
      return uiText('已'+label+' {0}',uiText(plugin.name));
    });
  }
  function installOfficePackage(file?:File){
    return run('onlyoffice','正在安装',async()=>{
      if(file&&file.size>APPLICATION_PLUGIN_PACKAGE_LIMIT)throw Error('插件包超过 16 KiB。');
      const manifest=await installPluginPackage(file?await file.text():JSON.stringify(bundledOnlyOffice),scope);
      await enable(manifest.id);
      return uiText('已安装 {0} {1}',manifest.name,manifest.version);
    });
  }
  function restoreOfficePackage(previous:ApplicationPluginPackage){
    return run('onlyoffice','正在恢复',async()=>{
      await rollbackPluginPackage(inventory.office,previous,scope);
      await enable(previous.id);
      return uiText('已恢复 {0} {1}',previous.name,previous.version);
    });
  }
  return {...inventory,installed,missingPackage,installLabel,removeLabel,install,uninstall,installOfficePackage,restoreOfficePackage,
    busy:operation!==null,operation:operation?.scope===scope?operation:null,feedback:feedback?.scope===scope?feedback:null};
}
export type ApplicationManagerState=ReturnType<typeof useApplicationManager>;
