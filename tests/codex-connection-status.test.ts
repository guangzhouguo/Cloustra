import {expect,it} from 'vitest';
import {remoteCodexStatus} from '../src/client/codex-connection-status';
const base={offline:false,error:'',ready:true,state:{macOnline:true,canExecute:false,csrfToken:'',threads:[],messages:[]},bridge:{state:'unavailable' as const,canSend:false,reason:'发送连接未建立。'}};
it('distinguishes readable history from a live Codex connection',()=>{
 const result=remoteCodexStatus(base);expect(result.label).toBe('主机在线 · Codex 未接通');expect(result.connected).toBe(false);expect(result.detail).toBe('');
});
it('reports connected only after execution readiness, rejects stale positive cloud state',()=>{
 expect(remoteCodexStatus({...base,state:{...base.state,canExecute:true}}).connected).toBe(false);
 expect(remoteCodexStatus({...base,state:{...base.state,canExecute:true},bridge:{state:'ready',canSend:true,reason:'已连接'}}).connected).toBe(true);
});
it('does not confuse network uncertainty, Mac offline and initial loading',()=>{
 expect(remoteCodexStatus({...base,error:'timeout'}).label).toContain('不可确认');
 expect(remoteCodexStatus({...base,offline:true,state:{...base.state,macOnline:false}}).detail).toContain('主机离线');
 expect(remoteCodexStatus({...base,state:null}).label).toBe('正在检查连接');
});
