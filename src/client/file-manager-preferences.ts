import {uiText} from './language';
import {fileManagerPreferences,type FileManagerPreferences} from '../shared/file-manager';
import {apiGet,apiPost,errorText} from './api';import {computerStorageKey} from './computer-scope';
type State={value:FileManagerPreferences;supported:boolean|undefined;saving:boolean;error:string};
type Transport={get:(path:string)=>Promise<unknown>;post:(path:string,value:FileManagerPreferences)=>Promise<unknown>;changed?:()=>void};
/** One store per selected host, independent of Session filters and collection forms. */
export class FileManagerPreferenceStore {
 private state:State={value:{revision:0,grouping:'apps'},supported:undefined,saving:false,error:''};private listeners=new Set<()=>void>();private writing=false;
 private writeError='';
 constructor(private transport:Transport){}
 snapshot=()=>this.state;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 private update(value:Partial<State>){this.state={...this.state,...value};for(const listener of this.listeners)listener();}
 private accept(input:unknown){const value=fileManagerPreferences.parse(input);if(value.revision>=this.state.value.revision)this.update({value,supported:true,error:this.writeError});}
 async refresh(thread:string){try{this.accept(await this.transport.get(`/api/uw/codex/sessions/${thread}/documents/manager/preferences`));}catch(error){if((error as {status?:number}).status===404){this.update({supported:false,value:{revision:0,grouping:'apps'},error:'此主机尚不支持共享归类，当前使用按应用。'});}else this.update({error:'读取归类失败：'+errorText(error)});}}
 async set(thread:string,grouping:FileManagerPreferences['grouping']){
  if(this.writing||this.state.supported!==true)return;this.writing=true;this.writeError='';this.update({saving:true,error:''});
  try{this.accept(await this.transport.post(`/api/uw/codex/sessions/${thread}/documents/manager/preferences`,{revision:this.state.value.revision,grouping}));this.transport.changed?.();}
  catch(error){await this.refresh(thread);this.writeError=uiText('归类未保存：{0}',uiText(errorText(error)));this.update({error:this.writeError});}
  finally{this.writing=false;this.update({saving:false});}
 }
}
const stores=new Map<string,FileManagerPreferenceStore>();
export function fileManagerPreferenceStore(){const scope=computerStorageKey('butler:file-grouping:v1');let store=stores.get(scope);if(!store){store=new FileManagerPreferenceStore({get:path=>apiGet(path),post:(path,value)=>apiPost(path,value),changed:()=>{try{window.localStorage.setItem(scope,crypto.randomUUID());}catch{}}});stores.set(scope,store);}return {scope,store};}
