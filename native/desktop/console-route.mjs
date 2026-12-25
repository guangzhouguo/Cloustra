let sequence=0;
const labels={idle:'直连未连接',connecting:'正在建立直连',ready:'直连已就绪',suspended:'直连暂时中断',reconnecting:'正在恢复直连',disconnected:'直连已断开',unavailable:'直连不可用'};
export function requestConsoleRoute(tab,preference){
 if(!['cloud','direct'].includes(preference))throw Error('无效控制台连接方式');
 tab.consoleRequested=preference;tab.consoleRequestId=++sequence;
 tab.view?.webContents.send('console-route:select',{id:tab.consoleRequestId,preference});
}
export function reportConsoleRoute(tab,value){
 if(!value||!['cloud','direct'].includes(value.preference)||!Object.hasOwn(labels,value.state)||typeof value.reason!=='string'||value.reason.length>2000)throw Error('无效控制台连接状态');
 tab.consoleState={preference:value.preference,state:value.state,label:value.preference==='cloud'?'使用云端':labels[value.state],reason:value.reason};
 if(value.requestId===tab.consoleRequestId&&value.preference===tab.consoleRequested)tab.consoleRequested=undefined;
 if(tab.consoleRequested)return {id:tab.consoleRequestId,preference:tab.consoleRequested};
}
