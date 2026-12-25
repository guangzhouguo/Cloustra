import {SpaceSnapshots} from './snapshots.js';
import {join} from 'node:path';
import type {UwDocuments} from '../uw/documents.js';
import {FileManager} from '../uw/file-manager.js';
import {WebSpacesStore} from './store.js';
import {SpaceSources} from './sources.js';
import {addSpaceFile} from '../../shared/remote/web-spaces.js';
import type {RemoteContext} from '../remote/types.js';
import type {SessionDetail} from '../../shared/types.js';
export class WebSpaceService{
 private database?:WebSpacesStore;private receipts?:SpaceSnapshots;readonly sources:SpaceSources;
 constructor(readonly options:{dataDir:string;documents?:UwDocuments;readSession?:(id:string)=>Promise<SessionDetail>;publicBase?:string;linkBase?:()=>Promise<string|null>;registeredOnly?:boolean}){const manager=options.documents?new FileManager(options.documents,options.readSession,{settingsPath:join(options.dataDir,'file-manager.json'),registeredOnly:options.registeredOnly}):undefined;this.sources=new SpaceSources(async(threadId,fileId)=>{if(!manager)throw Object.assign(Error('主机尚未提供文件登记'),{status:503});return manager.download(threadId,fileId);});}
 get snapshots(){return this.receipts??=new SpaceSnapshots(this);}
 get store(){return this.database??=new WebSpacesStore(join(this.options.dataDir,'web-spaces.sqlite'));}
 close(){this.database?.close();}
 async linkBase(){return (await this.options.linkBase?.()??this.options.publicBase)?.replace(/\/$/,'');}
 async addFile(id:string,value:unknown,context:RemoteContext){const input=addSpaceFile.parse(value);context.assertAuthorized();let source,path='';if(input.source.kind==='local'){if(context.accessMode!=='local')throw Object.assign(Error('请在主机本地选择新的磁盘来源'),{status:403});source=await this.sources.enroll(input.source.path);if(source.kind==='path'&&source.directory)throw Object.assign(Error('请选择目录中的文件，或先登记映射目录'),{status:400});}else if(input.source.kind==='registered')source=input.source;else {source=this.store.readSource(id,input.source.sourceId);path=input.source.path;}
  const file=await this.sources.describe(source,path);context.assertAuthorized();return this.store.addSource(id,{source,path,name:file.name,sourceIdentity:source.kind==='path'?file.identity:undefined,pageId:input.pageId,revision:input.revision,requestId:input.requestId});}
 async describe(id:string,fileId:string){const ref=this.store.source(id,fileId);const file=await this.sources.describe(ref.source,ref.file.path);if(ref.source.kind==='path'&&(!ref.file.sourceIdentity||ref.file.sourceIdentity!==file.identity))throw Object.assign(Error('源文件身份已变化或被替换，请重新选择并确认共享'),{status:409});return {ref,file};}
}
