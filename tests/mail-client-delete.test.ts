import {afterEach,expect,it,vi} from 'vitest';
afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();});
it('deletes a mailbox using the authenticated API path and JSON body',async()=>{
 vi.stubGlobal('window',{location:{href:'http://127.0.0.1/',pathname:'/',search:''},addEventListener(){},removeEventListener(){},dispatchEvent(){}});
 const fetch=vi.fn(async()=>Response.json({ok:true}));vi.stubGlobal('fetch',fetch);
 const api=await import('../src/client/api');api.setToken('synthetic-csrf-token');
 expect(await api.apiDelete('/api/mail/accounts/41ab52b0-48ec-4dc4-965f-6c71f7aed934',{})).toEqual({ok:true});
 expect(fetch).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({method:'DELETE',headers:expect.objectContaining({'X-Butler-Token':'synthetic-csrf-token'}),body:'{}'}));
});
