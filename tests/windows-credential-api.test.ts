import {it,expect,vi} from 'vitest';
import {windowsCredentialApi} from '../src/server/credential-vault/windows-api.js';
import {type CredentialRecord} from '../src/shared/credential-vault.js';
const record:CredentialRecord={kind:'api',id:'00000000-0000-4000-8000-000000000001',name:'Test',purpose:'Fixture',provider:'github',resource:'fixture/repo',password:'synthetic-secret',agentEnabled:true,updatedAt:new Date(0).toISOString()};
it('limits credential transport to its provider and operation, prohibits redirects and redacts responses',async()=>{
 const request=vi.fn(async()=>new Response('{"value":"synthetic-secret"}'));
 const result=await windowsCredentialApi(record,'github-issues',request);
 expect(request).toHaveBeenCalledWith('https://api.github.com/repos/fixture/repo/issues',expect.objectContaining({method:'GET',redirect:'error',credentials:'omit'}));
 expect(result).toEqual({ok:true,status:200,body:'{"value":"[凭据已隐藏]"}'});
 await expect(windowsCredentialApi({...record,agentEnabled:false},'github-issues',request)).rejects.toThrow('未允许');
 await expect(windowsCredentialApi(record,'deepseek-models',request)).rejects.toThrow('不支持');expect(request).toHaveBeenCalledTimes(1);
});
it('rejects oversized responses instead of retaining secret-bearing unbounded data',async()=>{
 const request=vi.fn(async()=>new Response('x'.repeat(262145)));
 await expect(windowsCredentialApi(record,'github-issues',request)).rejects.toThrow('响应过大');
});
