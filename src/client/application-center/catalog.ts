import {uiText} from '../language';
import paintApplication from './paint-adapter';
import {computerBasePath} from '../computer-scope';
import type {UwDocument} from '../../shared/uw-documents';
import {ApplicationRegistry,type ApplicationPlugin,type DocumentOpenContext} from './plugin';
import {bundledOnlyOffice,installedOnlyOffice,onlyOfficeConfigured} from './installed-packages';
import {onlyOfficeApplication} from './onlyoffice-adapter';
import {disabledApplications} from './plugin-preferences';

// Bundled trusted contributions. Adding a plugin does not require editing this catalog.
const contributions=import.meta.glob<ApplicationPlugin>('./plugins/*.plugin.ts',{eager:true,import:'default'});
function installedApplications(){
  const manifest=onlyOfficeConfigured()?installedOnlyOffice():null;
  const plugins=manifest?[onlyOfficeApplication(manifest)]:[];
  plugins.push(paintApplication);
  return plugins;
}
export const applicationRegistry=new ApplicationRegistry(Object.values(contributions),installedApplications);
export function filterTools(query:string,disabled:ReadonlySet<string>=new Set()){
  const value=query.trim().toLocaleLowerCase();
  const installed=applicationRegistry.list();
  const discoverable:ApplicationPlugin[]=onlyOfficeConfigured()?[onlyOfficeApplication(bundledOnlyOffice)]:[];
  return [...installed,...discoverable.filter(p=>!installed.some(v=>v.id===p.id))].filter(plugin=>!disabled.has(plugin.id)
    &&([plugin.name,plugin.description,uiText(plugin.name),uiText(plugin.description),...(plugin.extensions??[]).map(ext=>'.'+ext)].join(' ').toLocaleLowerCase().includes(value)));
}
export function toolDocuments(tool:string,documents:UwDocument[]){
  const accepts=applicationRegistry.get(tool)?.sessionFiles?.accepts;
  return accepts?documents.filter(accepts):[];
}
export function openRegisteredDocument(context:DocumentOpenContext&{openerId?:string}):boolean{
  const {document,owner,openerId}=context;
  if(owner.threadId!==document.threadId||owner.computerBase!==computerBasePath())return false;
  const openers=applicationRegistry.openers(document,disabledApplications());
  const chosen=openerId?openers.find(opener=>opener.id===openerId):openers.find(opener=>!opener.explicitOnly);
  if(!chosen)return false;
  chosen.open(context);
  return true;
}
