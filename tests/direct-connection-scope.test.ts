import {it,expect} from 'vitest';
import {directConnectionScope} from '../src/client/DirectConnection';
import type {DirectSnapshot} from '../src/client/direct-controller';
const capabilities={version:'direct-business-v2' as const,json:true,files:true,events:true,access:true,verification:true};
const snapshot:DirectSnapshot={preference:'direct',state:'ready',generation:1,reason:'',version:'direct-business-v2',capabilities};
it.each(['idle','connecting','disconnected','unavailable'] as const)('describes %s readiness without inferring that the host needs upgrading',state=>{
 const text=directConnectionScope({...snapshot,state,version:undefined,capabilities:undefined,reason:state==='disconnected'?'连接超时':''});
 expect(text).not.toMatch(/更新|升级|direct-business|json|files|events|access|verification/);
 expect(text).toContain('云端');
 expect(text).toContain(state==='connecting'?'正在':'重试');
 expect(text).not.toContain('消息、文件、M、绘画与网页助手使用直连');
});
it('only advertises full service when ready and reports real missing capabilities in user terms',()=>{
 expect(directConnectionScope(snapshot)).toContain('消息、文件、M、绘画与网页助手使用直连');
 expect(directConnectionScope(snapshot)).not.toContain('direct-business');
 const partial=directConnectionScope({...snapshot,capabilities:{...capabilities,files:false,verification:false}});
 expect(partial).toContain('缺少');expect(partial).toContain('文件');expect(partial).toContain('网页验证');expect(partial).toContain('云端');expect(partial).not.toMatch(/files|verification/);
 expect(partial).toContain('更新');
 const unconfirmed=directConnectionScope({...snapshot,version:undefined,capabilities:undefined});
 expect(unconfirmed).toContain('尚未确认');expect(unconfirmed).not.toMatch(/更新|升级/);
});
it.each(['suspended','reconnecting'] as const)('describes %s connection recovery without claiming pending actions were repeated or resolved',state=>{
 const text=directConnectionScope({...snapshot,state});expect(text).toContain('不会自动重发');expect(text).toContain('云端');expect(text).toContain(state==='suspended'?'暂停':'恢复');expect(text).not.toContain('消息、文件、M、绘画与网页助手使用直连');
});
