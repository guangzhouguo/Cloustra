import {lazy} from 'react';
import {OFFICE_WORKSPACE_ID} from '../../shared/office-workspace';
import type {UwDocument} from '../../shared/uw-documents';
import type {ApplicationPluginPackage} from '../../shared/application-plugin-package';
import type {ApplicationPlugin} from './plugin';

const panel=lazy(()=>import('./OnlyOfficePanel').then(module=>({default:module.OnlyOfficePanel})));

export function onlyOfficeApplication(manifest:ApplicationPluginPackage):ApplicationPlugin {
  const formats=new Set<string>(manifest.openWith.formats);
  const accepts=(doc:UwDocument)=>formats.has(doc.originalKind??'');
  return {
    id:manifest.id,name:manifest.name,mark:'OO',order:25,
    description:manifest.description,note:'需要主机配置 ONLYOFFICE Docs',
    extensions:manifest.openWith.formats,renderPanel:panel,
    launch:({store,computerBase})=>{store.open({kind:'application',pluginId:'onlyoffice',
      owner:{computerBase,threadId:OFFICE_WORKSPACE_ID,sessionTitle:'文档空间'}});},
    openers:[{
      id:'editor',label:manifest.openWith.label,explicitOnly:true,accepts,
      open:({store,owner,document})=>{
        const dirty=store.getSnapshot().some(entry=>{
          const request=entry.request;
          return entry.documentTab?.dirty&&request.kind==='document'&&request.owner.computerBase===owner.computerBase
            &&request.owner.threadId===owner.threadId&&request.source&&'documentId' in request.source&&request.source.documentId===document.id;
        });
        if(dirty)throw Error('请先保存内置编辑器中的修改，再用 ONLYOFFICE 打开此文件。');
        store.open({kind:'application',pluginId:'onlyoffice',documentId:document.id,documentRevision:document.revision,owner});
      },
    }],
  };
}
