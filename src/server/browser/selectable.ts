import {chromeOwnerKey,type ChromeBrowserBackend} from './chrome/source.js';
import type {BrowserOwner} from '../../shared/chrome-browser.js';
import {browserError} from './network.js';
type Choice='default'|'standalone';
/** Development source selection. Switching a phone never imports tabs or changes
 * another phone; old stream/read/write guards are revoked by a generation. */
export class SelectableBrowserBackend implements ChromeBrowserBackend {
 private choices=new Map<string,{source:Choice;generation:number}>();private receipts=new Map<string,Choice>();
 constructor(private original:ChromeBrowserBackend,private standalone:ChromeBrowserBackend,private initialSource:Choice='default'){}
 private selected(owner:BrowserOwner){return this.choices.get(chromeOwnerKey(owner))??{source:this.initialSource,generation:0};}
 private route(owner:BrowserOwner,guard:()=>void=()=>{}){guard();const selection=this.selected(owner),check=()=>{guard();if(this.selected(owner).generation!==selection.generation)throw browserError('浏览器来源已切换。',409);};return {backend:selection.source==='standalone'?this.standalone:this.original,check};}
 async selectSource(owner:BrowserOwner,input:{source:Choice;requestId:string},guard:()=>void=()=>{}){guard();if(!['default','standalone'].includes(input.source))throw browserError('浏览器来源无效。',400);const key=JSON.stringify([chromeOwnerKey(owner),input.requestId]),previous=this.receipts.get(key);if(previous){if(previous!==input.source)throw browserError('请求编号已使用。',409);return {source:this.selected(owner).source};}const old=this.selected(owner);if(old.source!==input.source){if(!this.choices.has(chromeOwnerKey(owner))&&this.choices.size>=128)throw browserError('浏览器连接过多。',429);this.choices.set(chromeOwnerKey(owner),{source:input.source,generation:old.generation+1});}this.receipts.set(key,input.source);while(this.receipts.size>1024)this.receipts.delete(this.receipts.keys().next().value!);return {source:input.source};}
 restore(){return this.original.restore();}
 list(owner:BrowserOwner,guard?:()=>void){const {backend,check}=this.route(owner,guard);const value=backend.list(owner,check);return {...value,source:(value as {source?:string}).source??'daily-chrome',selectedSource:this.selected(owner).source,availableSources:[{source:'standalone' as const,label:'云舱浏览器'},{source:'default' as const,label:'日常 Chrome'}]};}
 open:ChromeBrowserBackend['open']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.open(o,i,check);};
 closeTab:ChromeBrowserBackend['closeTab']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.closeTab(o,i,check);};
 takeover:ChromeBrowserBackend['takeover']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.takeover(o,i,check);};
 command:ChromeBrowserBackend['command']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.command(o,i,check);};
 commandBatch:ChromeBrowserBackend['commandBatch']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.commandBatch(o,i,check);};
 snapshot:ChromeBrowserBackend['snapshot']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.snapshot(o,i,check);};
 updates:ChromeBrowserBackend['updates']=(o,i,s,g)=>{const {backend,check}=this.route(o,g);return backend.updates(o,i,s,check);};
 resource:ChromeBrowserBackend['resource']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.resource(o,i,check);};
 renderMode:ChromeBrowserBackend['renderMode']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.renderMode(o,i,check);};
 renderNext:ChromeBrowserBackend['renderNext']=(o,i,s,g)=>{const {backend,check}=this.route(o,g);return backend.renderNext(o,i,s,check);};
 renderFrame:ChromeBrowserBackend['renderFrame']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.renderFrame(o,i,check);};
 renderPresented:ChromeBrowserBackend['renderPresented']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.renderPresented(o,i,check);};
 renderInput:ChromeBrowserBackend['renderInput']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.renderInput(o,i,check);};
 renderPause:ChromeBrowserBackend['renderPause']=(o,i,g)=>{const {backend,check}=this.route(o,g);return backend.renderPause(o,i,check);};
 stream:NonNullable<ChromeBrowserBackend['stream']>=(o,i,g)=>{const {backend,check}=this.route(o,g);if(!backend.stream)throw browserError('该来源不支持持续传输。',422);return backend.stream(o,i,check);};
 network:NonNullable<ChromeBrowserBackend['network']>=(o,i,s,g)=>{const {backend,check}=this.route(o,g);if(!backend.network)throw browserError('该来源不支持页面数据。',422);return backend.network(o,i,s,check);};
 websiteFill:NonNullable<ChromeBrowserBackend['websiteFill']>=(owner,input,guard)=>{const {backend,check}=this.route(owner,guard);if(!backend.websiteFill)throw browserError('此浏览器来源尚不支持网页密码。',422);return backend.websiteFill(owner,input,check);};
 media:NonNullable<ChromeBrowserBackend['media']>=(o,i,s,g)=>{const {backend,check}=this.route(o,g);if(!backend.media)throw browserError('该来源不支持视频。',422);return backend.media(o,i,s,check);};
 async close(){await Promise.all([this.original.close(),this.standalone.close()]);this.choices.clear();this.receipts.clear();}
}
