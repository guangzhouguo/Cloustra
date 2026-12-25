/** Personal preview ports and the shared account origin use the same admitted path. */
export function meetingMediaUrl(value:string,pageUrl:string){
 const endpoint=new URL(value),page=new URL(pageUrl),path='/api/account/meetings/media';
 if(!['ws:','wss:'].includes(endpoint.protocol)||endpoint.pathname!==path||endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw Error('会议媒体入口不正确。');
 if(page.protocol!=='https:'&&!(page.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(page.hostname)))throw Error('会议需要安全网页。');
 return page.origin.replace(/^http/,'ws')+path;
}
