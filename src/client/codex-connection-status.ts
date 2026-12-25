import type {CloudState} from './cloud-session';
import type {CodexBridgeStatus} from '../shared/codex-sync';

export function remoteCodexStatus(input:{offline:boolean;error:string;ready:boolean;state:CloudState|null;bridge:CodexBridgeStatus|null}){
 const {offline,error,ready,state,bridge}=input;
 if(error)return {label:'连接状态暂不可确认',detail:'网络连接暂时中断，已保留发送记录。',connected:false};
 if(offline||state?.macOnline===false)return {label:'离线 · Offline',detail:'主机离线。文字消息可先保存到云端，待主机和 Codex 接通后发送；图片需连接恢复后发送。',connected:false};
 if(!state)return {label:'正在检查连接',detail:'正在检查主机和 Codex 的连接状态。',connected:false};
 if(ready&&state.canExecute&&bridge?.canSend!==false)return {label:'主机在线 · Codex 已连接',detail:'消息会发送到当前 Codex 原会话，回复在这里同步。',connected:true};
 if(!ready)return {label:'主机在线 · 正在恢复网页连接',detail:'云端已连接主机，网页正在恢复会话连接。文字消息可先保存，连接恢复后发送。',connected:false};
 return {label:'主机在线 · Codex 未接通',detail:'',connected:false};
}
