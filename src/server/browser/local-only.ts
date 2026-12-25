import type {ChromeBrowserBackend} from './chrome/source.js';
import {browserError} from './network.js';

/** Product boundary: document/resource transport only. Old clients may stop a
 * frame session or migrate it back to local, but cannot start or consume one. */
export class LocalBrowserBackend implements ChromeBrowserBackend {
 constructor(private backend:ChromeBrowserBackend){}
 restore(){return this.backend.restore();}
 websiteFill:NonNullable<ChromeBrowserBackend['websiteFill']>=async(owner,input,guard)=>{
  if(!this.backend.websiteFill)throw browserError('网页密码填充尚未就绪。',422);
  return this.backend.websiteFill(owner,input,guard);
 };
 list:ChromeBrowserBackend['list']=(owner,guard)=>{const value=this.backend.list(owner,guard);return {...value,sourceViewProtocol:1,renderProtocol:0,renderPointerCancel:false,renderGesture:false,availableSources:[]};};
 renderMode:ChromeBrowserBackend['renderMode']=async(owner,input,guard=()=>{})=>{guard();if(input.mode!=='local')throw browserError('整页画面传输已移除，请刷新云舱浏览器使用本地显示。',410);return this.backend.renderMode(owner,input,guard);};
 renderNext:ChromeBrowserBackend['renderNext']=async(_owner,_input,_signal,guard=()=>{})=>{guard();throw browserError('整页画面传输已移除。',410);};
 renderFrame:ChromeBrowserBackend['renderFrame']=async(_owner,_input,guard=()=>{})=>{guard();throw browserError('整页画面传输已移除。',410);};
 renderPresented:ChromeBrowserBackend['renderPresented']=async(_owner,_input,guard=()=>{})=>{guard();throw browserError('整页画面传输已移除。',410);};
 renderInput:ChromeBrowserBackend['renderInput']=async(_owner,_input,guard=()=>{})=>{guard();throw browserError('整页画面传输已移除。',410);};
 open:ChromeBrowserBackend['open']=(o,i,g)=>this.backend.open(o,i,g);
 closeTab:ChromeBrowserBackend['closeTab']=(o,i,g)=>this.backend.closeTab(o,i,g);
 takeover:ChromeBrowserBackend['takeover']=(o,i,g)=>this.backend.takeover(o,i,g);
 command:ChromeBrowserBackend['command']=(o,i,g)=>this.backend.command(o,i,g);
 commandBatch:ChromeBrowserBackend['commandBatch']=(o,i,g)=>this.backend.commandBatch(o,i,g);
 snapshot:ChromeBrowserBackend['snapshot']=(o,i,g)=>this.backend.snapshot(o,i,g);
 resource:ChromeBrowserBackend['resource']=(o,i,g)=>this.backend.resource(o,i,g);
 renderPause:ChromeBrowserBackend['renderPause']=(o,i,g)=>this.backend.renderPause(o,i,g);
 updates:ChromeBrowserBackend['updates']=(o,i,s,g)=>this.backend.updates(o,i,s,g);
 stream:NonNullable<ChromeBrowserBackend['stream']>=(o,i,g)=>{if(!this.backend.stream)throw browserError('主机尚未提供此能力。',422);return this.backend.stream(o,i,g);};
 network:NonNullable<ChromeBrowserBackend['network']>=(o,i,s,g)=>{if(!this.backend.network)throw browserError('主机尚未提供此能力。',422);return this.backend.network(o,i,s,g);};
 media:NonNullable<ChromeBrowserBackend['media']>=(o,i,s,g)=>{if(!this.backend.media)throw browserError('主机尚未提供此能力。',422);return this.backend.media(o,i,s,g);};
 close(){return this.backend.close();}
}
