import {expect,it,vi} from 'vitest';
import {apiGet} from '../src/client/api';
import {itemPath,itemReason,resolveCenterItem,sessionItem} from '../src/client/CenterFiles';

vi.mock('../src/client/api',()=>({apiGet:vi.fn()}));
const item=sessionItem({id:'agent:fixture',name:'draft.txt',threadId:'thread',key:'fixture',sourcePath:'',available:true,metadataDeferred:true,type:'other',apps:[]},'session');
const version='a'.repeat(64);
it('keeps deferred attachments selectable and pins the exact version only on use',async()=>{
 expect(itemReason(item)).toBe('');
 expect(itemReason(item,'other')).toBe('');
 expect(itemPath(item)).not.toContain('version=');
 expect(apiGet).not.toHaveBeenCalled();
 const signal=new AbortController().signal;
 vi.mocked(apiGet).mockResolvedValueOnce({id:item.file!.id,size:10,fileVersion:version});
 const current=await resolveCenterItem(item,signal);
 expect(apiGet).toHaveBeenCalledWith('/api/files/sessions?inspect=agent%3Afixture',signal);
 expect(current.source).toEqual({kind:'session',id:item.file!.id,version});
 expect(itemPath(current)).toContain('version='+version);
 expect(current.size).toBe(10);
 expect(itemReason(current)).toBe('');
 expect(await resolveCenterItem(current,signal)).toBe(current);
 expect(apiGet).toHaveBeenCalledTimes(1);
});
it('rejects stale results and enforces size restrictions after inspection',async()=>{
 const signal=new AbortController().signal;
 vi.mocked(apiGet).mockResolvedValueOnce({id:'wrong',size:10,fileVersion:version});
 await expect(resolveCenterItem(item,signal)).rejects.toThrow();
 vi.mocked(apiGet).mockResolvedValueOnce({id:item.file!.id,size:51*1024*1024,fileVersion:version});
 expect(itemReason(await resolveCenterItem(item,signal),'other')).toBeTruthy();
});
