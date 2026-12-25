const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function socialSessionTarget(value,origin){try{const u=new URL(value),match=/^\/computers\/([^/]+)\/$/.exec(u.pathname),sessionId=u.searchParams.get('workspaceSession');if(u.origin!==origin||u.hash||!match||!uuid.test(match[1])||!uuid.test(sessionId??'')||u.searchParams.get('app')!=='codex'||u.searchParams.size!==2)return null;return {computerId:match[1],sessionId};}catch{return null;}}
export async function openSocialSession({accounts,tabs,workspaces},target){
 const assert=()=>{if(accounts.data?.account.id!==target.accountId)throw Error('账号已变化，请重新打开消息。');if(!accounts.data.hosts?.some(h=>h.id===target.computerId))throw Error('此 Session 的电脑不属于当前账号。');};assert();if(!uuid.test(target.computerId)||!uuid.test(target.sessionId)||!workspaces)throw Error('请在统一云舱客户端打开有效的 Session。');
 await workspaces.select(target.computerId,{projects:true,connection:true});assert();const current=tabs.current(),context=current?.context;if(!current?.workspace||current.deviceId!==target.computerId||context?.target?.id!==target.computerId)throw Error('接收主机工作台尚未就绪。');
 const url=new URL(context.target.url);url.searchParams.set('app','codex');url.searchParams.set('workspaceSession',target.sessionId);
 // Preserve every existing live document and unsaved editor; use a new workbench tab.
 const tab=tabs.add(url.href,{home:false,gateway:true,workspace:true,deviceId:target.computerId,context});workspaces.show(tab);return tab;
}
